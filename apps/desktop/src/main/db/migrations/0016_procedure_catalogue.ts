import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 4: procedures of the clinic (TASKS T4.2, docs/DATABASE_SCHEMA.md §2o). Synchronised
 * (field-merge) and only written through recordChange(). A procedure removed by the clinic is
 * marked as deleted, so that what refers to it can still show its name.
 */
export const migration0016ProcedureCatalogue: Migration = {
  async up(db: Kysely<unknown>) {
    const text = (column: string, max: number) =>
      sql`${sql.ref(column)} is null or length(${sql.ref(column)}) between 1 and ${sql.lit(max)}`;
    await db.schema
      .createTable('procedure_catalogue')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('name_fr', 'text', (c) => c.check(text('name_fr', 120)))
      .addColumn('name_ar', 'text', (c) => c.check(text('name_ar', 120)))
      .addColumn('name_en', 'text', (c) => c.check(text('name_en', 120)))
      .addColumn('category', 'text', (c) =>
        c.notNull().check(sql`category in ('consultation', 'imaging', 'prevention',
          'restorative', 'endodontics', 'periodontics', 'surgery', 'prosthetics',
          'orthodontics', 'other')`),
      )
      .addColumn('code', 'text', (c) => c.check(text('code', 20)))
      .addColumn('default_fee_millimes', 'integer', (c) =>
        c.check(
          sql`default_fee_millimes is null or (typeof(default_fee_millimes) = 'integer'
            and default_fee_millimes between 0 and 100000000)`,
        ),
      )
      .addColumn('cnam_code', 'text', (c) => c.check(text('cnam_code', 20)))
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
        'procedure_catalogue_name',
        sql`name_fr is not null or name_ar is not null`,
      )
      .execute();
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
