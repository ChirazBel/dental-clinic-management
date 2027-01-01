import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Phase 4: text being typed in a clinical form (TASKS T4.9, docs/DATABASE_SCHEMA.md §2s). Local to
 * this computer and not part of the record: no sync columns, replaced as the user types, and
 * deleted when the form is saved or cancelled. Encrypted like the rest of the database.
 */
export const migration0021FormDraft: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('form_draft')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('user_id', 'text', (c) => c.notNull().references('user_account.id'))
      .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
      .addColumn('form', 'text', (c) =>
        c.notNull().check(sql`form in ('note', 'amendment', 'exam', 'correction')`),
      )
      .addColumn('target_id', 'text', (c) => c.notNull())
      .addColumn('content', 'text', (c) => c.notNull().check(sql`json_valid(content)`))
      .addColumn('saved_at', 'text', (c) => c.notNull())
      .addUniqueConstraint('form_draft_unique', ['user_id', 'form', 'target_id'])
      .execute();
    await sql`create index form_draft_patient_idx on form_draft (patient_id)`.execute(db);
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
