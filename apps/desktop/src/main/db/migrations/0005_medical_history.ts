import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 3: medical history and allergies (TASKS T3.4, docs/DATABASE_SCHEMA.md §2d).
 *
 * Both tables are clinical data, synchronised with manual review, and only written through
 * recordChange().
 * - `patient_medical_profile`: each save adds a row and no row is ever changed, so every earlier
 *   version is kept. `replaces_id` is the version the user was looking at. It is deliberately not
 *   unique: two computers may replace the same version offline, and both must be kept (Phase 6).
 * - `allergy`: never deleted or reworded. A mistake is ended with a reason and recorded anew.
 */
export const migration0005MedicalHistory: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('patient_medical_profile')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
      .addColumn('replaces_id', 'text', (c) => c.references('patient_medical_profile.id'))
      .addColumn('conditions', 'text', (c) =>
        c.notNull().check(sql`json_valid(conditions) and json_type(conditions) = 'object'`),
      )
      .addColumn('condition_details', 'text')
      .addColumn('medications', 'text')
      .addColumn('pregnancy', 'text', (c) =>
        c.check(
          sql`pregnancy is null or pregnancy in ('no', 'pregnant', 'possible', 'breastfeeding')`,
        ),
      )
      .addColumn('smoking', 'text', (c) =>
        c.check(sql`smoking is null or smoking in ('never', 'former', 'current')`),
      )
      .addColumn('other_notes', 'text')
      .addColumn('no_known_allergies', 'integer', (c) =>
        c.notNull().check(sql`no_known_allergies in (0, 1)`),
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
      .execute();
    await sql`create index patient_medical_profile_latest_idx
      on patient_medical_profile (patient_id, last_hlc)`.execute(db);

    await db.schema
      .createTable('allergy')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
      .addColumn('substance', 'text', (c) =>
        c.notNull().check(sql`length(substance) between 1 and 120`),
      )
      .addColumn('reaction', 'text')
      .addColumn('severity', 'text', (c) =>
        c
          .notNull()
          .check(sql`severity in ('unknown', 'mild', 'moderate', 'severe', 'anaphylaxis')`),
      )
      .addColumn('ended_at', 'text')
      .addColumn('end_reason', 'text', (c) =>
        c.check(sql`end_reason is null or end_reason in ('entered_in_error', 'ruled_out')`),
      )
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
      .addCheckConstraint('allergy_end_complete', sql`(ended_at is null) = (end_reason is null)`)
      .execute();
    await sql`create index allergy_patient_idx on allergy (patient_id)`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
