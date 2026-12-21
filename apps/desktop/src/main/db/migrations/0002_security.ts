import { sql, type CreateTableBuilder, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 2 security schema: clinic identity and profile, user accounts, credentials, roles,
 * per-user preferences, role options (dental assistant clinical access), login throttling,
 * session history and the recovery key. See docs/PHASE2_PLAN.md §4.
 *
 * Synchronised tables carry the standard sync columns (docs/DATABASE_SCHEMA.md §1) and are only
 * written through recordChange(). Local tables are never synchronised.
 */

/** Sync columns shared by every synchronised table. */
function withSyncColumns<T extends string, C extends string>(
  table: CreateTableBuilder<T, C>,
): CreateTableBuilder<T, C> {
  return table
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
    ) as CreateTableBuilder<T, C>;
}

export const ROLE_CODES_SQL = sql`('dentist', 'assistant', 'receptionist', 'administrator')`;

export const migration0002Security: Migration = {
  async up(db: Kysely<unknown>) {
    // --- Clinic identity (local singleton) and profile (synchronised) -------------------------
    await db.schema
      .createTable('clinic')
      .addColumn('singleton', 'integer', (c) => c.primaryKey().check(sql`singleton = 1`))
      .addColumn('clinic_id', 'text', (c) => c.notNull().unique())
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('setup_completed_at', 'text')
      .execute();

    await withSyncColumns(
      db.schema
        .createTable('clinic_profile')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('name_fr', 'text')
        .addColumn('name_ar', 'text')
        .addColumn('address_fr', 'text')
        .addColumn('address_ar', 'text')
        .addColumn('city', 'text')
        .addColumn('phone', 'text')
        .addColumn('email', 'text')
        .addColumn('tax_id', 'text')
        .addColumn('cnam_convention_number', 'text'),
    )
      .addCheckConstraint(
        'clinic_profile_has_name',
        sql`name_fr is not null or name_ar is not null`,
      )
      .execute();

    // --- Users ----------------------------------------------------------------------------------
    await withSyncColumns(
      db.schema
        .createTable('user_account')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('username', 'text', (c) =>
          c
            .notNull()
            .unique()
            .check(sql`username not glob '*[^a-z0-9._-]*' and length(username) between 3 and 32`),
        )
        .addColumn('display_name', 'text', (c) =>
          c.notNull().check(sql`length(display_name) between 1 and 100`),
        )
        .addColumn('status', 'text', (c) =>
          c.notNull().check(sql`status in ('active', 'disabled')`),
        )
        .addColumn('must_change_password', 'integer', (c) =>
          c
            .notNull()
            .defaultTo(0)
            .check(sql`must_change_password in (0, 1)`),
        )
        .addColumn('password_changed_at', 'text', (c) => c.notNull()),
    ).execute();

    // Separate table so that queries listing users never select password hashes.
    await withSyncColumns(
      db.schema
        .createTable('user_credential')
        .addColumn('user_id', 'text', (c) => c.primaryKey().references('user_account.id'))
        .addColumn('password_hash', 'text', (c) =>
          c.notNull().check(sql`password_hash like '$argon2id$%'`),
        ),
    ).execute();

    await withSyncColumns(
      db.schema
        .createTable('user_role')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('user_id', 'text', (c) => c.notNull().references('user_account.id'))
        .addColumn('role_code', 'text', (c) =>
          c.notNull().check(sql`role_code in ${ROLE_CODES_SQL}`),
        )
        .addColumn('granted_by', 'text')
        .addColumn('granted_at', 'text', (c) => c.notNull()),
    ).execute();
    // One live grant per user and role; revoked grants (deleted_at) stay for the audit trail.
    await sql`create unique index user_role_active_idx on user_role (user_id, role_code)
      where deleted_at is null`.execute(db);

    await withSyncColumns(
      db.schema
        .createTable('user_preference')
        .addColumn('user_id', 'text', (c) => c.primaryKey().references('user_account.id'))
        .addColumn('language', 'text', (c) =>
          c.notNull().check(sql`language in ('fr', 'ar', 'en')`),
        )
        .addColumn('theme', 'text', (c) =>
          c.notNull().check(sql`theme in ('light', 'dark', 'system')`),
        ),
    ).execute();

    // Optional permissions per role (only the allow-list in @dcm/shared ROLE_OPTIONS is honoured).
    await withSyncColumns(
      db.schema
        .createTable('role_option')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('role_code', 'text', (c) =>
          c.notNull().check(sql`role_code in ${ROLE_CODES_SQL}`),
        )
        .addColumn('permission', 'text', (c) => c.notNull())
        .addColumn('enabled', 'integer', (c) => c.notNull().check(sql`enabled in (0, 1)`)),
    )
      .addUniqueConstraint('role_option_unique', ['role_code', 'permission'])
      .execute();

    // --- Local security state (never synchronised) -----------------------------------------------
    await db.schema
      .createTable('login_throttle')
      .addColumn('username_key', 'text', (c) => c.primaryKey())
      .addColumn('failed_count', 'integer', (c) => c.notNull().check(sql`failed_count >= 0`))
      .addColumn('last_failed_at', 'text')
      .addColumn('locked_until', 'text')
      .execute();

    await db.schema
      .createTable('auth_session')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('user_id', 'text', (c) => c.notNull().references('user_account.id'))
      .addColumn('started_at', 'text', (c) => c.notNull())
      .addColumn('last_activity_at', 'text', (c) => c.notNull())
      .addColumn('locked_at', 'text')
      .addColumn('ended_at', 'text')
      .addColumn('end_reason', 'text', (c) =>
        c.check(
          sql`end_reason is null or end_reason in ('logout', 'expired', 'user_disabled', 'app_quit', 'switch_user', 'password_changed')`,
        ),
      )
      .execute();

    // The backup master key, wrapped by a key derived from the recovery code (docs/PHASE2_PLAN.md
    // §6.2). The raw key is also kept here, protected by the database encryption, so scheduled
    // backups need no user input. One active row (retired_at is null).
    await db.schema
      .createTable('recovery_key')
      .addColumn('key_id', 'text', (c) => c.primaryKey())
      .addColumn('kdf', 'text', (c) => c.notNull().check(sql`json_valid(kdf)`))
      .addColumn('wrapped_bmk', 'text', (c) => c.notNull().check(sql`json_valid(wrapped_bmk)`))
      .addColumn('bmk', 'text', (c) => c.notNull().check(sql`length(bmk) = 64`))
      .addColumn('created_at', 'text', (c) => c.notNull())
      .addColumn('acknowledged_at', 'text')
      .addColumn('retired_at', 'text')
      .execute();
    // At most one active (acknowledged) key, and at most one pending key: a new code stays
    // pending, and the previous one stays valid, until the new one is confirmed.
    await sql`create unique index recovery_key_active_idx on recovery_key ((1))
      where retired_at is null and acknowledged_at is not null`.execute(db);
    await sql`create unique index recovery_key_pending_idx on recovery_key ((1))
      where retired_at is null and acknowledged_at is null`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
