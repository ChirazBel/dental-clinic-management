import { sql, type ColumnDefinitionBuilder, type CreateTableBuilder, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

const CATEGORIES = sql`category in ('xray_panoramic', 'xray_periapical', 'xray_bitewing',
  'xray_other', 'photo', 'lab', 'referral', 'prescription', 'consent', 'administrative', 'other')`;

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
 * Phase 3: patient documents (TASKS T3.6, docs/DATABASE_SCHEMA.md §2f).
 *
 * - `document`, `document_amendment`: clinical, append-only, synchronised, written only through
 *   recordChange(). A correction of the description, or a withdrawal, adds an amendment; rows are
 *   never changed (triggers). `replaces_id` is deliberately not unique: two computers may correct
 *   the same document offline, and both corrections must be kept (Phase 6).
 * - `document_file`: this workstation's encrypted copy of a document. It holds the random key of
 *   that one file, so it is never synchronised, and a restored database can open its files.
 * - `backup_record.missing_documents`: documents whose file was missing or damaged on this
 *   computer when the backup was made.
 */
export const migration0007Documents: Migration = {
  async up(db: Kysely<unknown>) {
    await syncColumns(
      db.schema
        .createTable('document')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
        .addColumn('category', 'text', (c) => c.notNull().check(CATEGORIES))
        .addColumn('title', 'text')
        .addColumn('captured_on', 'text')
        .addColumn('mime_type', 'text', (c) =>
          c
            .notNull()
            .check(sql`mime_type in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')`),
        )
        .addColumn('size', 'integer', (c) => c.notNull().check(sql`size > 0`))
        .addColumn('sha256', 'text', (c) => c.notNull().check(sql`length(sha256) = 64`)),
    ).execute();
    await sql`create index document_patient_idx on document (patient_id)`.execute(db);

    await syncColumns(
      db.schema
        .createTable('document_amendment')
        .addColumn('id', 'text', (c) => c.primaryKey())
        .addColumn('document_id', 'text', (c) => c.notNull().references('document.id'))
        .addColumn('replaces_id', 'text', (c) => c.references('document_amendment.id'))
        .addColumn('category', 'text', (c) => c.notNull().check(CATEGORIES))
        .addColumn('title', 'text')
        .addColumn('captured_on', 'text')
        .addColumn('withdrawn_reason', 'text', (c) =>
          c.check(
            sql`withdrawn_reason is null
              or withdrawn_reason in ('wrong_patient', 'entered_in_error', 'duplicate')`,
          ),
        ),
    ).execute();
    await sql`create index document_amendment_document_idx
      on document_amendment (document_id, last_hlc)`.execute(db);

    for (const table of ['document', 'document_amendment']) {
      for (const verb of ['update', 'delete']) {
        await sql`create trigger ${sql.raw(`${table}_no_${verb}`)}
          before ${sql.raw(verb)} on ${sql.table(table)}
          begin select raise(abort, 'append_only'); end`.execute(db);
      }
    }

    await db.schema
      .createTable('document_file')
      .addColumn('document_id', 'text', (c) => c.primaryKey().references('document.id'))
      .addColumn('key_hex', 'text', (c) => c.notNull().check(sql`length(key_hex) = 64`))
      // Size and digest of the encrypted file: what a backup copies and compares.
      .addColumn('stored_size', 'integer', (c) => c.notNull().check(sql`stored_size > 0`))
      .addColumn('stored_sha256', 'text', (c) => c.notNull().check(sql`length(stored_sha256) = 64`))
      .addColumn('stored_at', 'text', (c) => c.notNull())
      .execute();

    await sql`alter table backup_record add column missing_documents integer not null default 0
      check (missing_documents >= 0)`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
