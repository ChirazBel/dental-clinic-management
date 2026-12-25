import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

const INSTANT = '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:00.000Z' as const;

/**
 * Phase 3: appointments (TASKS T3.5, docs/DATABASE_SCHEMA.md §2e).
 *
 * `appointment` is synchronised (field-merge) and only written through recordChange().
 * - Overlaps are not refused by the database: the clinic may overbook on purpose, and two
 *   computers working offline may book the same time. The service asks the user first.
 * - `practitioner_id` is a user account id without a foreign key: how accounts travel between
 *   computers is not decided yet (T6.12), and an appointment received before its dentist's
 *   account must be kept, not rejected. The service checks the dentist on every write.
 */
export const migration0006Appointments: Migration = {
  async up(db: Kysely<unknown>) {
    await db.schema
      .createTable('appointment')
      .addColumn('id', 'text', (c) => c.primaryKey())
      .addColumn('patient_id', 'text', (c) => c.notNull().references('patient.id'))
      .addColumn('practitioner_id', 'text', (c) => c.notNull())
      .addColumn('starts_at', 'text', (c) =>
        c.notNull().check(sql`starts_at glob ${sql.lit(INSTANT)}`),
      )
      .addColumn('ends_at', 'text', (c) => c.notNull().check(sql`ends_at glob ${sql.lit(INSTANT)}`))
      .addColumn('status', 'text', (c) =>
        c.notNull().check(
          sql`status in ('scheduled', 'confirmed', 'arrived', 'in_chair', 'completed',
            'cancelled', 'no_show')`,
        ),
      )
      .addColumn('cancel_reason', 'text', (c) =>
        c.check(
          sql`cancel_reason is null or cancel_reason in ('patient', 'clinic', 'entered_in_error')`,
        ),
      )
      .addColumn('notes', 'text')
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
      .addCheckConstraint('appointment_ends_after_start', sql`ends_at > starts_at`)
      .addCheckConstraint(
        'appointment_cancel_reason',
        sql`(status = 'cancelled') = (cancel_reason is not null)`,
      )
      .execute();
    await sql`create index appointment_starts_idx on appointment (starts_at)`.execute(db);
    await sql`create index appointment_patient_idx on appointment (patient_id, starts_at)`.execute(
      db,
    );
  },

  async down() {
    throw new Error('Down migrations are not supported');
  },
};
