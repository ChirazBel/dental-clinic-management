import { sql, type ColumnDefinitionBuilder, type CreateTableBuilder, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/** Sync columns (docs/DATABASE_SCHEMA.md §1). */
function syncColumns<T extends string, C extends string>(table: CreateTableBuilder<T, C>) {
  const required = (c: ColumnDefinitionBuilder) => c.notNull();
  return table
    .addColumn('version', 'integer', (c) =>
      c
        .notNull()
        .defaultTo(1)
        .check(sql`version >= 1`),
    )
    .addColumn('created_at', 'text', required)
    .addColumn('created_by', 'text')
    .addColumn('updated_at', 'text', required)
    .addColumn('updated_by', 'text')
    .addColumn('origin_device_id', 'text', required)
    .addColumn('last_hlc', 'text', required)
    .addColumn('deleted_at', 'text')
    .addColumn('has_conflict', 'integer', (c) =>
      c
        .notNull()
        .defaultTo(0)
        .check(sql`has_conflict in (0, 1)`),
    );
}

const DAY = sql.lit('[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]');

/**
 * Phase 3: opening hours and closed days (TASKS T3.7, docs/DATABASE_SCHEMA.md §2g). Both are
 * synchronised (field-merge) and only written through recordChange().
 *
 * - `clinic_hours`: one row, whose id is the id of the clinic, so that two computers entering the
 *   hours offline change the same record instead of creating two. One column per day of the week.
 * - `clinic_closure`: public holidays, leave and other closed days, first and last day included.
 *   A closure entered by mistake is marked as deleted.
 */
export const migration0008Opening: Migration = {
  async up(db: Kysely<unknown>) {
    let hours = db.schema
      .createTable('clinic_hours')
      .addColumn('id', 'text', (c) => c.primaryKey());
    for (const day of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
      hours = hours.addColumn(day, 'text', (c) =>
        c.notNull().check(sql`json_valid(${sql.ref(day)})`),
      );
    }
    await syncColumns(hours).execute();

    await syncColumns(
      db.schema
        .createTable('clinic_closure')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('starts_on', 'text', (c) => c.notNull().check(sql`starts_on glob ${DAY}`))
        .addColumn('ends_on', 'text', (c) => c.notNull().check(sql`ends_on glob ${DAY}`))
        .addColumn('reason', 'text', (c) =>
          c.notNull().check(sql`reason in ('new_year', 'independence', 'martyrs', 'labour',
            'republic', 'women', 'evacuation', 'revolution', 'eid_fitr', 'eid_adha',
            'hijri_new_year', 'mouled', 'leave', 'training', 'other')`),
        )
        .addColumn('label', 'text')
        .addCheckConstraint('clinic_closure_order', sql`ends_on >= starts_on`),
    ).execute();
    await sql`create index clinic_closure_ends_idx on clinic_closure (ends_on)`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
