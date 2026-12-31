/** Treatments done (T4.7). Synthetic data only. */
import { join } from 'node:path';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import { AppointmentInputSchema } from '../../shared/appointments';
import { PlanInputSchema } from '../../shared/plans';
import { ProcedureInputSchema } from '../../shared/procedures';
import { TreatmentInputSchema, type TreatmentInput } from '../../shared/treatments';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { patientData } from '../test-fixtures/synthetic-patients';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import { createAppointment, setAppointmentStatus } from './appointments';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { createPatient, getPatient, mergePatients, separateFile } from './patients';
import { createPlan, listPlans, setPlanStatus } from './plans';
import { addProcedure, removeProcedure } from './procedures';
import type { WriteContext } from './synced-write';
import { listTreatments, recordTreatment, withdrawTreatment } from './treatments';

const DAY = '2026-06-22';

describe('treatments done', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse(`${DAY}T06:00:00Z`);
    let userId: string | null = null;
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db.transaction().execute((trx) => fn({ trx, device, userId, now: new Date((now += 1000)) }));
    const user = (username: string, displayName: string, role: 'dentist' | 'assistant') =>
      write((w) =>
        createUser(w, {
          username,
          displayName,
          password: 'olivier-sable-nuage',
          roles: [role],
          mustChangePassword: false,
        }),
      );
    const dentist = await user('dentiste', 'Dr Test', 'dentist');
    const colleague = await user('collegue', 'Dr Autre', 'dentist');
    const assistant = await user('assistante', 'Assistante', 'assistant');
    userId = assistant;
    const patient = async (lastName: string) => {
      const result = await write((w) => createPatient(w, patientData({ lastName }), true));
      if (result.status !== 'created') throw new Error('not created');
      return result.patient;
    };
    const file = await patient('Exemple');
    const [procedure] = await write((w) =>
      addProcedure(
        w,
        ProcedureInputSchema.parse({
          nameFr: 'Acte inventé',
          category: 'other',
          feeMillimes: 62_500,
        }),
      ),
    );
    const record = (over: Partial<TreatmentInput> = {}, patientId = file.id) =>
      write((w) =>
        recordTreatment(
          w,
          patientId,
          TreatmentInputSchema.parse({
            procedureId: procedure!.id,
            planItemId: null,
            tooth: null,
            surfaces: [],
            feeMillimes: 62_500,
            performedOn: DAY,
            performedBy: dentist,
            ...over,
          }),
        ),
      );
    const book = async (time: string, practitionerId = dentist, patientId = file.id) => {
      const input = AppointmentInputSchema.parse({
        ...{ patientId, practitionerId, date: DAY, time, durationMinutes: 30 },
        ...{ typeId: null, notes: null },
      });
      const saved = await write((w) => createAppointment(w, input, { confirmed: true }));
      if (saved.status !== 'saved') throw new Error('not saved');
      return saved.appointment;
    };
    /** A plan with one item, accepted. */
    const plan = async (patientId = file.id) => {
      const item = {
        ...{ id: null, procedureId: procedure!.id, phase: 1 },
        ...{ tooth: 16, surfaces: ['O'], feeMillimes: 50_000 },
      };
      const input = PlanInputSchema.parse({ title: 'Plan inventé', items: [item] });
      const [draft] = await write((w) => createPlan(w, patientId, input, null));
      const [accepted] = await write((w) => setPlanStatus(w, draft!.id, 1, 'accepted'));
      return accepted!;
    };
    const withdraw = (id: string, reason = 'Erreur') =>
      write((w) => withdrawTreatment(w, id, reason));
    return {
      ...{ db, write, patient, file, record, book, plan, withdraw },
      ...{ procedure: procedure!, colleague, assistant },
    };
  }

  it('say what was done, by whom and who recorded it, the last done first', async () => {
    const c = await setup();
    await c.record({ tooth: 16, surfaces: ['O', 'M'] });
    const all = await c.record({ performedOn: '2026-06-01', feeMillimes: null });
    expect(all).toMatchObject([
      {
        nameFr: 'Acte inventé',
        tooth: 16,
        surfaces: ['M', 'O'],
        feeMillimes: 62_500,
        performedOn: DAY,
        performedBy: 'Dr Test',
        recordedBy: 'Assistante',
        visitAt: null,
        planTitle: null,
        withdrawn: null,
      },
      { performedOn: '2026-06-01', feeMillimes: null },
    ]);
    expect(await listTreatments(c.db, c.file.id)).toEqual(all);
  });

  it('need a procedure of the clinic and a dentist with an active account', async () => {
    const c = await setup();
    await expect(c.record({ performedBy: c.assistant })).rejects.toMatchObject({
      code: 'performer_unavailable',
    });
    await c.write((w) => removeProcedure(w, c.procedure.id, 1));
    await expect(c.record()).rejects.toMatchObject({ code: 'procedure_unavailable' });
    expect(await listTreatments(c.db, c.file.id)).toEqual([]);
  });

  it('are linked to the visit of that day, with the same dentist first', async () => {
    const c = await setup();
    const early = await c.book('09:00', c.colleague);
    const own = await c.book('10:00');
    const other = await c.patient('Autre');
    await c.book('08:00', c.colleague, other.id);
    expect((await c.record())[0]!.visitAt).toBe(own.startsAt);
    expect((await c.record({ performedOn: '2026-06-21' })).at(-1)!.visitAt).toBeNull();
    await c.write((w) =>
      setAppointmentStatus(
        w,
        own.id,
        own.version,
        { status: 'cancelled', reason: 'entered_in_error' },
        { confirmed: true },
      ),
    );
    expect((await c.record())[0]!.visitAt).toBe(early.startsAt);
  });

  it('carry out an item of an accepted plan once, until withdrawn', async () => {
    const c = await setup();
    const plan = await c.plan();
    const planItemId = plan.items[0]!.id;
    // The plan keeps its procedure even when the clinic no longer offers it.
    await c.write((w) => removeProcedure(w, c.procedure.id, 1));
    const doneOn = async () => (await listPlans(c.db, c.file.id))[0]!.items[0]!.doneOn;
    expect(await doneOn()).toBeNull();
    const [done] = await c.record({ planItemId, tooth: 16 });
    expect(done).toMatchObject({ planTitle: 'Plan inventé', nameFr: 'Acte inventé' });
    expect(await doneOn()).toBe(DAY);
    const unavailable = { code: 'plan_item_unavailable' };
    await expect(c.record({ planItemId })).rejects.toMatchObject(unavailable);

    await c.withdraw(done!.id);
    expect(await doneOn()).toBeNull();
    // Another procedure, another patient, and a plan that is over.
    await expect(c.record({ planItemId, procedureId: c.file.id })).rejects.toMatchObject(
      unavailable,
    );
    const other = await c.patient('Autre');
    await expect(c.record({ planItemId }, other.id)).rejects.toMatchObject(unavailable);
    await c.write((w) => setPlanStatus(w, plan.id, plan.version, 'stopped'));
    await expect(c.record({ planItemId })).rejects.toMatchObject(unavailable);
  });

  it('are withdrawn once, with a reason, and stay readable', async () => {
    const c = await setup();
    const [first] = await c.record();
    const [withdrawn, ...rest] = await c.withdraw(first!.id, 'Mauvais dossier');
    expect(rest).toEqual([]);
    expect(withdrawn).toMatchObject({
      ...first,
      withdrawn: { by: 'Assistante', reason: 'Mauvais dossier' },
    });
    await expect(c.withdraw(first!.id)).rejects.toMatchObject({ code: 'treatment_withdrawn' });
    const { id } = await c.db
      .selectFrom('procedure_record')
      .select('id')
      .where('reason', 'is not', null)
      .executeTakeFirstOrThrow();
    // A withdrawal is not a treatment.
    await expect(c.withdraw(id)).rejects.toMatchObject({ code: 'treatment_not_found' });
  });

  it('are append-only in the database itself, in one of two shapes', async () => {
    const c = await setup();
    await c.record({ tooth: 16 });
    const table = 'procedure_record' as const;
    await expect(c.db.updateTable(table).set({ fee_millimes: 1 }).execute()).rejects.toThrow(
      'append_only',
    );
    await expect(c.db.deleteFrom(table).execute()).rejects.toThrow('append_only');
    const row = await c.db.selectFrom(table).selectAll().executeTakeFirstOrThrow();
    for (const change of [
      { performed_on: null },
      { performed_on: '2026-02-30' },
      { performed_by: null },
      { name_fr: null },
      { fee_millimes: -1 },
      { fee_millimes: 0.5 },
      { tooth_fdi: 19 },
      { reason: 'Sans retrait' },
      { withdraws_record_id: row.id, reason: 'Avec un acte' },
    ]) {
      await expect(
        c.db
          .insertInto(table)
          .values({ ...row, id: 'x', ...change })
          .execute(),
        JSON.stringify(change),
      ).rejects.toThrow('CHECK');
    }
  });

  it('queue only new records, and write no name, fee or reason to the audit log', async () => {
    const c = await setup();
    const [first] = await c.record({ feeMillimes: 71_234 });
    await c.withdraw(first!.id, 'Motif confidentiel');
    const events = await c.db
      .selectFrom('sync_outbox')
      .select('operation')
      .where('entity_type', '=', 'procedure_record')
      .execute();
    expect(events.map((e) => e.operation)).toEqual(['create', 'create']);
    const audit = JSON.stringify(
      await c.db
        .selectFrom('audit_log')
        .selectAll()
        .where('entity_type', '=', 'procedure_record')
        .execute(),
    );
    expect(audit).toContain('fee_millimes');
    for (const value of ['71234', 'Acte inventé', 'confidentiel']) {
      expect(audit).not.toContain(value);
    }
    expect((await verifyAuditChain(c.db)).valid).toBe(true);
  });

  it('of merged files are read together, and go back with their own file and plan', async () => {
    const c = await setup();
    const plan = await c.plan();
    const kept = await c.patient('Exemple');
    await c.write((w) => mergePatients(w, kept, c.file));
    await c.record({ performedOn: '2026-06-01' }, kept.id);
    const [done] = await c.record({ planItemId: plan.items[0]!.id }, kept.id);
    expect(done!.planTitle).toBe('Plan inventé');
    await expect(c.record()).rejects.toMatchObject({ code: 'patient_merged' });
    const [duplicate] = (await getPatient(c.db, kept.id)).mergedFiles;
    await c.write((w) => separateFile(w, duplicate!.id, duplicate!.version));
    const days = async (id: string) => (await listTreatments(c.db, id)).map((r) => r.performedOn);
    expect(await days(kept.id)).toEqual(['2026-06-01']);
    expect(await days(c.file.id)).toEqual([DAY]);
    expect(await c.withdraw(done!.id)).toHaveLength(1);
  });
});

