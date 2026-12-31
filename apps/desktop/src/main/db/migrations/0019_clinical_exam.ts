import { sql, type ColumnDefinitionBuilder, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

const text = (name: string) => (c: ColumnDefinitionBuilder) =>
  c.check(sql`${sql.ref(name)} is null or length(${sql.ref(name)}) between 1 and 2000`);

/**
 * Phase 4: clinical examinations (TASKS T4.6, docs/DATABASE_SCHEMA.md §2r). Clinical data,
 * synchronised, append-only (triggers) and only written through recordChange().
 *
 * A row is an examination, a correction of one with its complete text, or a withdrawal with its
 * reason. Corrections and withdrawals always point at the first version, so two computers working
 * offline can correct the same examination and both corrections are kept.
 */
export const migration0019ClinicalExam: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('clinical_exam')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
      .addColumn('appointment_id', 'text', (c) => c.references('appointment.id'))
      .addColumn('examined_on', 'text', (c) =>
        c.check(sql`examined_on is null or examined_on is date(examined_on)`),
      )
      .addColumn('examined_by', 'text')
      .addColumn('complaint', 'text', text('complaint'))
      .addColumn('extraoral', 'text', text('extraoral'))
      .addColumn('soft_tissues', 'text', text('soft_tissues'))
      .addColumn('periodontal', 'text', text('periodontal'))
      .addColumn('occlusion', 'text', text('occlusion'))
      .addColumn('conclusion', 'text', text('conclusion'))
      .addColumn('hygiene', 'text', (c) =>
        c.check(sql`hygiene is null or hygiene in ('good', 'fair', 'poor')`),
      )
      .addColumn('amends_exam_id', 'text', (c) => c.references('clinical_exam.id'))
      .addColumn('amendment_kind', 'text', (c) =>
        c.check(sql`amendment_kind is null or amendment_kind in ('correction', 'withdrawal')`),
      )
      .addColumn('reason', 'text', (c) =>
        c.check(sql`reason is null or length(reason) between 1 and 200`),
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
        'clinical_exam_amendment',
        sql`(amends_exam_id is null) = (amendment_kind is null)
          and (amends_exam_id is null or amends_exam_id <> id)`,
      )
      .addCheckConstraint(
        'clinical_exam_content',
        sql`case when amendment_kind is 'withdrawal'
          then reason is not null and coalesce(appointment_id, examined_on, examined_by, complaint,
            extraoral, soft_tissues, periodontal, occlusion, conclusion, hygiene) is null
          else reason is null and examined_on is not null and examined_by is not null
            and coalesce(complaint, extraoral, soft_tissues, periodontal, occlusion, conclusion,
              hygiene) is not null
          end`,
      )
      .execute();
    await sql`create index clinical_exam_patient_idx on clinical_exam (patient_id)`.execute(db);
    await sql`create index clinical_exam_amends_idx on clinical_exam (amends_exam_id)
      where amends_exam_id is not null`.execute(db);
    for (const operation of ['update', 'delete']) {
      await sql`create trigger ${sql.raw(`clinical_exam_no_${operation}`)}
        before ${sql.raw(operation)} on clinical_exam
        begin select raise(abort, 'append_only'); end`.execute(db);
    }
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
