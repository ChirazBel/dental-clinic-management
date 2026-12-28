/** Appointments (T3.5). Synthetic data only. */
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import {
  AppointmentInputSchema,
  AppointmentListQuerySchema,
  AppointmentStatusChangeSchema,
  AppointmentUpdateSchema,
  type AppointmentInput,
  type AppointmentSaveResult,
  type AppointmentStatus,
  type AppointmentStatusChange,
  type AppointmentView,
} from '../../shared/appointments';
import {
  bulkInsertPatients,
  patientData,
  syntheticPatients,
} from '../test-fixtures/synthetic-patients';
import { useTestDatabase } from '../test-utils';
import { createUser, setRoles, setStatus } from './accounts';
import {
  createAppointment,
  getAppointment,
  listAppointments,
  listPatientVisits,
  listPractitioners,
  setAppointmentStatus,
  updateAppointment,
} from './appointments';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { createPatient } from './patients';
import type { WriteContext } from './synced-write';

const TODAY = '2026-12-21';
const PASSWORD = 'olivier-sable-nuage';

const saved = (r: AppointmentSaveResult): AppointmentView => {
  if (r.status !== 'saved') throw new Error('overlap');
  return r.appointment;
};

describe('appointments', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db, raw } = await openDb();
    const device = await DeviceContext.load(db);
    // 10:00 in Tunis.
    let now = Date.parse(`${TODAY}T09:00:00Z`);
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db
        .transaction()
        .execute((trx) => fn({ trx, device, userId: null, now: new Date((now += 1000)) }));
    const user = (username: string, role: 'dentist' | 'assistant') =>
      write((w) =>
        createUser(w, {
          username,
          displayName: `Dr ${username}`,
          password: PASSWORD,
          roles: [role],
          mustChangePassword: false,
        }),
      );
    const patient = async (firstName: string) => {
      const r = await write((w) => createPatient(w, patientData({ firstName }), true));
      if (r.status !== 'created') throw new Error('not created');
      return r.patient.id;
    };
    const dentist = await user('alpha', 'dentist');
    const other = await user('beta', 'dentist');
    const assistant = await user('gamma', 'assistant');
    const patientId = await patient('Un');
    const input = (over: Partial<AppointmentInput> = {}) =>
      AppointmentInputSchema.parse({
        patientId,
        practitionerId: dentist,
        date: TODAY,
        time: '14:00',
        durationMinutes: 30,
        typeId: null,
        ...over,
      });
    return {
      db,
      raw,
      write,
      dentist,
      other,
      assistant,
      patientId,
      secondPatient: await patient('Deux'),
      at: (iso: string) => (now = Date.parse(iso)),
      book: (over: Partial<AppointmentInput> = {}, confirmed = false) =>
        write((w) => createAppointment(w, input(over), { confirmed })),
      move: (a: AppointmentView, over: object, confirmed = false, version = a.version) =>
        write((w) =>
          updateAppointment(
            w,
            a.id,
            version,
            AppointmentUpdateSchema.parse({
              practitionerId: a.practitioner.id,
              date: TODAY,
              time: '14:00',
              durationMinutes: 30,
              typeId: a.type?.id ?? null,
              notes: a.notes,
              ...over,
            }),
            { confirmed },
          ),
        ),
      status: (a: AppointmentView, change: AppointmentStatusChange, confirmed = false) =>
        write((w) => setAppointmentStatus(w, a.id, a.version, change, { confirmed })),
    };
  }

  it('stores the clinic time as an instant and lists by clinic day', async () => {
    const s = await setup();
    const early = saved(await s.book({ date: '2026-12-22', time: '00:15' }));
    expect(early).toMatchObject({
      startsAt: '2026-12-21T23:15:00.000Z',
      endsAt: '2026-12-21T23:45:00.000Z',
      status: 'scheduled',
      practitioner: { id: s.dentist, displayName: 'Dr alpha' },
      patient: { firstName: 'Un', fileNumber: 'A-00001' },
      version: 1,
    });
    const late = saved(await s.book({ time: '23:00', durationMinutes: 55 }));
    const list = async (from: string, to: string) =>
      (await listAppointments(s.db, { from, to })).map((a) => a.id);
    expect(await list(TODAY, TODAY)).toEqual([late.id]);
    expect(await list('2026-12-22', '2026-12-22')).toEqual([early.id]);
    expect(await list(TODAY, '2026-12-22')).toEqual([late.id, early.id]);
  });

  it('lists the visits of one patient: what is expected first, then the history', async () => {
    const s = await setup();
    const visits = async (iso: string, patient = s.patientId) => {
      const { upcoming, history } = await listPatientVisits(s.db, patient, new Date(iso));
      return { upcoming: upcoming.map((a) => a.id), history: history.map((a) => a.id) };
    };
    const now = `${TODAY}T13:00:00Z`;
    expect(await visits(now)).toEqual({ upcoming: [], history: [] });
    // 15 minutes after midnight in Tunis, still the day before in UTC.
    const night = saved(await s.book({ date: '2026-12-22', time: '00:15' }));
    const forgotten = saved(await s.book({ time: '10:30' }));
    const done = saved(await s.book({ time: '11:00' }));
    const later = saved(await s.book({ date: '2027-02-01' }));
    const cancelled = saved(await s.book({ date: '2027-01-15' }));
    await s.status(cancelled, { status: 'cancelled', reason: 'patient' });
    await s.status(saved(await s.status(done, { status: 'arrived' })), { status: 'completed' });
    const someoneElse = saved(await s.book({ patientId: s.secondPatient, time: '16:00' }));

    // An hour late is still expected today; a cancelled one is not expected any more.
    expect(await visits(now)).toEqual({
      upcoming: [forgotten.id, night.id, later.id],
      history: [cancelled.id, done.id],
    });
    // The day changes at midnight in Tunis. What nobody followed up stays visible, as it was left.
    expect(await visits(`${TODAY}T23:05:00Z`)).toEqual({
      upcoming: [night.id, later.id],
      history: [cancelled.id, done.id, forgotten.id],
    });
    expect(await visits(now, s.secondPatient)).toEqual({ upcoming: [someoneElse.id], history: [] });
    await expect(visits(now, s.dentist)).rejects.toMatchObject({ code: 'patient_not_found' });
  });

  it('records one event and one audit entry per write, without any value in the audit', async () => {
    const s = await setup();
    const before = await s.db.selectFrom('sync_outbox').selectAll().execute();
    const a = saved(await s.book({ notes: 'Remarque inventée' }));
    const b = saved(await s.move(a, { time: '15:00' }));
    await s.status(b, { status: 'cancelled', reason: 'patient' });
    const events = await s.db.selectFrom('sync_outbox').selectAll().orderBy('seq').execute();
    const mine = events.slice(before.length);
    expect(mine.map((e) => `${e.entity_type}.${e.operation}`)).toEqual([
      'appointment.create',
      'appointment.update',
      'appointment.update',
    ]);
    // Only the changed fields travel, so that edits to different fields can be merged.
    expect(JSON.parse(mine[1]!.payload)).toEqual({
      changes: { starts_at: '2026-12-21T14:00:00.000Z', ends_at: '2026-12-21T14:30:00.000Z' },
    });
    expect(JSON.parse(mine[2]!.payload)).toEqual({
      changes: { status: 'cancelled', cancel_reason: 'patient' },
    });
    const audit = await s.db
      .selectFrom('audit_log')
      .selectAll()
      .where('entity_type', '=', 'appointment')
      .execute();
    expect(audit).toHaveLength(3);
    expect(JSON.stringify(audit)).not.toMatch(/inventée|2026-12-21T14|"patient"/);
    expect((await verifyAuditChain(s.db)).valid).toBe(true);
  });

  describe('overlaps', () => {
    it('asks before double-booking the dentist or the patient, writing nothing', async () => {
      const s = await setup();
      const first = saved(await s.book());
      for (const over of [
        { patientId: s.secondPatient, time: '14:15' },
        { patientId: s.secondPatient, time: '13:30', durationMinutes: 120 },
        // The same patient with another dentist.
        { practitionerId: s.other, time: '14:25' },
      ]) {
        const r = await s.book(over);
        expect(r).toMatchObject({ status: 'confirm', overlaps: [{ id: first.id }] });
      }
      expect(await s.db.selectFrom('appointment').selectAll().execute()).toHaveLength(1);
      expect((await s.book({ patientId: s.secondPatient, time: '14:15' }, true)).status).toBe(
        'saved',
      );
    });

    it('does not count adjacent, other or released appointments', async () => {
      const s = await setup();
      const first = saved(await s.book());
      const elsewhere = { patientId: s.secondPatient };
      expect((await s.book({ ...elsewhere, time: '14:30' })).status).toBe('saved');
      expect((await s.book({ ...elsewhere, time: '13:30' })).status).toBe('saved');
      await s.status(first, { status: 'cancelled', reason: 'clinic' });
      expect((await s.book({ ...elsewhere })).status).toBe('saved');
    });

    it('finds the longest appointment that is still running', async () => {
      const s = await setup();
      const long = saved(await s.book({ time: '08:00', date: '2026-12-22', durationMinutes: 480 }));
      const r = await s.book({ patientId: s.secondPatient, time: '15:55', date: '2026-12-22' });
      expect(r).toMatchObject({ status: 'confirm', overlaps: [{ id: long.id }] });
    });

    it('checks again when a cancelled appointment is restored', async () => {
      const s = await setup();
      const first = saved(await s.book());
      const cancelled = saved(await s.status(first, { status: 'cancelled', reason: 'patient' }));
      const taker = saved(await s.book({ patientId: s.secondPatient }));
      expect(await s.status(cancelled, { status: 'scheduled' })).toMatchObject({
        status: 'confirm',
        overlaps: [{ id: taker.id }],
      });
      const restored = saved(await s.status(cancelled, { status: 'scheduled' }, true));
      expect(restored).toMatchObject({ status: 'scheduled', cancelReason: null });
    });
  });

  describe('moving', () => {
    it('moves to another time and dentist, and needs a new confirmation', async () => {
      const s = await setup();
      const a = saved(await s.status(saved(await s.book()), { status: 'confirmed' }));
      // A note or a longer visit does not change what the patient confirmed.
      const longer = saved(await s.move(a, { durationMinutes: 45, notes: 'Apporter la carte' }));
      expect(longer).toMatchObject({ status: 'confirmed', notes: 'Apporter la carte' });
      // Start and end always travel together, so that a merge cannot combine two edits.
      const event = await s.db
        .selectFrom('sync_outbox')
        .select('payload')
        .orderBy('seq', 'desc')
        .executeTakeFirstOrThrow();
      expect(JSON.parse(event.payload)).toEqual({
        changes: {
          starts_at: longer.startsAt,
          ends_at: longer.endsAt,
          notes: 'Apporter la carte',
        },
      });
      const moved = saved(await s.move(longer, { date: '2026-12-23', practitionerId: s.other }));
      expect(moved).toMatchObject({
        startsAt: '2026-12-23T13:00:00.000Z',
        status: 'scheduled',
        practitioner: { id: s.other },
      });
    });

    it('does not overlap itself, and writes nothing when nothing changed', async () => {
      const s = await setup();
      const a = saved(await s.book());
      expect(saved(await s.move(a, {})).version).toBe(1);
      expect(saved(await s.move(a, { time: '14:10' })).version).toBe(2);
    });

    it('refuses a move into occupied time until confirmed', async () => {
      const s = await setup();
      const a = saved(await s.book());
      const b = saved(await s.book({ patientId: s.secondPatient, time: '16:00' }));
      expect(await s.move(b, { time: '14:00' })).toMatchObject({ status: 'confirm' });
      expect((await getAppointment(s.db, b.id)).version).toBe(1);
      expect((await s.move(b, { time: '14:00' }, true)).status).toBe('saved');
      expect((await getAppointment(s.db, a.id)).version).toBe(1);
    });

    it('refuses an outdated version, a finished appointment and an earlier day', async () => {
      const s = await setup();
      const a = saved(await s.book());
      const b = saved(await s.move(a, { time: '14:30' }));
      await expect(s.move(a, { time: '15:00' })).rejects.toMatchObject({
        code: 'appointment_changed',
      });
      await expect(s.status(a, { status: 'confirmed' })).rejects.toMatchObject({
        code: 'appointment_changed',
      });
      await expect(s.move(b, { date: '2026-12-20' })).rejects.toMatchObject({
        code: 'appointment_in_past',
      });
      const arrived = saved(await s.status(b, { status: 'arrived' }));
      await expect(s.move(arrived, { time: '17:00' })).rejects.toMatchObject({
        code: 'appointment_not_editable',
      });
    });

    it('still accepts a note on an appointment whose day has passed', async () => {
      const s = await setup();
      const a = saved(await s.book());
      s.at('2026-12-28T09:00:00Z');
      expect(saved(await s.move(a, { notes: 'À rappeler' })).notes).toBe('À rappeler');
    });
  });

  describe('booking rules', () => {
    it('accepts earlier today but not an earlier day', async () => {
      const s = await setup();
      expect((await s.book({ time: '08:00' })).status).toBe('saved');
      await expect(s.book({ date: '2026-12-20' })).rejects.toMatchObject({
        code: 'appointment_in_past',
      });
    });

    it('offers and accepts active dentists only', async () => {
      const s = await setup();
      const ids = async () => (await listPractitioners(s.db)).map((p) => p.id);
      expect(await ids()).toEqual([s.dentist, s.other]);
      const kept = saved(await s.book({ practitionerId: s.other }));
      await s.write((w) => setStatus(w, s.other, 'disabled', s.dentist));
      await s.write((w) => setRoles(w, s.dentist, ['assistant'], s.other));
      expect(await ids()).toEqual([]);
      for (const practitionerId of [s.dentist, s.other, s.assistant, s.patientId]) {
        await expect(s.book({ practitionerId, date: '2026-12-22' })).rejects.toMatchObject({
          code: 'practitioner_unavailable',
        });
      }
      // The appointments of a dentist who left stay readable and can be cancelled.
      expect((await getAppointment(s.db, kept.id)).practitioner.displayName).toBe('Dr beta');
      await s.status(kept, { status: 'cancelled', reason: 'clinic' });
    });

    it('refuses unknown patients and appointments', async () => {
      const s = await setup();
      await expect(s.book({ patientId: s.dentist })).rejects.toMatchObject({
        code: 'patient_not_found',
      });
      await expect(getAppointment(s.db, s.dentist)).rejects.toMatchObject({
        code: 'appointment_not_found',
      });
    });
  });

  describe('status', () => {
    it('follows a visit and lets a mistake be corrected', async () => {
      const s = await setup();
      let a = saved(await s.book());
      for (const status of [
        'confirmed',
        'arrived',
        'in_chair',
        'completed',
        'in_chair',
        'completed',
      ] as const) {
        a = saved(await s.status(a, { status }));
        expect(a.status).toBe(status);
      }
      for (const change of [
        { status: 'completed' },
        { status: 'scheduled' },
        { status: 'cancelled', reason: 'patient' },
      ] as AppointmentStatusChange[]) {
        await expect(s.status(a, change)).rejects.toMatchObject({ code: 'status_not_allowed' });
      }
    });

    it('records a missed appointment only once it has begun, an arrival only on the day', async () => {
      const s = await setup();
      const today = saved(await s.book());
      const tomorrow = saved(await s.book({ date: '2026-12-22' }));
      const refused = async (a: AppointmentView, status: AppointmentStatus) =>
        expect(s.status(a, AppointmentStatusChangeSchema.parse({ status }))).rejects.toMatchObject({
          code: 'status_too_early',
        });
      await refused(today, 'no_show');
      await refused(tomorrow, 'arrived');
      s.at('2026-12-21T13:05:00Z');
      const missed = saved(await s.status(today, { status: 'no_show' }));
      // The patient came late after all.
      expect(saved(await s.status(missed, { status: 'arrived' })).status).toBe('arrived');
    });
  });

  it('the database itself refuses impossible rows', async () => {
    const s = await setup();
    const a = saved(await s.book());
    for (const change of [
      sql`status = 'cancelled'`,
      sql`cancel_reason = 'patient'`,
      sql`ends_at = starts_at`,
      sql`starts_at = '2026-12-21 14:00'`,
      sql`status = 'lost'`,
      sql`patient_id = 'nobody'`,
    ]) {
      await expect(
        sql`update appointment set ${change} where id = ${a.id}`.execute(s.db),
      ).rejects.toThrow(/constraint/i);
    }
  });

  it('shows a busy week quickly with years of appointments (NFR-6: under 300 ms)', async () => {
    const s = await setup();
    bulkInsertPatients(s.raw, syntheticPatients(2000));
    const ids = s.raw.prepare('select id from patient').pluck().all() as string[];
    const insert = s.raw.prepare(
      `insert into appointment (id, patient_id, practitioner_id, starts_at, ends_at, status,
         created_at, updated_at, origin_device_id, last_hlc)
       values (?, ?, ?, ?, ?, 'completed', 'bulk', 'bulk', 'bulk', 'bulk')`,
    );
    // Four dentists' worth, 40 a day for about seven years: 100 000 appointments.
    s.raw.transaction(() => {
      const first = Date.parse('2020-01-01T07:00:00Z');
      for (let i = 0; i < 100_000; i++) {
        const start = first + Math.floor(i / 40) * 86_400_000 + (i % 40) * 15 * 60_000;
        insert.run(
          `bulk-${i}`,
          ids[i % ids.length],
          i % 2 ? s.dentist : s.other,
          new Date(start).toISOString(),
          new Date(start + 30 * 60_000).toISOString(),
        );
      }
    })();
    const started = performance.now();
    const week = await listAppointments(s.db, { from: '2026-06-01', to: '2026-06-07' });
    const elapsed = performance.now() - started;
    expect(week).toHaveLength(280);
    expect(elapsed).toBeLessThan(300);
  }, 30_000);
});

