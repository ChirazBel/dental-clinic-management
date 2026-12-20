import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Foundation schema: device identity, local settings, synchronisation outbox/inbox and the
 * tamper-evident audit log. Domain tables are added by later migrations, phase by phase.
 *
 * Migrations are append-only: once released, a migration is never edited. Fixes are new
 * migrations.
 */
export const migration0001Foundation: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('local_device')
      .addColumn('singleton', 'integer', (c) => c.primaryKey().check(sql`singleton = 1`))
      .addColumn('device_id', 'text', (c) => c.notNull().unique())
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('last_hlc', 'text')
      .execute();

    await db.schema
      .createTable('app_setting')
      .addColumn('key', 'text', (c) => c.primaryKey())
      .addColumn('value', 'text', (c) => c.notNull().check(sql`json_valid(value)`))
      .addColumn('updated_at', 'text', (c) => c.notNull())
      .execute();

    await db.schema
      .createTable('sync_outbox')
      .addColumn('seq', 'integer', (c) => c.primaryKey().autoIncrement())
      .addColumn('event_id', 'text', (c) => c.notNull().unique())
      .addColumn('entity_type', 'text', (c) => c.notNull())
      .addColumn('entity_id', 'text', (c) => c.notNull())
      .addColumn('operation', 'text', (c) =>
        c.notNull().check(sql`operation in ('create', 'update', 'delete')`),
      )
      .addColumn('base_version', 'integer', (c) => c.notNull().check(sql`base_version >= 0`))
      .addColumn('hlc', 'text', (c) => c.notNull())
      .addColumn('schema_version', 'integer', (c) => c.notNull())
      .addColumn('user_id', 'text')
      .addColumn('payload', 'text', (c) => c.notNull().check(sql`json_valid(payload)`))
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('status', 'text', (c) =>
        c
          .notNull()
          .defaultTo('pending')
          .check(sql`status in ('pending', 'sent', 'failed')`),
      )
      .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
      .addColumn('next_attempt_at', 'text')
      .addColumn('last_error', 'text')
      .addColumn('acknowledged_at', 'text')
      .execute();
    await db.schema
      .createIndex('sync_outbox_status_idx')
      .on('sync_outbox')
      .columns(['status', 'seq'])
      .execute();
    await db.schema
      .createIndex('sync_outbox_entity_idx')
      .on('sync_outbox')
      .columns(['entity_type', 'entity_id'])
      .execute();

    await db.schema
      .createTable('sync_inbox')
      .addColumn('event_id', 'text', (c) => c.primaryKey())
      .addColumn('source_device_id', 'text', (c) => c.notNull())
      .addColumn('entity_type', 'text', (c) => c.notNull())
      .addColumn('entity_id', 'text', (c) => c.notNull())
      .addColumn('hlc', 'text', (c) => c.notNull())
      .addColumn('received_at', 'text', (c) => c.notNull())
      .addColumn('status', 'text', (c) =>
        c.notNull().check(sql`status in ('applied', 'conflict', 'rejected')`),
      )
      .addColumn('event', 'text', (c) => c.notNull().check(sql`json_valid(event)`))
      .addColumn('error_code', 'text')
      .execute();
    await db.schema
      .createIndex('sync_inbox_entity_idx')
      .on('sync_inbox')
      .columns(['entity_type', 'entity_id'])
      .execute();

    await db.schema
      .createTable('audit_log')
      .addColumn('seq', 'integer', (c) => c.primaryKey().autoIncrement())
      .addColumn('id', 'text', (c) => c.notNull().unique())
      .addColumn('occurred_at', 'text', (c) => c.notNull())
      .addColumn('hlc', 'text', (c) => c.notNull())
      .addColumn('device_id', 'text', (c) => c.notNull())
      .addColumn('user_id', 'text')
      .addColumn('action', 'text', (c) => c.notNull())
      .addColumn('entity_type', 'text')
      .addColumn('entity_id', 'text')
      .addColumn('details', 'text', (c) => c.notNull().check(sql`json_valid(details)`))
      .addColumn('prev_hash', 'text', (c) => c.notNull())
      .addColumn('hash', 'text', (c) => c.notNull().unique())
      .execute();
    await db.schema
      .createIndex('audit_log_device_idx')
      .on('audit_log')
      .columns(['device_id', 'seq'])
      .execute();
    await db.schema
      .createIndex('audit_log_entity_idx')
      .on('audit_log')
      .columns(['entity_type', 'entity_id'])
      .execute();

    // The audit log is append-only at the database level too.
    await sql`create trigger audit_log_no_update before update on audit_log
      begin select raise(abort, 'audit_log is append-only'); end`.execute(db);
    await sql`create trigger audit_log_no_delete before delete on audit_log
      begin select raise(abort, 'audit_log is append-only'); end`.execute(db);
  },

  async down() {
    // Clinical software never migrates down in production; restore from backup instead.
    throw new Error('Down migrations are not supported');
  },
};
