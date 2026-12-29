import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 3: two files of the same patient (TASKS T3.10, docs/DATABASE_SCHEMA.md §2l).
 *
 * `patient.merged_into_id` says that this file is a duplicate of another one, which is kept. No
 * record is moved or rewritten: appointments, medical history and documents stay with the file they
 * were recorded in, and are read together. Clearing the column separates the two files again.
 */
export const migration0013PatientMerge: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table patient add column merged_into_id text references patient (id)
      check (merged_into_id is null or merged_into_id <> id)`.execute(db);
    await sql`create index patient_merged_into_idx on patient (merged_into_id)
      where merged_into_id is not null`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
