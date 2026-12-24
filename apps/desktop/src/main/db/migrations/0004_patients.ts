import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 3: the patient register (TASKS T3.1-T3.3, docs/DATABASE_SCHEMA.md §2c).
 *
 * - `patient` is synchronised (field-merge) and only written through recordChange().
 * - `number_series` is local: which file-number series this device allocates from, so that two
 *   computers working offline never hand out the same number.
 * - `patient_search_index` and `patient_search` (FTS5) are local and derived from `patient`:
 *   normalised text only, rebuilt from the rows whenever needed. Like every table they live
 *   inside the encrypted database. The explicit `doc_id` key matters: VACUUM (used for backups)
 *   may renumber implicit rowids, which would detach the index from its rows.
 */
export const migration0004Patients: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('patient')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('file_number', 'text', (c) =>
        c
          .notNull()
          .unique()
          .check(sql`length(file_number) between 1 and 20`),
      )
      .addColumn('last_name', 'text')
      .addColumn('first_name', 'text')
      .addColumn('last_name_ar', 'text')
      .addColumn('first_name_ar', 'text')
      .addColumn('sex', 'text', (c) => c.check(sql`sex is null or sex in ('female', 'male')`))
      .addColumn('birth_date', 'text', (c) =>
        c.check(
          sql`birth_date is null or birth_date glob '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'`,
        ),
      )
      .addColumn('phone_primary', 'text')
      .addColumn('phone_secondary', 'text')
      .addColumn('email', 'text')
      .addColumn('address', 'text')
      .addColumn('city', 'text')
      .addColumn('national_id_type', 'text', (c) =>
        c.check(sql`national_id_type is null or national_id_type in ('cin', 'passport')`),
      )
      .addColumn('national_id', 'text')
      .addColumn('cnam_regime', 'text', (c) =>
        c.check(sql`cnam_regime is null or cnam_regime in ('public', 'private', 'reimbursement')`),
      )
      .addColumn('cnam_number', 'text')
      .addColumn('mutual_name', 'text')
      .addColumn('guardian_name', 'text')
      .addColumn('guardian_phone', 'text')
      .addColumn('notes_admin', 'text')
      // Sync columns (docs/DATABASE_SCHEMA.md §1).
      .addColumn('version', 'integer', (c) =>
        c
          .notNull()
          .defaultTo(1)
          .check(sql`version >= 1`),
      )
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('created_by', 'text')
      .addColumn('updated_at', 'text', (c) => c.notNull())
      .addColumn('updated_by', 'text')
      .addColumn('origin_device_id', 'text', (c) => c.notNull())
      .addColumn('last_hlc', 'text', (c) => c.notNull())
      .addColumn('deleted_at', 'text')
      .addColumn('has_conflict', 'integer', (c) =>
        c
          .notNull()
          .defaultTo(0)
          .check(sql`has_conflict in (0, 1)`),
      )
      .addCheckConstraint(
        'patient_has_name',
        sql`(last_name is not null and first_name is not null)
          or (last_name_ar is not null and first_name_ar is not null)`,
      )
      .addCheckConstraint(
        'patient_national_id_complete',
        sql`(national_id is null) = (national_id_type is null)`,
      )
      .execute();
    await sql`create index patient_updated_idx on patient (updated_at, id)`.execute(db);
    await sql`create index patient_birth_date_idx on patient (birth_date)`.execute(db);

    await db.schema
      .createTable('number_series')
      .addColumn('series_code', 'text', (c) =>
        c.primaryKey().check(sql`series_code not glob '*[^A-Z]*' and series_code <> ''`),
      )
      .addColumn('device_id', 'text', (c) => c.notNull().unique())
      .addColumn('next_value', 'integer', (c) => c.notNull().check(sql`next_value >= 1`))
      .addColumn('created_at', 'text', (c) => c.notNull())
      .execute();

    await db.schema
      .createTable('patient_search_index')
      .addColumn('doc_id', 'integer', (c) => c.primaryKey())
      .addColumn('patient_id', 'text', (c) =>
        c.notNull().unique().references('patient.id').onDelete('cascade'),
      )
      .addColumn('names', 'text', (c) => c.notNull())
      .addColumn('numbers', 'text', (c) => c.notNull())
      .addColumn('sort_key', 'text', (c) => c.notNull())
      .addColumn('name_key', 'text')
      .addColumn('name_key_ar', 'text')
      .addColumn('phone_key', 'text')
      .addColumn('phone_key_2', 'text')
      .addColumn('national_id_key', 'text')
      .execute();
    await sql`create index patient_search_sort_idx on patient_search_index (sort_key, doc_id)`.execute(
      db,
    );
    for (const column of [
      'name_key',
      'name_key_ar',
      'phone_key',
      'phone_key_2',
      'national_id_key',
    ]) {
      await sql`create index ${sql.id(`patient_search_${column}_idx`)}
        on patient_search_index (${sql.id(column)})`.execute(db);
    }

    await sql`create virtual table patient_search using fts5(
      names, numbers,
      content = 'patient_search_index', content_rowid = 'doc_id',
      tokenize = 'unicode61 remove_diacritics 0', prefix = '1 2 3')`.execute(db);
    // Kept in step by the database itself, in the same transaction as the row.
    await sql`create trigger patient_search_insert after insert on patient_search_index begin
      insert into patient_search (rowid, names, numbers) values (new.doc_id, new.names, new.numbers);
    end`.execute(db);
    await sql`create trigger patient_search_delete after delete on patient_search_index begin
      insert into patient_search (patient_search, rowid, names, numbers)
        values ('delete', old.doc_id, old.names, old.numbers);
    end`.execute(db);
    await sql`create trigger patient_search_update after update on patient_search_index begin
      insert into patient_search (patient_search, rowid, names, numbers)
        values ('delete', old.doc_id, old.names, old.numbers);
      insert into patient_search (rowid, names, numbers) values (new.doc_id, new.names, new.numbers);
    end`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
