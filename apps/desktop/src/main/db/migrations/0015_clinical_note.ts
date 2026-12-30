import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 4: clinical notes (TASKS T4.4, docs/DATABASE_SCHEMA.md §2n). Clinical data, synchronised,
 * append-only (triggers) and only written through recordChange().
 *
 * A row is a note, or an amendment of one (`amends_note_id`, `amendment_kind`). An amendment always
 * points at the note itself, never at another amendment, so two computers working offline can
 * amend the same note and both amendments are kept.
 */
export const migration0015ClinicalNote: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('clinical_note')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
      .addColumn('appointment_id', 'text', (c) => c.references('appointment.id'))
      .addColumn('body', 'text', (c) => c.notNull().check(sql`length(body) between 1 and 5000`))
      .addColumn('amends_note_id', 'text', (c) => c.references('clinical_note.id'))
      .addColumn('amendment_kind', 'text', (c) =>
        c.check(
          sql`amendment_kind is null
            or amendment_kind in ('addition', 'correction', 'withdrawal')`,
        ),
      )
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
        'clinical_note_amendment',
        sql`(amends_note_id is null) = (amendment_kind is null)
          and (amends_note_id is null or (amends_note_id <> id and appointment_id is null))`,
      )
      .execute();
    await sql`create index clinical_note_patient_idx on clinical_note (patient_id)`.execute(db);
    await sql`create index clinical_note_amends_idx on clinical_note (amends_note_id)
      where amends_note_id is not null`.execute(db);
    for (const operation of ['update', 'delete']) {
      await sql`create trigger ${sql.raw(`clinical_note_no_${operation}`)}
        before ${sql.raw(operation)} on clinical_note
        begin select raise(abort, 'append_only'); end`.execute(db);
    }
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
