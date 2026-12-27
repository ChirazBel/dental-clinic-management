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

const DAY = sql.lit('[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]');

/**
 * Phase 3: hours of a period, such as Ramadan or summer (TASKS T3.18, docs/DATABASE_SCHEMA.md §2j).
 * Synchronised (field-merge) and only written through recordChange().
 *
 * First and last day included. That two periods do not overlap is checked by the service: two
 * computers working offline can each add one, and both must be kept when they synchronise.
 */
export const migration0011Seasons: Migration = {
  async up(db: Kysely<unknown>) {
    let season = db.schema
      .createTable('clinic_season')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('name', 'text', (c) => c.notNull().check(sql`length(name) between 1 and 60`))
      .addColumn('starts_on', 'text', (c) => c.notNull().check(sql`starts_on glob ${DAY}`))
      .addColumn('ends_on', 'text', (c) => c.notNull().check(sql`ends_on glob ${DAY}`));
    for (const day of ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
      season = season.addColumn(day, 'text', (c) =>
        c.notNull().check(sql`json_valid(${sql.ref(day)})`),
      );
    }
    await syncColumns(
      season.addCheckConstraint('clinic_season_order', sql`ends_on >= starts_on`),
    ).execute();
    await sql`create index clinic_season_ends_idx on clinic_season (ends_on)`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
