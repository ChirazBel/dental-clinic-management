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
 * Phase 3: appointment types (TASKS T3.13, docs/DATABASE_SCHEMA.md §2i). Synchronised
 * (field-merge) and only written through recordChange().
 *
 * - A type removed by the clinic is marked as deleted: the appointments that have it still show
 *   its name.
 * - `appointment.type_id` has no foreign key: an appointment received before its type must be
 *   kept, as for the dentist in migration 0006. The service checks the type on every write.
 */
export const migration0010AppointmentTypes: Migration = {
  async up(db: Kysely<unknown>) {
    await syncColumns(
      db.schema
        .createTable('appointment_type')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('name', 'text', (c) => c.notNull().check(sql`length(name) between 1 and 60`))
        .addColumn('duration_minutes', 'integer', (c) =>
          c.notNull().check(sql`duration_minutes between 5 and 480`),
        )
        .addColumn('colour', 'text', (c) =>
          c.notNull().check(sql`colour in ('blue', 'teal', 'green', 'yellow', 'orange', 'red',
            'pink', 'violet')`),
        ),
    ).execute();
    await db.schema.alterTable('appointment').addColumn('type_id', 'text').execute();
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