describe('migration 0018', () => {
  const tempDir = useTempDir();

  it('marks nothing as done in the plans of an existing database', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0017_treatment_plan');
    expect(error).toBeUndefined();
    const id = '01900000-0000-7000-8000-0000000000b1';
    const sync = `'2026-12-20', '2026-12-20', 'd', 'h'`;
    raw.exec(`
      insert into patient (id, file_number, last_name, first_name, created_at, updated_at,
        origin_device_id, last_hlc) values ('${id}', 'A-00001', 'Exemple', 'Zoé', ${sync});
      insert into treatment_plan (id, patient_id, title, option_group_id, content_revision, status,
        accepted_at, accepted_total_millimes, created_at, updated_at, origin_device_id, last_hlc)
        values ('p', '${id}', 'Plan', 'p', 1, 'accepted', '2026-12-20', 500, ${sync});
      insert into treatment_plan_item (id, plan_id, procedure_id, name_fr, phase, position,
        fee_millimes, created_at, updated_at, origin_device_id, last_hlc)
        values ('i', 'p', 'x', 'Acte inventé', 1, 0, 500, ${sync});
    `);
    await old.destroy();
    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await listTreatments(db, id)).toEqual([]);
      expect(await listPlans(db, id)).toMatchObject([
        { accepted: { totalMillimes: 500 }, items: [{ feeMillimes: 500, doneOn: null }] },
      ]);
    } finally {
      await close();
    }
  });
});
