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

/**
 * Phase 4: treatment plans (TASKS T4.5, docs/DATABASE_SCHEMA.md §2p). Clinical data, synchronised
 * with manual review, and only written through recordChange().
 *
 * - `content_revision` grows each time the plan or its items are saved, so that every save is a
 *   change of the plan itself: two people cannot change or accept different contents unseen.
 * - What the patient accepted, and when, is written once (trigger). No row is deleted (triggers).
 * - An item copies the names and the fee of the procedure. `procedure_id` and `plan_id` have no
 *   foreign key: an item received before them must be kept.
 * - The service, not the database, refuses to change the items of an accepted plan: a change made
 *   offline on another computer must be kept for review.
 */
export const migration0017TreatmentPlan: Migration = {
  async up(db: Kysely<unknown>) {
    await syncColumns(
      db.schema
        .createTable('treatment_plan')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
        .addColumn('title', 'text', (c) => c.notNull().check(sql`length(title) between 1 and 100`))
        .addColumn('option_group_id', 'text', (c) => c.notNull())
        .addColumn('content_revision', 'integer', (c) =>
          c.notNull().check(sql`content_revision >= 1`),
        )
        .addColumn('status', 'text', (c) =>
          c
            .notNull()
            .check(sql`status in ('draft', 'accepted', 'declined', 'completed', 'stopped')`),
        )
        .addColumn('status_at', 'text')
        .addColumn('status_by', 'text')
        .addColumn('accepted_at', 'text')
        .addColumn('accepted_total_millimes', 'integer', (c) =>
          c.check(
            sql`accepted_total_millimes is null or (typeof(accepted_total_millimes) = 'integer'
              and accepted_total_millimes >= 0)`,
          ),
        ),
    )
      .addCheckConstraint(
        'treatment_plan_accepted',
        sql`(accepted_at is not null) = (status in ('accepted', 'completed', 'stopped'))
          and (accepted_at is null) = (accepted_total_millimes is null)`,
      )
      .execute();
    await syncColumns(
      db.schema
        .createTable('treatment_plan_item')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('plan_id', 'text', (c) => c.notNull())
        .addColumn('procedure_id', 'text', (c) => c.notNull())
        .addColumn('name_fr', 'text')
        .addColumn('name_ar', 'text')
        .addColumn('name_en', 'text')
        .addColumn('phase', 'integer', (c) => c.notNull().check(sql`phase between 1 and 9`))
        .addColumn('position', 'integer', (c) => c.notNull().check(sql`position >= 0`))
        .addColumn('tooth_fdi', 'integer', (c) =>
          c.check(
            sql`tooth_fdi is null or (typeof(tooth_fdi) = 'integer' and (
              (tooth_fdi / 10 between 1 and 4 and tooth_fdi % 10 between 1 and 8) or
              (tooth_fdi / 10 between 5 and 8 and tooth_fdi % 10 between 1 and 5)))`,
          ),
        )
        .addColumn('surfaces', 'text', (c) =>
          c.check(
            sql`surfaces is null or (tooth_fdi is not null and
              length(surfaces) between 1 and 5 and surfaces not glob '*[^MOIDBL]*')`,
          ),
        )
        .addColumn('fee_millimes', 'integer', (c) =>
          c.check(
            sql`fee_millimes is null or (typeof(fee_millimes) = 'integer'
              and fee_millimes between 0 and 100000000)`,
          ),
        ),
    )
      .addCheckConstraint(
        'treatment_plan_item_name',
        sql`name_fr is not null or name_ar is not null`,
      )
      .execute();
    await sql`create index treatment_plan_patient_idx on treatment_plan (patient_id)`.execute(db);
    await sql`create index treatment_plan_item_plan_idx on treatment_plan_item (plan_id)`.execute(
      db,
    );
    await sql`create trigger treatment_plan_fixed
      before update of id, patient_id, option_group_id, created_at, created_by
      on treatment_plan begin select raise(abort, 'append_only'); end`.execute(db);
    await sql`create trigger treatment_plan_accepted_once
      before update of accepted_at, accepted_total_millimes on treatment_plan
      when old.accepted_at is not null begin select raise(abort, 'append_only'); end`.execute(db);
    await sql`create trigger treatment_plan_item_fixed
      before update of id, plan_id, procedure_id, name_fr, name_ar, name_en, created_at, created_by
      on treatment_plan_item begin select raise(abort, 'append_only'); end`.execute(db);
    for (const table of ['treatment_plan', 'treatment_plan_item']) {
      await sql`create trigger ${sql.raw(`${table}_no_delete`)}
        before delete on ${sql.table(table)}
        begin select raise(abort, 'append_only'); end`.execute(db);
    }
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
