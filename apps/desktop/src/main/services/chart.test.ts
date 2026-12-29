/** Findings on the teeth (T4.1, T4.3). Synthetic data only. */
import { join } from 'node:path';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import {
  FindingInputSchema,
  findingsOn,
  type FindingEndReason,
  type FindingView,
} from '../../shared/chart';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { patientData } from '../test-fixtures/synthetic-patients';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import { verifyAuditChain } from './audit';
import { endFinding, getChart, recordFinding } from './chart';
import { DeviceContext } from './device';
import { createPatient, mergePatients } from './patients';
import type { WriteContext } from './synced-write';

describe('dental chart', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse('2026-12-01T09:00:00Z');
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
    const { id } = await patient('Exemple');
    return {
      db,
      id,
      patient,
      write,
      nextDay: () => (now += 86_400_000),
      chart: () => getChart(db, id),
      record: (
        tooth: number,
        condition: string,
        surfaces = '',
        replaces: Pick<FindingView, 'id' | 'version'>[] = [],
        patientId = id,
      ) =>
        write((w) =>
          recordFinding(
            w,
            patientId,
            FindingInputSchema.parse({
              tooth,
              condition,
              surfaces: [...surfaces],
              replaces: replaces.map(({ id, version }) => ({ id, version })),
            }),
          ),
        ),
      end: (f: FindingView, reason: FindingEndReason = 'resolved', version = f.version) =>
        write((w) => endFinding(w, f.id, version, reason)),
    };
  }

  it('records a finding, with its faces in one order', async () => {
    const c = await setup();
    const [caries] = await c.record(16, 'caries', 'DOM');
    expect(caries).toMatchObject({
      tooth: 16,
      condition: 'caries',
      surfaces: ['M', 'O', 'D'],
      recordedBy: 'Dr Test',
      ended: null,
      version: 1,
    });
    expect(await c.chart()).toEqual([caries]);
  });

  it('replaces a finding and still shows the chart of an earlier day', async () => {
    const c = await setup();
    const [caries] = await c.record(16, 'caries', 'O');
    c.nextDay();
    const chart = await c.record(16, 'restoration', 'O', [caries!]);
    expect(findingsOn(chart, null).map((f) => f.condition)).toEqual(['restoration']);
    expect(findingsOn(chart, '2026-12-01').map((f) => f.condition)).toEqual(['caries']);
    expect(chart[0]).toMatchObject({ ended: { by: 'Dr Test', reason: 'replaced' }, version: 2 });
    const row = await c.db
      .selectFrom('tooth_condition')
      .select('replaced_by_id')
      .where('id', '=', caries!.id)
      .executeTakeFirstOrThrow();
    expect(row.replaced_by_id).toBe(chart[1]!.id);
  });

  it('refuses a finding that contradicts another one, and writes nothing', async () => {
    const c = await setup();
    const [crown] = await c.record(16, 'crown');
    for (const condition of ['crown', 'missing']) {
      await expect(c.record(16, condition)).rejects.toMatchObject({ code: 'finding_contradicts' });
    }
    // Another tooth, and another patient, have nothing to do with it.
    await c.record(17, 'missing');
    await c.record(16, 'missing', '', [], (await c.patient('Autre')).id);
    expect((await c.chart()).map((f) => [f.tooth, f.condition])).toEqual([
      [16, 'crown'],
      [17, 'missing'],
    ]);
    await c.record(16, 'missing', '', [crown!]);
    expect(findingsOn(await c.chart(), null).map((f) => f.condition)).toEqual([
      'missing',
      'missing',
    ]);
  });

  it('refuses to replace a finding that changed, or that is not of this tooth and patient', async () => {
    const c = await setup();
    const [caries] = await c.record(16, 'caries', 'O');
    const stale = { code: 'stale_version' };
    await expect(c.record(17, 'restoration', 'O', [caries!])).rejects.toMatchObject(stale);
    const other = await c.patient('Autre');
    await expect(c.record(16, 'restoration', 'O', [caries!], other.id)).rejects.toMatchObject(
      stale,
    );
    await expect(
      c.record(16, 'restoration', 'O', [{ id: caries!.id, version: 2 }]),
    ).rejects.toMatchObject(stale);
    await c.end(caries!);
    await expect(c.record(16, 'restoration', 'O', [caries!])).rejects.toMatchObject(stale);
    expect(await c.chart()).toHaveLength(1);
    expect(await getChart(c.db, other.id)).toEqual([]);
  });

  it('ends a finding once, with a reason, and keeps it', async () => {
    const c = await setup();
    const [caries] = await c.record(16, 'caries', 'O');
    await expect(c.end(caries!, 'resolved', 2)).rejects.toMatchObject({ code: 'stale_version' });
    const [ended] = await c.end(caries!, 'entered_in_error');
    expect(ended).toMatchObject({ ended: { reason: 'entered_in_error' }, version: 2 });
    await expect(c.end(ended!)).rejects.toMatchObject({ code: 'stale_version' });
    await expect(
      c.write((w) => endFinding(w, '01900000-0000-7000-8000-000000000000', 1, 'resolved')),
    ).rejects.toMatchObject({ code: 'finding_not_found' });
  });

  it('is append-only in the database itself', async () => {
    const c = await setup();
    const [caries] = await c.record(16, 'caries', 'O');
    const update = c.db.updateTable('tooth_condition').where('id', '=', caries!.id);
    await expect(update.set({ surfaces: 'M' }).execute()).rejects.toThrow('append_only');
    await expect(update.set({ condition_code: 'crown' }).execute()).rejects.toThrow('append_only');
    await expect(c.db.deleteFrom('tooth_condition').execute()).rejects.toThrow('append_only');
    await c.end(caries!);
    await expect(update.set({ ended_at: null, end_reason: null }).execute()).rejects.toThrow(
      'append_only',
    );
  });

  it('refuses a tooth that does not exist, in the database itself', async () => {
    const c = await setup();
    await c.record(16, 'crown');
    const row = await c.db.selectFrom('tooth_condition').selectAll().executeTakeFirstOrThrow();
    for (const [i, tooth_fdi] of [0, 10, 19, 49, 56, 86, 91, 16.5].entries()) {
      await expect(
        c.db
          .insertInto('tooth_condition')
          .values({ ...row, id: `x${i}`, tooth_fdi })
          .execute(),
      ).rejects.toThrow('CHECK');
    }
  });

  it('queues every change, and audits field names without values', async () => {
    const c = await setup();
    const [caries] = await c.record(16, 'caries', 'O');
    await c.record(16, 'restoration', 'O', [caries!]);
    const events = await c.db
      .selectFrom('sync_outbox')
      .select(['operation'])
      .where('entity_type', '=', 'tooth_condition')
      .execute();
    expect(events.map((e) => e.operation).sort()).toEqual(['create', 'create', 'update']);
    const audit = await c.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_type', '=', 'tooth_condition')
      .execute();
    expect(audit).toHaveLength(3);
    expect(JSON.stringify(audit)).toContain('condition_code');
    expect(JSON.stringify(audit)).not.toMatch(/caries|restoration/);
    expect((await verifyAuditChain(c.db)).valid).toBe(true);
  });

  it('reads the findings of merged files together', async () => {
    const c = await setup();
    const [crown] = await c.record(16, 'crown');
    const [duplicate, kept] = [
      await c.db.selectFrom('patient').selectAll().executeTakeFirstOrThrow(),
      await c.patient('Exemple'),
    ];
    await c.record(26, 'missing', '', [], kept.id);
    await c.write((w) => mergePatients(w, kept, duplicate));
    expect((await getChart(c.db, kept.id)).map((f) => f.tooth)).toEqual([16, 26]);
    await expect(c.chart()).rejects.toMatchObject({ code: 'patient_merged' });
    await expect(c.record(16, 'missing', '', [], kept.id)).rejects.toMatchObject({
      code: 'finding_contradicts',
    });
    // A finding made in the other file is ended from the file that is kept.
    expect(await c.end(crown!)).toHaveLength(2);
  });
});

describe('migration 0014', () => {
  const tempDir = useTempDir();

  it('adds an empty chart to the patients of an existing database', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0013_patient_merge');
    expect(error).toBeUndefined();
    const id = '01900000-0000-7000-8000-0000000000b1';
    raw.exec(`insert into patient (id, file_number, last_name, first_name, version, created_at,
      updated_at, origin_device_id, last_hlc)
      values ('${id}', 'A-00001', 'Exemple', 'Zoé', 4, '2026-12-20', '2026-12-20', 'd', 'h')`);
    await old.destroy();

    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await getChart(db, id)).toEqual([]);
    } finally {
      await close();
    }
  });
});