describe('appointment input', () => {
  const ID = '01900000-0000-7000-8000-000000000001';
  const VALID = {
    patientId: ID,
    practitionerId: ID,
    date: TODAY,
    time: '14:00',
    durationMinutes: 30,
    typeId: null,
  };
  const ok = (over: object) => AppointmentInputSchema.safeParse({ ...VALID, ...over }).success;

  it('accepts real days, times and durations only', () => {
    expect(ok({})).toBe(true);
    expect(ok({ time: '23:30', durationMinutes: 25 })).toBe(true);
    for (const bad of [
      { date: '2026-02-30' },
      { time: '24:00' },
      { time: '9:00' },
      { durationMinutes: 0 },
      { durationMinutes: 7 },
      { durationMinutes: 485 },
      { time: '23:30', durationMinutes: 30 },
      { practitionerId: 'x' },
      { typeId: 'x' },
      // Left out: refused, so that no caller drops the type of an appointment by mistake.
      { typeId: undefined },
      { notes: 'x'.repeat(501) },
      { status: 'completed' },
    ]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('removes bidi overrides from notes', () => {
    expect(AppointmentInputSchema.parse({ ...VALID, notes: ' a\u202eb ' }).notes).toBe('ab');
  });

  it('needs a reason to cancel, and only then', () => {
    const change = (c: object) => AppointmentStatusChangeSchema.safeParse(c).success;
    expect(change({ status: 'cancelled' })).toBe(false);
    expect(change({ status: 'cancelled', reason: 'douleur' })).toBe(false);
    expect(change({ status: 'cancelled', reason: 'patient' })).toBe(true);
    expect(change({ status: 'completed', reason: 'patient' })).toBe(false);
  });

  it('bounds the days one call may read', () => {
    const range = (from: string, to: string) =>
      AppointmentListQuerySchema.safeParse({ from, to }).success;
    expect(range('2026-12-01', '2027-01-11')).toBe(true);
    expect(range('2026-12-01', '2027-01-12')).toBe(false);
    expect(range('2026-12-02', '2026-12-01')).toBe(false);
  });
});
