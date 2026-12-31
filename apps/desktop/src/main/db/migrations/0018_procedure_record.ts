import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 4: treatments done (TASKS T4.7, docs/DATABASE_SCHEMA.md §2q). Clinical data, synchronised,
 * append-only (triggers) and only written through recordChange().
 *
 * A row is a treatment, or the withdrawal of one (`withdraws_record_id`, `reason`). Two computers
 * working offline can withdraw the same treatment: both rows are kept and mean the same.
 * `procedure_id` and `plan_item_id` have no foreign key: a treatment received before them must be
 * kept. For the same reason only the service refuses to carry out a plan item twice.
 */
export const migration0018ProcedureRecord: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('procedure_record')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
      .addColumn('appointment_id', 'text', (c) => c.references('appointment.id'))
      .addColumn('plan_item_id', 'text')
      .addColumn('procedure_id', 'text')
      .addColumn('name_fr', 'text')
      .addColumn('name_ar', 'text')
      .addColumn('name_en', 'text')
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
      )
      .addColumn('performed_on', 'text', (c) =>
        c.check(sql`performed_on is null or performed_on is date(performed_on)`),
      )
      .addColumn('performed_by', 'text')
      .addColumn('withdraws_record_id', 'text', (c) => c.references('procedure_record.id'))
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
        'procedure_record_kind',
        sql`(withdraws_record_id is null and reason is null
            and procedure_id is not null and coalesce(name_fr, name_ar) is not null
            and performed_on is not null and performed_by is not null)
          or (withdraws_record_id is not null and withdraws_record_id <> id
            and reason is not null and coalesce(appointment_id, plan_item_id, procedure_id, name_fr,
              name_ar, name_en, tooth_fdi, surfaces, fee_millimes, performed_on, performed_by)
              is null)`,
      )
      .execute();
    await sql`create index procedure_record_patient_idx on procedure_record (patient_id)`.execute(
      db,
    );
    await sql`create index procedure_record_plan_item_idx on procedure_record (plan_item_id)
      where plan_item_id is not null`.execute(db);
    await sql`create index procedure_record_withdraws_idx on procedure_record (withdraws_record_id)
      where withdraws_record_id is not null`.execute(db);
    for (const operation of ['update', 'delete']) {
      await sql`create trigger ${sql.raw(`procedure_record_no_${operation}`)}
        before ${sql.raw(operation)} on procedure_record
        begin select raise(abort, 'append_only'); end`.execute(db);
    }
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
