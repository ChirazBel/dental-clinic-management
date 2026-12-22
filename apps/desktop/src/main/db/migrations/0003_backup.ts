import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Encrypted backups (docs/PHASE2_PLAN.md §6, §17.4): where backups go and what was written.
 * Both tables are local to the workstation and never synchronised. Neither holds a key or any
 * patient data: only folder paths chosen by an administrator, file names, sizes, digests and
 * audit-chain heads (hashes).
 */
export const migration0003Backup: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('backup_destination')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('label', 'text', (c) => c.notNull().check(sql`length(label) between 1 and 120`))
      .addColumn('path', 'text', (c) => c.notNull().check(sql`length(path) between 1 and 1024`))
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('created_by', 'text')
      .addColumn('removed_at', 'text')
      .execute();
    await sql`create unique index backup_destination_path_idx on backup_destination (path)
      where removed_at is null`.execute(db);

    await db.schema
      .createTable('backup_record')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('destination_id', 'text', (c) => c.notNull().references('backup_destination.id'))
      .addColumn('file_name', 'text', (c) => c.notNull())
      .addColumn('kind', 'text', (c) => c.notNull().check(sql`kind in ('scheduled', 'manual')`))
      .addColumn('started_at', 'text', (c) => c.notNull())
      .addColumn('completed_at', 'text')
      .addColumn('status', 'text', (c) =>
        c.notNull().check(sql`status in ('running', 'verified', 'failed', 'pruned', 'missing')`),
      )
      .addColumn('size', 'integer')
      .addColumn('sha256', 'text', (c) => c.check(sql`sha256 is null or length(sha256) = 64`))
      .addColumn('error_code', 'text')
      .addColumn('schema_version', 'text', (c) => c.notNull())
      .addColumn('key_id', 'text')
      .addColumn('anchors', 'text', (c) => c.notNull().check(sql`json_valid(anchors)`))
      .addColumn('verified_at', 'text')
      .execute();
    await db.schema
      .createIndex('backup_record_destination_idx')
      .on('backup_record')
      .columns(['destination_id', 'started_at'])
      .execute();
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
