/** Opening hours, closed days (T3.7) and hours of a period (T3.18). Synthetic data only. */
import { join } from 'node:path';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import { Kysely, sql, SqliteDialect } from 'kysely';
import { Migrator } from 'kysely/migration';
import { describe, expect, it } from 'vitest';
import { AppointmentInputSchema, AppointmentUpdateSchema } from '../../shared/appointments';
import {
  ClosureInputSchema,
  ClosureListSchema,
  dayOpening,
  OpeningHoursSchema,
  SeasonInputSchema,
  type ClosureInput,
  type OpeningHours,
  type SeasonInput,
} from '../../shared/opening';
import { patientData } from '../test-fixtures/synthetic-patients';
import { keyConnection, openDatabase } from '../db/connection';
import { bundledMigrationProvider } from '../db/migrations';
import { TEST_KEY, useTempDir, useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import { createAppointment, setAppointmentStatus, updateAppointment } from './appointments';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import {
  addClosures,
  addSeason,
  getOpening,
  listPlannedClosures,
  listPlannedSeasons,
  removeClosure,
  removeSeason,
  saveOpeningHours,
  updateSeason,
} from './opening';
import { createPatient } from './patients';
import type { WriteContext } from './synced-write';

/** Shorter days, and an evening on Saturday, as during Ramadan. */
const SHORT = [{ from: '09:00', to: '14:00' }];
const SEASON: SeasonInput = {
  name: 'Ramadan inventé',
  from: '2026-12-23',
  to: '2027-01-20',
  hours: {
    mon: SHORT,
    tue: SHORT,
    wed: SHORT,
    thu: SHORT,
    fri: SHORT,
    sat: [{ from: '20:30', to: '23:00' }],
    sun: [],
  },
};

/** A Monday. */
const MONDAY = '2026-12-21';
const SUNDAY = '2026-12-27';
const DAY = [
  { from: '08:30', to: '13:00' },
  { from: '15:00', to: '18:30' },
];
const HOURS: OpeningHours = {
  mon: DAY,
  tue: DAY,
  wed: DAY,
  thu: DAY,
  fri: DAY,
  sat: [{ from: '08:30', to: '13:00' }],
  sun: [],
};

describe('opening hours and closures', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db, raw } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse(`${MONDAY}T07:00:00Z`);
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db
        .transaction()
        .execute((trx) => fn({ trx, device, userId: null, now: new Date((now += 1000)) }));
    const practitionerId = await write((w) =>
      createUser(w, {
        username: 'alpha',
        displayName: 'Dr Alpha',
        password: 'olivier-sable-nuage',
        roles: ['dentist'],
        mustChangePassword: false,
      }),
    );
    const created = await write((w) => createPatient(w, patientData(), true));
    if (created.status !== 'created') throw new Error('not created');
    const patientId = created.patient.id;
    const slot = (date: string, time: string, durationMinutes = 30) => ({
      practitionerId,
      date,
      time,
      durationMinutes,
      typeId: null,
      notes: null,
    });
    return {
      db,
      raw,
      write,
      slot,
      now: () => new Date(now),
      save: (version: number | null, hours = HOURS) =>
        write((w) => saveOpeningHours(w, version, hours)),
      close: (...closures: ClosureInput[]) =>
        write((w) => addClosures(w, ClosureListSchema.parse(closures))),
      book: (date: string, time: string, minutes = 30, confirmed = false) =>
        write((w) =>
          createAppointment(
            w,
            AppointmentInputSchema.parse({ patientId, ...slot(date, time, minutes) }),
            { confirmed },
          ),
        ),
      season: (over: Partial<SeasonInput> = {}) =>
        write((w) => addSeason(w, SeasonInputSchema.parse({ ...SEASON, ...over }))),
      planned: () => listPlannedSeasons(db, new Date(now)),
      week: () => getOpening(db, { from: MONDAY, to: SUNDAY }),
    };
  }

  it('saves the week once per clinic, and then only the days that changed', async () => {
    const s = await setup();
    expect(await s.week()).toEqual({ hours: null, hoursVersion: null, seasons: [], closures: [] });
    await s.save(null);
    expect(await s.week()).toEqual({ hours: HOURS, hoursVersion: 1, seasons: [], closures: [] });
    await s.save(1);
    await s.save(1, { ...HOURS, sat: [] });
    expect(await s.week()).toMatchObject({ hours: { sat: [] }, hoursVersion: 2 });
    const events = await s.db
      .selectFrom('sync_outbox')
      .select(['entity_id', 'operation', 'payload'])
      .where('entity_type', '=', 'clinic_hours')
      .orderBy('seq')
      .execute();
    const { clinic_id } = await s.db
      .selectFrom('clinic')
      .select('clinic_id')
      .executeTakeFirstOrThrow();
    expect(events.map((e) => [e.entity_id, e.operation])).toEqual([
      [clinic_id, 'create'],
      [clinic_id, 'update'],
    ]);
    expect(JSON.parse(events[1]!.payload)).toEqual({ changes: { sat: '[]' } });
    expect((await verifyAuditChain(s.db)).valid).toBe(true);
  });

  it('refuses hours based on an older version', async () => {
    const s = await setup();
    await s.save(null);
    await expect(s.save(null)).rejects.toMatchObject({ code: 'stale_version' });
    await s.save(1, { ...HOURS, sat: [] });
    await expect(s.save(1)).rejects.toMatchObject({ code: 'stale_version' });
  });

  it.each([
    ['ends before it starts', [{ from: '13:00', to: '08:00' }]],
    ['is empty', [{ from: '08:00', to: '08:00' }]],
    ['overlaps the next one', [DAY[0], { from: '12:00', to: '18:00' }]],
    ['is out of order', [DAY[1], DAY[0]]],
    ['is not a time', [{ from: '8:00', to: '25:00' }]],
    ['is one too many', [...DAY, { from: '19:00', to: '20:00' }]],
  ])('refuses a period that %s', (_name, mon) => {
    expect(OpeningHoursSchema.safeParse({ ...HOURS, mon }).success).toBe(false);
  });

  it('refuses a closure that is reversed, too long or of an unknown kind', () => {
    const base = { from: MONDAY, to: MONDAY, reason: 'leave', label: null };
    const valid = (over: object) => ClosureInputSchema.safeParse({ ...base, ...over }).success;
    expect(valid({})).toBe(true);
    expect(valid({ to: '2026-12-20' })).toBe(false);
    expect(valid({ to: '2027-12-22' })).toBe(false);
    expect(valid({ reason: 'party' })).toBe(false);
    expect(valid({ extra: 1 })).toBe(false);
  });

  it('adds closures once, lists those that touch the days asked for, and removes them', async () => {
    const s = await setup();
    const leave = {
      from: '2026-12-24',
      to: '2027-01-02',
      reason: 'leave',
      label: 'Congé',
    } as const;
    await s.close(leave, { from: '2026-12-17', to: '2026-12-17', reason: 'revolution' });
    await s.close(leave);
    const { closures } = await s.week();
    expect(closures).toMatchObject([leave]);
    expect((await getOpening(s.db, { from: '2027-01-02', to: '2027-01-02' })).closures).toEqual(
      closures,
    );
    expect((await getOpening(s.db, { from: '2027-01-03', to: '2027-01-31' })).closures).toEqual([]);
    const { id } = closures[0]!;
    await expect(s.write((w) => removeClosure(w, id, 2))).rejects.toMatchObject({
      code: 'stale_version',
    });
    await s.write((w) => removeClosure(w, id, 1));
    expect((await s.week()).closures).toEqual([]);
    await expect(s.write((w) => removeClosure(w, id, 2))).rejects.toMatchObject({
      code: 'closure_not_found',
    });
    const audit = await s.db
      .selectFrom('audit_log')
      .select(['action', 'details'])
      .where('entity_type', '=', 'clinic_closure')
      .orderBy('seq')
      .execute();
    expect(audit.map((a) => a.action)).toEqual([
      'clinic_closure.create',
      'clinic_closure.create',
      'clinic_closure.delete',
    ]);
    expect(JSON.stringify(audit)).not.toContain('Congé');
  });

  it('tells how many appointments to come are booked on the closed days', async () => {
    const s = await setup();
    await s.book('2026-12-24', '09:00');
    const cancelled = await s.book('2026-12-24', '10:00');
    if (cancelled.status !== 'saved') throw new Error('not saved');
    await s.write((w) =>
      setAppointmentStatus(
        w,
        cancelled.appointment.id,
        1,
        { status: 'cancelled', reason: 'clinic' },
        { confirmed: false },
      ),
    );
    await s.book('2026-12-26', '09:00');
    await s.close(
      { from: '2026-12-17', to: '2026-12-17', reason: 'revolution' },
      { from: '2026-12-24', to: '2026-12-25', reason: 'leave' },
      { from: '2027-01-01', to: '2027-01-01', reason: 'new_year' },
    );
    const planned = await listPlannedClosures(s.db, s.now());
    expect(planned.map((c) => [c.reason, c.booked])).toEqual([
      ['leave', 1],
      ['new_year', 0],
    ]);
  });

  describe('booking', () => {
    it('asks nothing until the hours are entered', async () => {
      const s = await setup();
      expect(await s.book(SUNDAY, '23:00')).toMatchObject({ status: 'saved' });
    });

    it('accepts a time inside a period, to the minute', async () => {
      const s = await setup();
      await s.save(null);
      expect(await s.book(MONDAY, '08:30', 270)).toMatchObject({ status: 'saved' });
      expect(await s.book(MONDAY, '18:00')).toMatchObject({ status: 'saved' });
    });

    it.each([
      ['before opening', MONDAY, '08:15', { kind: 'outside_hours', periods: DAY }],
      ['into the break', MONDAY, '12:45', { kind: 'outside_hours', periods: DAY }],
      ['after closing', MONDAY, '18:15', { kind: 'outside_hours', periods: DAY }],
      ['on a closed weekday', SUNDAY, '10:00', { kind: 'closed_day' }],
    ])('asks first %s, then saves', async (_name, date, time, closed) => {
      const s = await setup();
      await s.save(null);
      expect(await s.book(date, time)).toEqual({ status: 'confirm', overlaps: [], closed });
      expect(await s.db.selectFrom('appointment').selectAll().execute()).toEqual([]);
      expect(await s.book(date, time, 30, true)).toMatchObject({ status: 'saved' });
    });

    it('asks on a closed day even when no hours were entered', async () => {
      const s = await setup();
      await s.close({ from: '2026-12-24', to: '2026-12-25', reason: 'leave' });
      expect(await s.book('2026-12-25', '10:00')).toMatchObject({
        status: 'confirm',
        closed: { kind: 'closure', closure: { reason: 'leave' } },
      });
      expect(await s.book('2026-12-26', '10:00')).toMatchObject({ status: 'saved' });
    });

    it('tells everything at once', async () => {
      const s = await setup();
      await s.book(SUNDAY, '10:00');
      await s.save(null);
      const r = await s.book(SUNDAY, '10:15');
      expect(r).toMatchObject({ status: 'confirm', closed: { kind: 'closed_day' } });
      expect(r.status === 'confirm' && r.overlaps).toHaveLength(1);
    });

    it('asks again when the time changes or is taken back, not for a note', async () => {
      const s = await setup();
      const booked = await s.book(SUNDAY, '10:00');
      if (booked.status !== 'saved') throw new Error('not saved');
      await s.save(null);
      const { id } = booked.appointment;
      const edit = (version: number, over: object) =>
        s.write((w) =>
          updateAppointment(
            w,
            id,
            version,
            AppointmentUpdateSchema.parse({ ...s.slot(SUNDAY, '10:00'), ...over }),
            { confirmed: false },
          ),
        );
      expect(await edit(1, { notes: 'Remarque inventée' })).toMatchObject({ status: 'saved' });
      expect(await edit(2, { time: '11:00' })).toMatchObject({ status: 'confirm', overlaps: [] });
      const status = (version: number, change: Parameters<typeof setAppointmentStatus>[3]) =>
        s.write((w) => setAppointmentStatus(w, id, version, change, { confirmed: false }));
      expect(await status(2, { status: 'cancelled', reason: 'patient' })).toMatchObject({
        status: 'saved',
      });
      expect(await status(3, { status: 'scheduled' })).toMatchObject({
        status: 'confirm',
        closed: { kind: 'closed_day' },
      });
    });
  });

  describe('hours of a period', () => {
    it('replace the usual hours from the first to the last day', async () => {
      const s = await setup();
      await s.save(null);
      await s.season();
      const opening = await getOpening(s.db, { from: MONDAY, to: '2027-01-31' });
      expect(opening.seasons).toEqual([{ ...SEASON, id: expect.any(String), version: 1 }]);
      const periods = (date: string) => dayOpening(opening, date).periods;
      expect(periods('2026-12-22')).toEqual(DAY);
      expect(periods('2026-12-23')).toEqual(SHORT);
      expect(periods('2026-12-26')).toEqual([{ from: '20:30', to: '23:00' }]);
      expect(periods('2027-01-20')).toEqual(SHORT);
      expect(periods('2027-01-21')).toEqual(DAY);
      // Only read for the days it touches.
      const seasons = async (from: string, to: string) =>
        (await getOpening(s.db, { from, to })).seasons.length;
      expect(await seasons(MONDAY, '2026-12-22')).toBe(0);
      expect(await seasons(MONDAY, '2026-12-23')).toBe(1);
      expect(await seasons('2027-01-20', '2027-01-31')).toBe(1);
      expect(await seasons('2027-01-21', '2027-01-31')).toBe(0);
    });

    it('are used by the question before booking, and a closed day still wins', async () => {
      const s = await setup();
      await s.save(null);
      await s.season();
      expect(await s.book('2026-12-22', '16:00')).toMatchObject({ status: 'saved' });
      expect(await s.book('2026-12-23', '16:00')).toEqual({
        status: 'confirm',
        overlaps: [],
        closed: { kind: 'outside_hours', periods: SHORT },
      });
      expect(await s.book('2026-12-26', '21:00')).toMatchObject({ status: 'saved' });
      await s.close({ from: '2026-12-24', to: '2026-12-24', reason: 'leave' });
      expect(await s.book('2026-12-24', '10:00')).toMatchObject({ closed: { kind: 'closure' } });
    });

    it('apply even when the usual hours were never entered', async () => {
      const s = await setup();
      await s.season();
      expect(await s.book('2026-12-23', '16:00')).toMatchObject({ status: 'confirm' });
      expect(await s.book('2026-12-22', '23:00')).toMatchObject({ status: 'saved' });
    });

    it('cannot cover the same day twice, but can follow each other', async () => {
      const s = await setup();
      await s.season();
      const overlap = { code: 'season_overlap' };
      await expect(s.season({ from: '2027-01-20', to: '2027-02-01' })).rejects.toMatchObject(
        overlap,
      );
      await expect(s.season({ from: '2026-12-25', to: '2026-12-26' })).rejects.toMatchObject(
        overlap,
      );
      await expect(s.season({ from: '2026-12-01', to: '2027-03-01' })).rejects.toMatchObject(
        overlap,
      );
      await s.season({ name: 'Été', from: '2027-01-21', to: '2027-08-31' });
      const [ramadan, summer] = await s.planned();
      const update = (id: string, version: number, over: Partial<SeasonInput>) =>
        s.write((w) =>
          updateSeason(w, id, version, SeasonInputSchema.parse({ ...SEASON, ...over })),
        );
      await expect(update(ramadan!.id, 1, { to: '2027-01-21' })).rejects.toMatchObject(overlap);
      // Its own days do not count as an overlap.
      await update(ramadan!.id, 1, { to: '2027-01-19' });
      expect(await s.planned()).toMatchObject([
        { name: SEASON.name, to: '2027-01-19', version: 2 },
        { id: summer!.id, version: 1 },
      ]);
    });

    it('give the same answer on every computer if two overlap after working offline', () => {
      const seasons = [
        { ...SEASON, id: 'a', version: 1 },
        { ...SEASON, id: 'b', version: 1, from: '2026-12-28', hours: HOURS },
      ];
      const day = (date: string) => dayOpening({ hours: null, seasons, closures: [] }, date);
      expect(day('2026-12-23').periods).toEqual(SHORT);
      expect(day('2026-12-28').periods).toEqual(DAY);
    });

    it('tell how many appointments to come they leave outside', async () => {
      const s = await setup();
      await s.book('2026-12-22', '16:00');
      await s.book('2026-12-23', '10:00');
      await s.book('2026-12-23', '13:45');
      await s.book('2026-12-27', '10:00');
      const cancelled = await s.book('2026-12-24', '16:00');
      if (cancelled.status !== 'saved') throw new Error('not saved');
      await s.write((w) =>
        setAppointmentStatus(
          w,
          cancelled.appointment.id,
          1,
          { status: 'cancelled', reason: 'clinic' },
          { confirmed: false },
        ),
      );
      await s.season({ name: 'Passée', from: '2026-12-01', to: '2026-12-20' });
      await s.season();
      expect((await s.planned()).map((p) => [p.name, p.outside])).toEqual([[SEASON.name, 2]]);
    });

    it('record only what changed, and nothing of it in the audit log', async () => {
      const s = await setup();
      await s.season();
      const { id } = (await s.planned())[0]!;
      const update = (version: number, over: Partial<SeasonInput>) =>
        s.write((w) =>
          updateSeason(w, id, version, SeasonInputSchema.parse({ ...SEASON, ...over })),
        );
      await update(1, {});
      await update(1, { from: '2026-12-24', hours: { ...SEASON.hours, sat: [] } });
      await expect(update(1, { name: 'Autre' })).rejects.toMatchObject({ code: 'stale_version' });
      await expect(s.write((w) => removeSeason(w, id, 1))).rejects.toMatchObject({
        code: 'stale_version',
      });
      await s.write((w) => removeSeason(w, id, 2));
      expect(await s.planned()).toEqual([]);
      expect((await getOpening(s.db, { from: MONDAY, to: '2027-01-31' })).seasons).toEqual([]);
      await expect(s.write((w) => removeSeason(w, id, 3))).rejects.toMatchObject({
        code: 'season_not_found',
      });
      const events = await s.db
        .selectFrom('sync_outbox')
        .select(['operation', 'payload'])
        .where('entity_type', '=', 'clinic_season')
        .orderBy('seq')
        .execute();
      expect(events.map((e) => e.operation)).toEqual(['create', 'update', 'delete']);
      expect(JSON.parse(events[1]!.payload)).toEqual({
        changes: { starts_on: '2026-12-24', sat: '[]' },
      });
      const audit = await s.db
        .selectFrom('audit_log')
        .selectAll()
        .where('entity_type', '=', 'clinic_season')
        .execute();
      expect(audit).toHaveLength(3);
      expect(JSON.stringify(audit)).not.toMatch(/Ramadan|2026-12-24/);
      expect((await verifyAuditChain(s.db)).valid).toBe(true);
    });

    it('are validated: a name, days in order, at most a year, possible hours', () => {
      const valid = (over: object) => SeasonInputSchema.safeParse({ ...SEASON, ...over }).success;
      expect(valid({})).toBe(true);
      expect(valid({ to: SEASON.from })).toBe(true);
      expect(valid({ name: '   ' })).toBe(false);
      expect(valid({ name: 'x'.repeat(61) })).toBe(false);
      expect(valid({ to: '2026-12-22' })).toBe(false);
      expect(valid({ to: '2027-12-24' })).toBe(false);
      expect(valid({ from: '2027-02-30' })).toBe(false);
      expect(valid({ hours: { ...HOURS, mon: [{ from: '13:00', to: '08:00' }] } })).toBe(false);
      expect(valid({ extra: 1 })).toBe(false);
    });
  });

  it('refuses invalid rows in the database itself', async () => {
    const s = await setup();
    await s.save(null);
    await s.close({ from: MONDAY, to: MONDAY, reason: 'leave' });
    const refuse = (query: ReturnType<typeof sql>) =>
      expect(query.execute(s.db)).rejects.toThrow(/CHECK/);
    await refuse(sql`update clinic_hours set mon = 'not json'`);
    await refuse(sql`update clinic_closure set ends_on = '2026-12-20'`);
    await refuse(sql`update clinic_closure set reason = 'party'`);
    await refuse(sql`update clinic_closure set starts_on = 'lundi'`);
    await s.season();
    await refuse(sql`update clinic_season set mon = 'not json'`);
    await refuse(sql`update clinic_season set ends_on = '2026-12-20'`);
    await refuse(sql`update clinic_season set name = ''`);
  });
});

