/** Appointment types (T3.13). Synthetic data only. */
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, sql, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AppointmentTypeInputSchema,
  type AppointmentTypeInput,
} from '../../shared/appointment-types';
import type { AppointmentUpdateData } from '../../shared/appointments';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { patientData } from '../test-fixtures/synthetic-patients';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import {
  addAppointmentType,
  listAppointmentTypes,
  removeAppointmentType,
  updateAppointmentType,
} from './appointment-types';
import { createAppointment, getAppointment, updateAppointment } from './appointments';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { createPatient } from './patients';
import type { WriteContext } from './synced-write';

const DAY = '2026-12-21';

describe('appointment types', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse(`${DAY}T09:00:00Z`);
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db
        .transaction()
        .execute((trx) => fn({ trx, device, userId: null, now: new Date((now += 1000)) }));
    const parse = (input: Partial<AppointmentTypeInput>) =>
      AppointmentTypeInputSchema.parse({
        name: 'Contrôle',
        durationMinutes: 20,
        colour: 'green',
        ...input,
      });
    const find = async (name: string) =>
      (await listAppointmentTypes(db)).find((type) => type.name === name)!;
    return {
      db,
      write,
      find,
      names: async () => (await listAppointmentTypes(db)).map((type) => type.name),
      add: async (input: Partial<AppointmentTypeInput> = {}) => {
        const data = parse(input);
        await write((w) => addAppointmentType(w, data));
        return find(data.name);
      },
      update: (id: string, version: number, input: Partial<AppointmentTypeInput>) =>
        write((w) => updateAppointmentType(w, id, version, parse(input))),
      remove: (id: string, version: number) => write((w) => removeAppointmentType(w, id, version)),
    };
  }

  /** A dentist and a patient, to book appointments with a type. */
  async function withAppointments() {
    const s = await setup();
    const practitionerId = await s.write((w) =>
      createUser(w, {
        username: 'alpha',
        displayName: 'Dr Alpha',
        password: 'olivier-sable-nuage',
        roles: ['dentist'],
        mustChangePassword: false,
      }),
    );
    const created = await s.write((w) => createPatient(w, patientData(), true));
    if (created.status !== 'created') throw new Error('not created');
    const patientId = created.patient.id;
    const slot = (typeId: string | null): AppointmentUpdateData => ({
      practitionerId,
      date: DAY,
      time: '14:00',
      durationMinutes: 30,
      typeId,
      notes: null,
    });
    const book = async (typeId: string | null) => {
      const result = await s.write((w) =>
        createAppointment(w, { ...slot(typeId), patientId }, { confirmed: true }),
      );
      if (result.status !== 'saved') throw new Error('not saved');
      return result.appointment;
    };
    const change = (id: string, version: number, typeId: string | null) =>
      s.write((w) => updateAppointment(w, id, version, slot(typeId), { confirmed: false }));
    return { ...s, book, change };
  }

  it('lists the types by name, as a French reader expects', async () => {
    const s = await setup();
    for (const name of ['Urgence', 'Étape 10', 'Étape 2', 'détartrage']) await s.add({ name });
    expect(await s.names()).toEqual(['détartrage', 'Étape 2', 'Étape 10', 'Urgence']);
    expect(await s.find('Urgence')).toEqual({
      id: expect.any(String) as string,
      name: 'Urgence',
      durationMinutes: 20,
      colour: 'green',
      version: 1,
    });
  });

  it('refuses a name already used, whatever its case, until that type is removed', async () => {
    const s = await setup();
    const first = await s.add({ name: 'Contrôle' });
    const other = await s.add({ name: 'Urgence' });
    const taken = { code: 'appointment_type_exists' };
    await expect(s.add({ name: ' CONTRÔLE ' })).rejects.toMatchObject(taken);
    await expect(s.update(other.id, 1, { name: 'contrôle' })).rejects.toMatchObject(taken);
    // Its own name is not a duplicate.
    await s.update(first.id, 1, { name: 'contrôle' });
    await s.remove(first.id, 2);
    await s.add({ name: 'Contrôle' });
    expect(await s.names()).toEqual(['Contrôle', 'Urgence']);
  });

  it('refuses an outdated change and a type that was removed', async () => {
    const s = await setup();
    const { id } = await s.add();
    await s.update(id, 1, { durationMinutes: 25 });
    expect(await s.find('Contrôle')).toMatchObject({ durationMinutes: 25, version: 2 });
    await expect(s.update(id, 1, { colour: 'red' })).rejects.toMatchObject({
      code: 'stale_version',
    });
    await expect(s.remove(id, 1)).rejects.toMatchObject({ code: 'stale_version' });
    await s.remove(id, 2);
    const gone = { code: 'appointment_type_not_found' };
    await expect(s.update(id, 3, {})).rejects.toMatchObject(gone);
    await expect(s.remove(id, 3)).rejects.toMatchObject(gone);
  });

  it('records each change once, with the changed fields only and no value in the audit', async () => {
    const s = await setup();
    const { id } = await s.add();
    await s.update(id, 1, {});
    await s.update(id, 1, { colour: 'red' });
    await s.remove(id, 2);
    const events = await s.db
      .selectFrom('sync_outbox')
      .select('payload')
      .where('entity_type', '=', 'appointment_type')
      .orderBy('created_at')
      .execute();
    expect(events).toHaveLength(3);
    expect(JSON.parse(events[1]!.payload)).toEqual({ changes: { colour: 'red' } });
    const audit = await s.db
      .selectFrom('audit_log')
      .select(['action', 'details'])
      .where('entity_type', '=', 'appointment_type')
      .orderBy('seq')
      .execute();
    expect(audit.map((a) => a.action)).toEqual([
      'appointment_type.create',
      'appointment_type.update',
      'appointment_type.delete',
    ]);
    expect(JSON.stringify(audit)).not.toContain('Contrôle');
    expect(await verifyAuditChain(s.db)).toMatchObject({ valid: true });
  });

  it('accepts a name, a real duration and a known colour only', () => {
    const ok = (over: object) =>
      AppointmentTypeInputSchema.safeParse({
        name: 'x',
        durationMinutes: 30,
        colour: 'blue',
        ...over,
      }).success;
    expect(ok({})).toBe(true);
    for (const bad of [
      { name: '  ' },
      { name: '\u202e' },
      { name: 'x'.repeat(61) },
      { durationMinutes: 0 },
      { durationMinutes: 7 },
      { durationMinutes: 485 },
      { colour: '#ff0000' },
      { id: 'x' },
    ]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('gives an appointment a type, changes it and takes it away', async () => {
    const s = await withAppointments();
    const [checkup, urgent] = [await s.add(), await s.add({ name: 'Urgence', colour: 'red' })];
    const a = await s.book(checkup.id);
    expect(a.type).toEqual({ id: checkup.id, name: 'Contrôle', colour: 'green' });
    await s.change(a.id, 1, urgent.id);
    expect((await getAppointment(s.db, a.id)).type?.name).toBe('Urgence');
    await s.change(a.id, 2, null);
    expect(await getAppointment(s.db, a.id)).toMatchObject({ type: null, version: 3 });
    const last = await s.db
      .selectFrom('sync_outbox')
      .select('payload')
      .where('entity_type', '=', 'appointment')
      .orderBy('created_at', 'desc')
      .executeTakeFirstOrThrow();
    expect(JSON.parse(last.payload)).toEqual({ changes: { type_id: null } });
  });

  it('keeps a removed type on its appointments, but gives it to no other', async () => {
    const s = await withAppointments();
    const type = await s.add();
    const [mine, other] = [await s.book(type.id), await s.book(null)];
    await s.remove(type.id, 1);
    expect((await getAppointment(s.db, mine.id)).type?.name).toBe('Contrôle');
    // Editing that appointment does not lose its type.
    expect(await s.change(mine.id, 1, type.id)).toMatchObject({ status: 'saved' });
    const unavailable = { code: 'appointment_type_unavailable' };
    await expect(s.change(other.id, 1, type.id)).rejects.toMatchObject(unavailable);
    await expect(s.book(type.id)).rejects.toMatchObject(unavailable);
    await expect(s.book(mine.id)).rejects.toMatchObject(unavailable);
  });

  it('changes no appointment when the type gets another duration', async () => {
    const s = await withAppointments();
    const type = await s.add();
    const before = await s.book(type.id);
    await s.update(type.id, 1, { durationMinutes: 60 });
    expect(await getAppointment(s.db, before.id)).toEqual(before);
  });

  it('refuses invalid rows in the database itself', async () => {
    const s = await setup();
    await s.add();
    for (const change of [sql`name = ''`, sql`duration_minutes = 0`, sql`colour = 'noir'`]) {
      await expect(sql`update appointment_type set ${change}`.execute(s.db)).rejects.toThrow(
        /constraint/i,
      );
    }
  });
});

describe('migration 0010', () => {
  const tempDir = useTempDir();

  it('keeps the appointments of an existing database, without a type', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0009_waiting_list');
    expect(error).toBeUndefined();
    const meta = `'2026-12-20', '2026-12-20', 'device', 'hlc'`;
    raw.exec(`
      insert into patient (id, file_number, last_name, first_name, created_at, updated_at, origin_device_id, last_hlc)
        values ('p', 'A-00001', 'Exemple', 'Test', ${meta});
      insert into appointment (id, patient_id, practitioner_id, starts_at, ends_at, status, notes,
        created_at, updated_at, origin_device_id, last_hlc)
        values ('a', 'p', 'd', '2026-12-21T13:00:00.000Z', '2026-12-21T13:30:00.000Z',
        'confirmed', 'Remarque inventée', ${meta});
    `);
    await old.destroy();

    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await getAppointment(db, 'a')).toMatchObject({
        startsAt: '2026-12-21T13:00:00.000Z',
        status: 'confirmed',
        notes: 'Remarque inventée',
        type: null,
        version: 1,
      });
      expect(await listAppointmentTypes(db)).toEqual([]);
    } finally {
      await close();
    }
  });
});
