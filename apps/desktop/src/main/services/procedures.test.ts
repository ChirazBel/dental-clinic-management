/** Procedures of the clinic (T4.2). Synthetic data only. */
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, sql, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProcedureInputSchema, type ProcedureInput } from '../../shared/procedures';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { listAppointmentTypes } from './appointment-types';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { addProcedure, listProcedures, removeProcedure, updateProcedure } from './procedures';
import type { WriteContext } from './synced-write';

describe('procedures of the clinic', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse('2026-12-21T09:00:00Z');
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db
        .transaction()
        .execute((trx) => fn({ trx, device, userId: null, now: new Date((now += 1000)) }));
    const parse = (input: Partial<ProcedureInput>) =>
      ProcedureInputSchema.parse({
        nameFr: 'Détartrage',
        category: 'prevention',
        feeMillimes: 62_500,
        ...input,
      });
    return {
      db,
      add: (input: Partial<ProcedureInput> = {}) => write((w) => addProcedure(w, parse(input))),
      update: (id: string, version: number, input: Partial<ProcedureInput>) =>
        write((w) => updateProcedure(w, id, version, parse(input))),
      remove: (id: string, version: number) => write((w) => removeProcedure(w, id, version)),
    };
  }

  it('are listed by category, then by name, and every write returns the list', async () => {
    const s = await setup();
    await s.add({ nameFr: 'Étape 10', category: 'surgery' });
    await s.add({ nameFr: 'Étape 2', category: 'surgery' });
    await s.add({ nameFr: 'Zéro', category: 'consultation', feeMillimes: 0 });
    const list = await s.add({ nameFr: null, nameAr: 'تقويم', category: 'orthodontics' });
    expect(list.map((p) => p.nameFr ?? p.nameAr)).toEqual(['Zéro', 'Étape 2', 'Étape 10', 'تقويم']);
    expect(await listProcedures(s.db)).toEqual(list);
    // Free is not the same as no usual fee.
    expect(list[0]!.feeMillimes).toBe(0);
  });

  it('refuses a name or a code already used, until that procedure is removed', async () => {
    const s = await setup();
    const [first] = await s.add({ nameAr: 'تنظيف', code: 'D1' });
    const exists = { code: 'procedure_exists' };
    await expect(s.add({ nameFr: ' DÉTARTRAGE ' })).rejects.toMatchObject(exists);
    await expect(s.add({ nameFr: 'Autre', nameAr: 'تنظيف' })).rejects.toMatchObject(exists);
    await expect(s.add({ nameFr: 'Autre', code: 'd1' })).rejects.toMatchObject({
      code: 'procedure_code_exists',
    });
    // Procedures without a code or an Arabic name do not collide.
    await s.add({ nameFr: 'Autre' });
    await s.add({ nameFr: 'Encore' });
    // Its own name and code are not duplicates.
    await s.update(first!.id, 1, { nameFr: 'détartrage', nameAr: 'تنظيف', code: 'd1' });
    await s.remove(first!.id, 2);
    expect(await s.add({ code: 'D1' })).toHaveLength(3);
  });

  it('refuses an outdated change and a procedure that was removed', async () => {
    const s = await setup();
    const [{ id } = { id: '' }] = await s.add();
    expect((await s.update(id, 1, { feeMillimes: null }))[0]).toMatchObject({
      feeMillimes: null,
      version: 2,
    });
    const stale = { code: 'stale_version' };
    await expect(s.update(id, 1, { feeMillimes: 1 })).rejects.toMatchObject(stale);
    await expect(s.remove(id, 1)).rejects.toMatchObject(stale);
    expect(await s.remove(id, 2)).toEqual([]);
    const gone = { code: 'procedure_not_found' };
    await expect(s.update(id, 3, {})).rejects.toMatchObject(gone);
    await expect(s.remove(id, 3)).rejects.toMatchObject(gone);
    // The row stays, for what refers to it.
    expect(await s.db.selectFrom('procedure_catalogue').select('name_fr').execute()).toEqual([
      { name_fr: 'Détartrage' },
    ]);
  });

  it('records each change once, with the changed fields only and no value in the audit', async () => {
    const s = await setup();
    const [{ id } = { id: '' }] = await s.add();
    await s.update(id, 1, {});
    await s.update(id, 1, { feeMillimes: 71_250, cnamCode: 'TEST1' });
    await s.remove(id, 2);
    const events = await s.db
      .selectFrom('sync_outbox')
      .select('payload')
      .where('entity_type', '=', 'procedure_catalogue')
      .orderBy('created_at')
      .execute();
    expect(events).toHaveLength(3);
    expect(JSON.parse(events[1]!.payload)).toEqual({
      changes: { default_fee_millimes: 71_250, cnam_code: 'TEST1' },
    });
    const audit = await s.db
      .selectFrom('audit_log')
      .select(['action', 'details'])
      .where('entity_type', '=', 'procedure_catalogue')
      .orderBy('seq')
      .execute();
    expect(audit.map((a) => a.action)).toEqual([
      'procedure_catalogue.create',
      'procedure_catalogue.update',
      'procedure_catalogue.delete',
    ]);
    expect(JSON.stringify(audit)).not.toMatch(/Détartrage|62500|71250|TEST1/);
    expect(await verifyAuditChain(s.db)).toMatchObject({ valid: true });
  });

  it('refuses invalid rows in the database itself', async () => {
    const s = await setup();
    await s.add();
    for (const change of [
      sql`name_fr = null`,
      sql`name_fr = ''`,
      sql`category = 'autre'`,
      sql`default_fee_millimes = -1`,
      sql`default_fee_millimes = 62.5`,
      sql`default_fee_millimes = 100000001`,
      sql`code = ${'x'.repeat(21)}`,
    ]) {
      await expect(sql`update procedure_catalogue set ${change}`.execute(s.db)).rejects.toThrow(
        /constraint/i,
      );
    }
  });
});

describe('migration 0016', () => {
  const tempDir = useTempDir();

  it('adds an empty list to an existing database and keeps the rest', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0015_clinical_note');
    expect(error).toBeUndefined();
    raw.exec(`
      insert into appointment_type (id, name, duration_minutes, colour, created_at, updated_at,
        origin_device_id, last_hlc)
        values ('t', 'Type inventé', 30, 'blue', '2026-12-20', '2026-12-20', 'device', 'hlc');
    `);
    await old.destroy();
    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await listProcedures(db)).toEqual([]);
      expect(await listAppointmentTypes(db)).toMatchObject([{ name: 'Type inventé' }]);
    } finally {
      await close();
    }
  });
});
