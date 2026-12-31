/** Treatment plans (T4.5). Synthetic data only. */
import { join } from 'node:path';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import {
  PlanInputSchema,
  type PlanItemInput,
  type PlanStatus,
  type PlanView,
} from '../../shared/plans';
import { ProcedureInputSchema } from '../../shared/procedures';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { patientData } from '../test-fixtures/synthetic-patients';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { createPatient, getPatient, mergePatients, separateFile } from './patients';
import { createPlan, listPlans, setPlanStatus, updatePlan } from './plans';
import { addProcedure, listProcedures, removeProcedure, updateProcedure } from './procedures';
import type { WriteContext } from './synced-write';

describe('treatment plans', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse('2026-12-21T09:00:00Z');
    let userId: string | null = null;
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db.transaction().execute((trx) => fn({ trx, device, userId, now: new Date((now += 1000)) }));
    userId = await write((w) =>
      createUser(w, {
        username: 'dentiste',
        displayName: 'Dr Test',
        password: 'olivier-sable-nuage',
        roles: ['dentist'],
        mustChangePassword: false,
      }),
    );
    const patient = async (lastName: string) => {
      const result = await write((w) => createPatient(w, patientData({ lastName }), true));
      if (result.status !== 'created') throw new Error('not created');
      return result.patient;
    };
    const file = await patient('Exemple');
    const parse = (feeMillimes: number, nameFr: string) =>
      ProcedureInputSchema.parse({ nameFr, category: 'other', feeMillimes });
    await write((w) => addProcedure(w, parse(62_500, 'Acte A')));
    const [a, b] = await write((w) => addProcedure(w, parse(450_000, 'Acte B')));
    const item = (over: Partial<PlanItemInput> = {}): PlanItemInput => ({
      id: null,
      procedureId: a!.id,
      phase: 1,
      tooth: null,
      surfaces: [],
      feeMillimes: 62_500,
      ...over,
    });
    const plan = (title: string, items: PlanItemInput[]) => PlanInputSchema.parse({ title, items });
    /** Of a saved plan, as the form sends it back. */
    const saved = (p: PlanView) =>
      p.items.map(({ id, procedureId, phase, tooth, surfaces, feeMillimes }) => {
        return { id, procedureId, phase, tooth, surfaces, feeMillimes };
      });
    return {
      ...{ db, write, patient, file, item, saved, parse, a: a!, b: b! },
      create: (
        items = [item()],
        optionOf: string | null = null,
        patientId = file.id,
        title = 'Plan',
      ) => write((w) => createPlan(w, patientId, plan(title, items), optionOf)),
      update: (p: PlanView, items: PlanItemInput[], title = p.title) =>
        write((w) => updatePlan(w, p.id, p.version, plan(title, items))),
      status: (p: PlanView, status: PlanStatus) =>
        write((w) => setPlanStatus(w, p.id, p.version, status)),
    };
  }

  it('keep their items by phase, with the names and fees of the day', async () => {
    const c = await setup();
    const [plan] = await c.create([
      c.item({ phase: 2, procedureId: c.b.id, feeMillimes: 400_000 }),
      c.item({ tooth: 16, surfaces: ['O', 'M'] }),
    ]);
    expect(plan).toMatchObject({
      status: 'draft',
      createdBy: 'Dr Test',
      accepted: null,
      statusChanged: null,
      items: [
        { nameFr: 'Acte A', phase: 1, tooth: 16, surfaces: ['M', 'O'], feeMillimes: 62_500 },
        { nameFr: 'Acte B', phase: 2, tooth: null, surfaces: [], feeMillimes: 400_000 },
      ],
    });
    // The clinic changes its list: the plan does not change, and can still be edited.
    await c.write((w) => updateProcedure(w, c.a.id, 1, c.parse(99_000, 'Autre nom')));
    await c.write((w) => removeProcedure(w, c.b.id, 1));
    expect(await listPlans(c.db, c.file.id)).toEqual([plan]);
    const [edited] = await c.update(plan!, c.saved(plan!), 'Nouveau titre');
    expect(edited).toMatchObject({ title: 'Nouveau titre', items: plan!.items });
    await expect(c.create([c.item({ procedureId: c.b.id })])).rejects.toMatchObject({
      code: 'procedure_unavailable',
    });
    // Another option may copy what the plan already has.
    const [option] = await c.create([c.item({ procedureId: c.b.id })], plan!.id);
    expect(option).toMatchObject({ optionGroup: plan!.id, items: [{ nameFr: 'Acte B' }] });
  });

  it('change item by item while they are drafts, and refuse an outdated change', async () => {
    const c = await setup();
    const [plan] = await c.create([c.item(), c.item({ tooth: 26 }), c.item({ tooth: 36 })]);
    const [first, second] = c.saved(plan!);
    const [changed] = await c.update(plan!, [
      second!,
      { ...first!, feeMillimes: null },
      c.item({ tooth: 46 }),
    ]);
    expect(changed!.items.map((i) => [i.tooth, i.feeMillimes])).toEqual([
      [26, 62_500],
      [null, null],
      [46, 62_500],
    ]);
    expect(changed!.items[0]!.id).toBe(second!.id);
    const stale = { code: 'stale_version' };
    await expect(c.update(plan!, [])).rejects.toMatchObject(stale);
    await expect(c.status(plan!, 'accepted')).rejects.toMatchObject(stale);
    // An item that was removed, and one passed off as another procedure.
    await expect(c.update(changed!, [c.saved(plan!)[2]!])).rejects.toMatchObject(stale);
    await expect(c.update(changed!, [{ ...second!, procedureId: c.b.id }])).rejects.toMatchObject(
      stale,
    );
    await expect(c.create([first!])).rejects.toMatchObject(stale);
    expect(await listPlans(c.db, c.file.id)).toEqual([changed]);
  });

  it('are fixed once accepted, with the total and the date', async () => {
    const c = await setup();
    const [plan] = await c.create([c.item(), c.item({ feeMillimes: 100 })]);
    const [accepted] = await c.status(plan!, 'accepted');
    const acceptance = { at: accepted!.statusChanged!.at, totalMillimes: 62_600 };
    expect(accepted).toMatchObject({ status: 'accepted', accepted: acceptance });
    expect(accepted!.statusChanged!.by).toBe('Dr Test');
    await expect(c.update(accepted!, [])).rejects.toMatchObject({ code: 'plan_not_draft' });
    for (const status of ['draft', 'declined', 'accepted'] as const) {
      await expect(c.status(accepted!, status)).rejects.toMatchObject({
        code: 'status_not_allowed',
      });
    }
    // Stopped by mistake, then taken up again: what was accepted stays.
    const [stopped] = await c.status(accepted!, 'stopped');
    expect(stopped).toMatchObject({ status: 'stopped', accepted: acceptance });
    const [again] = await c.status(stopped!, 'accepted');
    expect(again).toMatchObject({ status: 'accepted', accepted: acceptance });
    for (const change of [{ accepted_total_millimes: 1 }, { accepted_at: '2026-01-01' }]) {
      await expect(c.db.updateTable('treatment_plan').set(change).execute()).rejects.toThrow(
        'append_only',
      );
    }
  });

  it('cannot be accepted empty or with a fee left open', async () => {
    const c = await setup();
    for (const items of [[], [c.item(), c.item({ feeMillimes: null })]]) {
      const [plan] = await c.create(items);
      await expect(c.status(plan!, 'accepted')).rejects.toMatchObject({ code: 'plan_incomplete' });
    }
  });

  it('decline the other options when one is accepted, and allow one at a time', async () => {
    const c = await setup();
    const [unrelated] = await c.create();
    const [first] = await c.create();
    await c.create([c.item()], first!.id, c.file.id, 'Option B');
    const statuses = (plans: PlanView[]) => plans.map((p) => p.status);
    const plans = await c.status(first!, 'accepted');
    expect(statuses(plans)).toEqual(['declined', 'accepted', 'draft']);
    expect(plans[2]).toEqual(unrelated);

    const [declined, accepted] = plans;
    const [draft] = await c.status(declined!, 'draft');
    await expect(c.status(draft!, 'accepted')).rejects.toMatchObject({
      code: 'plan_option_accepted',
    });
    await c.status(accepted!, 'stopped');
    expect(statuses(await c.status(draft!, 'accepted'))).toEqual(['accepted', 'stopped', 'draft']);

    // An option belongs to the same patient.
    const other = await c.patient('Autre');
    const notFound = { code: 'plan_not_found' };
    await expect(c.create([], first!.id, other.id)).rejects.toMatchObject(notFound);
    await expect(c.status({ ...first!, id: other.id }, 'declined')).rejects.toMatchObject(notFound);
  });

  it('are kept whole by the database itself', async () => {
    const c = await setup();
    await c.create([c.item({ tooth: 16, surfaces: ['O'] })]);
    for (const table of ['treatment_plan', 'treatment_plan_item'] as const) {
      await expect(c.db.deleteFrom(table).execute()).rejects.toThrow('append_only');
    }
    await expect(
      c.db.updateTable('treatment_plan_item').set({ name_fr: 'Autre' }).execute(),
    ).rejects.toThrow('append_only');
    for (const change of [
      { tooth_fdi: 19 },
      { tooth_fdi: null },
      { surfaces: 'X' },
      { phase: 0 },
      { fee_millimes: -1 },
      { fee_millimes: 0.5 },
    ]) {
      await expect(
        c.db.updateTable('treatment_plan_item').set(change).execute(),
        JSON.stringify(change),
      ).rejects.toThrow('CHECK');
    }
    for (const change of [{ status: 'accepted' as const }, { accepted_at: '2026-12-21' }]) {
      await expect(c.db.updateTable('treatment_plan').set(change).execute()).rejects.toThrow(
        'CHECK',
      );
    }
  });

  it('queue each change, and write no title, name or fee to the audit log', async () => {
    const c = await setup();
    const [plan] = await c.create(
      [c.item(), c.item({ tooth: 26 })],
      null,
      c.file.id,
      'Confidentiel',
    );
    const [kept] = c.saved(plan!);
    const [updated] = await c.update(plan!, [{ ...kept!, feeMillimes: 71_234 }]);
    await c.status(updated!, 'accepted');
    const events = await c.db
      .selectFrom('sync_outbox')
      .select(['entity_type', 'operation'])
      .where('entity_type', 'like', 'treatment_plan%')
      .execute();
    expect(events.map((e) => `${e.entity_type} ${e.operation}`)).toEqual([
      'treatment_plan create',
      'treatment_plan_item create',
      'treatment_plan_item create',
      'treatment_plan_item update',
      'treatment_plan_item delete',
      // Every save changes the plan too: two offline saves then meet on the same row.
      'treatment_plan update',
      'treatment_plan update',
    ]);
    const audit = JSON.stringify(
      await c.db
        .selectFrom('audit_log')
        .selectAll()
        .where('entity_type', 'like', 'treatment_plan%')
        .execute(),
    );
    expect(audit).toContain('fee_millimes');
    for (const value of ['Confidentiel', 'Acte A', '71234']) expect(audit).not.toContain(value);
    expect((await verifyAuditChain(c.db)).valid).toBe(true);
  });

  it('of merged files are read together, and go back with their own file', async () => {
    const c = await setup();
    const [first] = await c.create();
    const kept = await c.patient('Exemple');
    await c.create([], null, kept.id, 'Plan du dossier gardé');
    await c.write((w) => mergePatients(w, kept, c.file));
    const titles = async (id: string) => (await listPlans(c.db, id)).map((p) => p.title);
    expect(await titles(kept.id)).toEqual(['Plan du dossier gardé', 'Plan']);
    await expect(titles(c.file.id)).rejects.toMatchObject({ code: 'patient_merged' });
    await expect(c.create()).rejects.toMatchObject({ code: 'patient_merged' });
    expect(await c.status(first!, 'accepted')).toHaveLength(2);
    const [duplicate] = (await getPatient(c.db, kept.id)).mergedFiles;
    await c.write((w) => separateFile(w, duplicate!.id, duplicate!.version));
    expect(await titles(kept.id)).toEqual(['Plan du dossier gardé']);
    expect(await listPlans(c.db, c.file.id)).toMatchObject([{ status: 'accepted' }]);
  });
});

describe('migration 0017', () => {
  const tempDir = useTempDir();

  it('adds no plan to an existing database and keeps the rest', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0016_procedure_catalogue');
    expect(error).toBeUndefined();
    const id = '01900000-0000-7000-8000-0000000000b1';
    raw.exec(`
      insert into patient (id, file_number, last_name, first_name, version, created_at, updated_at,
        origin_device_id, last_hlc)
        values ('${id}', 'A-00001', 'Exemple', 'Zoé', 4, '2026-12-20', '2026-12-20', 'd', 'h');
      insert into procedure_catalogue (id, name_fr, category, default_fee_millimes, created_at,
        updated_at, origin_device_id, last_hlc)
        values ('p', 'Acte inventé', 'other', 62500, '2026-12-20', '2026-12-20', 'd', 'h');
    `);
    await old.destroy();
    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await listPlans(db, id)).toEqual([]);
      expect(await getPatient(db, id)).toMatchObject({ fileNumber: 'A-00001', version: 4 });
      expect(await listProcedures(db)).toMatchObject([{ feeMillimes: 62_500 }]);
    } finally {
      await close();
    }
  });
});
