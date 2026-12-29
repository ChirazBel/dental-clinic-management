import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 4: findings on the teeth (TASKS T4.1 and T4.3, docs/DATABASE_SCHEMA.md §2m). Clinical data,
 * synchronised with manual review, and only written through recordChange().
 *
 * What was found never changes and no row is deleted (triggers): a finding is only ever ended, once,
 * so the chart of any past day can be shown. `replaced_by_id` is the finding that took its place.
 * Findings that exclude each other are refused by the service, not here: two computers working
 * offline may record both, and both must be kept.
 */
export const migration0014ToothCondition: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('tooth_condition')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
      // FDI: 11 to 48 for permanent teeth, 51 to 85 for primary teeth.
      .addColumn('tooth_fdi', 'integer', (c) =>
        c.notNull().check(
          sql`typeof(tooth_fdi) = 'integer' and (
            (tooth_fdi / 10 between 1 and 4 and tooth_fdi % 10 between 1 and 8) or
            (tooth_fdi / 10 between 5 and 8 and tooth_fdi % 10 between 1 and 5))`,
        ),
      )
      // Letters of the faces; null for a finding on the whole tooth.
      .addColumn('surfaces', 'text', (c) =>
        c.check(
          sql`surfaces is null or
            (length(surfaces) between 1 and 5 and surfaces not glob '*[^MOIDBL]*')`,
        ),
      )
      .addColumn('condition_code', 'text', (c) =>
        c
          .notNull()
          .check(
            sql`length(condition_code) between 1 and 40 and condition_code not glob '*[^a-z0-9_]*'`,
          ),
      )
      .addColumn('ended_at', 'text')
      .addColumn('end_reason', 'text', (c) =>
        c.check(
          sql`end_reason is null or end_reason in ('entered_in_error', 'resolved', 'replaced')`,
        ),
      )
      .addColumn('replaced_by_id', 'text', (c) => c.references('tooth_condition.id'))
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
        'tooth_condition_end_complete',
        sql`(ended_at is null) = (end_reason is null)`,
      )
      .addCheckConstraint(
        'tooth_condition_replaced',
        sql`(end_reason is 'replaced') = (replaced_by_id is not null)`,
      )
      .execute();
    await sql`create index tooth_condition_patient_idx on tooth_condition (patient_id)`.execute(db);
    await sql`create trigger tooth_condition_fixed
      before update of id, patient_id, tooth_fdi, surfaces, condition_code, created_at, created_by
      on tooth_condition begin select raise(abort, 'append_only'); end`.execute(db);
    await sql`create trigger tooth_condition_ended_once
      before update of ended_at, end_reason, replaced_by_id on tooth_condition
      when old.ended_at is not null begin select raise(abort, 'append_only'); end`.execute(db);
    await sql`create trigger tooth_condition_no_delete
      before delete on tooth_condition
      begin select raise(abort, 'append_only'); end`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
