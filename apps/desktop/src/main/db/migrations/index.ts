import type { Migration, MigrationProvider } from 'kysely/migration';
import { migration0001Foundation } from './0001_foundation';

/**
 * Ordered list of migrations. Names sort lexicographically in application order.
 * Migrations are bundled into the application (no filesystem discovery) so a packaged
 * build always carries exactly the migrations it was tested with.
 */
export const MIGRATIONS: Record<string, Migration> = {
  '0001_foundation': migration0001Foundation,
};

export const LATEST_SCHEMA_VERSION = Object.keys(MIGRATIONS).sort().at(-1)!;

export const bundledMigrationProvider: MigrationProvider = {
  getMigrations: () => Promise.resolve(MIGRATIONS),
};