describe('migration 0011', () => {
  const tempDir = useTempDir();

  it('keeps the hours and closed days of an existing database', async () => {
    const file = join(tempDir(), 'clinic.db');
    const raw = new Sqlite(file);
    keyConnection(raw, TEST_KEY);
    const old = new Kysely({ dialect: new SqliteDialect({ database: raw }) });
    const { error } = await new Migrator({
      db: old,
      provider: bundledMigrationProvider,
    }).migrateTo('0010_appointment_types');
    expect(error).toBeUndefined();
    const meta = `'2026-12-20', '2026-12-20', 'device', 'hlc'`;
    const day = JSON.stringify(DAY);
    raw.exec(`
      insert into clinic (clinic_id, created_at) values ('c', '2026-12-20');
      insert into clinic_hours (id, mon, tue, wed, thu, fri, sat, sun, created_at, updated_at,
        origin_device_id, last_hlc)
        values ('c', '${day}', '${day}', '${day}', '${day}', '${day}',
        '[{"from":"08:30","to":"13:00"}]', '[]', ${meta});
      insert into clinic_closure (id, starts_on, ends_on, reason, created_at, updated_at,
        origin_device_id, last_hlc) values ('x', '${MONDAY}', '${MONDAY}', 'leave', ${meta});
    `);
    await old.destroy();

    const { db, close } = await openDatabase({ file, keyHex: TEST_KEY });
    try {
      expect(await getOpening(db, { from: MONDAY, to: SUNDAY })).toMatchObject({
        hours: HOURS,
        hoursVersion: 1,
        seasons: [],
        closures: [{ id: 'x', from: MONDAY }],
      });
    } finally {
      await close();
    }
  });
});
