import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 4: how a user wants teeth to be numbered on screen (TASKS T4.8). Only the display: teeth
 * are stored as FDI codes everywhere else. Existing users keep the FDI numbers they see today.
 */
export const migration0020ToothNotation: Migration = {
  async up(db: Kysely<unknown>) {
    await sql`alter table user_preference add column tooth_notation text not null default 'fdi'
      check (tooth_notation in ('fdi', 'universal', 'palmer'))`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
