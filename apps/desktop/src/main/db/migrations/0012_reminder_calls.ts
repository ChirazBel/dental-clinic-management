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
 * Phase 3: calls made to remind patients of an appointment (TASKS T3.9, docs/DATABASE_SCHEMA.md
 * §2k). Synchronised, append-only (triggers) and only written through recordChange().
 *
 * Only calls that reached nobody are kept here: the answer of the patient is the status of the
 * appointment. `starts_at` is the time the call was about: once the appointment has moved, the
 * patient has to be called again.
 */
export const migration0012ReminderCalls: Migration = {
  async up(db: Kysely<unknown>) {
    await syncColumns(
      db.schema
        .createTable('reminder_call')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('appointment_id', 'text', (c) => c.notNull().references('appointment.id'))
        .addColumn('starts_at', 'text', (c) => c.notNull())
        .addColumn('outcome', 'text', (c) =>
          c.notNull().check(sql`outcome in ('no_answer', 'message_left')`),
        ),
    ).execute();
    await sql`create index reminder_call_appointment_idx on reminder_call (appointment_id)`.execute(
      db,
    );
    for (const operation of ['update', 'delete']) {
      await sql`create trigger ${sql.raw(`reminder_call_no_${operation}`)}
        before ${sql.raw(operation)} on reminder_call
        begin select raise(abort, 'append_only'); end`.execute(db);
    }
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
