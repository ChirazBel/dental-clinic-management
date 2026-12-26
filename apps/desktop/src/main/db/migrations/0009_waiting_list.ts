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

const TIME = sql.lit('[0-2][0-9]:[0-5][0-9]');

/**
 * Phase 3: waiting list (TASKS T3.17, docs/DATABASE_SCHEMA.md §2h). Synchronised (field-merge)
 * and only written through recordChange().
 *
 * - `practitioner_id` is a user account id without a foreign key, as in migration 0006.
 * - A patient waiting twice is not refused by the database: two computers working offline may
 *   both add the same patient. The service refuses it on one computer.
 */
export const migration0009WaitingList: Migration = {
  async up(db: Kysely<unknown>) {
    await syncColumns(
      db.schema
        .createTable('waiting_list_entry')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
        .addColumn('practitioner_id', 'text')
        .addColumn('duration_minutes', 'integer', (c) =>
          c.notNull().check(sql`duration_minutes between 5 and 480`),
        )
        .addColumn('priority', 'text', (c) =>
          c.notNull().check(sql`priority in ('normal', 'urgent')`),
        )
        .addColumn('days', 'text', (c) => c.notNull().check(sql`json_valid(days)`))
        .addColumn('time_from', 'text', (c) =>
          c.check(sql`time_from is null or time_from glob ${TIME}`),
        )
        .addColumn('time_to', 'text', (c) => c.check(sql`time_to is null or time_to glob ${TIME}`))
        .addColumn('notes', 'text')
        .addColumn('status', 'text', (c) =>
          c.notNull().check(sql`status in ('waiting', 'booked', 'removed')`),
        )
        .addColumn('appointment_id', 'text', (c) => c.references('appointment.id'))
        .addCheckConstraint(
          'waiting_list_entry_booked',
          sql`(status = 'booked') = (appointment_id is not null)`,
        ),
    ).execute();
    await sql`create index waiting_list_entry_status_idx on waiting_list_entry (status)`.execute(
      db,
    );
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
