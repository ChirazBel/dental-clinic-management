/** Waiting list (T3.17). Synthetic data only. */
import { describe, expect, it } from 'vitest';
import { AppointmentUpdateSchema } from '../../shared/appointments';
import { suits, WaitingInputSchema, WaitingUpdateSchema } from '../../shared/waiting';
import { patientData } from '../test-fixtures/synthetic-patients';
import { useTestDatabase } from '../test-utils';
import { createUser, setStatus } from './accounts';
import { listAppointments, setAppointmentStatus } from './appointments';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { addClosures } from './opening';
import { createPatient } from './patients';
import type { WriteContext } from './synced-write';
import {
  addWaiting,
  bookWaiting,
  listWaiting,
  matchWaiting,
  removeWaiting,
  updateWaiting,
} from './waiting';

/** A Monday. */
const MONDAY = '2026-12-21';
const TUESDAY = '2026-12-22';

const ANY = {
  practitionerId: null,
  durationMinutes: 30,
  priority: 'normal',
  days: [],
  timeFrom: null,
  timeTo: null,
  notes: null,
} as const;

describe('waiting list', () => {
  const openDb = useTestDatabase();

  async function setup() {
    const { db, raw } = await openDb();
    const device = await DeviceContext.load(db);
    // 08:00 in Tunis.
    let now = Date.parse(`${MONDAY}T07:00:00Z`);
    const clock = () => new Date(now);
    const write = <T>(fn: (w: WriteContext) => Promise<T>) =>
      db
        .transaction()
        .execute((trx) => fn({ trx, device, userId: null, now: new Date((now += 1000)) }));
    const dentist = (username: string) =>
      write((w) =>
        createUser(w, {
          username,
          displayName: `Dr ${username}`,
          password: 'olivier-sable-nuage',
          roles: ['dentist'],
          mustChangePassword: false,
        }),
      );
    const [alpha, beta] = [await dentist('alpha'), await dentist('beta')];
    const patient = async (lastName: string) => {
      const created = await write((w) => createPatient(w, patientData({ lastName }), true));
      if (created.status !== 'created') throw new Error('not created');
      return created.patient.id;
    };
    const add = async (lastName: string, input: Record<string, unknown> = {}) => {
      const patientId = await patient(lastName);
      return write((w) => addWaiting(w, WaitingInputSchema.parse({ ...ANY, ...input, patientId })));
    };
    const at = (date: string, time: string, minutes = 30, practitionerId = alpha) =>
      AppointmentUpdateSchema.parse({
        practitionerId,
        date,
        time,
        durationMinutes: minutes,
        typeId: null,
        notes: null,
      });
    return {
      db,
      raw,
      write,
      clock,
      alpha,
      beta,
      add,
      at,
      book: (id: string, slot = at(TUESDAY, '09:00'), confirmed = false) =>
        write((w) => bookWaiting(w, id, slot, { confirmed })),
      names: async () => (await listWaiting(db, clock())).map((w) => w.patient.lastName),
      match: async (date: string, time: string, practitionerId = alpha) =>
        (await matchWaiting(db, { practitionerId, date, time }, clock())).map(
          (w) => w.patient.lastName,
        ),
    };
  }

  it('lists urgent patients first, then whoever has waited longest', async () => {
    const s = await setup();
    await s.add('Premier');
    await s.add('Deuxieme', { practitionerId: s.beta, days: ['fri', 'mon', 'fri'] });
    await s.add('Urgent', { priority: 'urgent' });
    expect(await s.names()).toEqual(['Urgent', 'Premier', 'Deuxieme']);
    expect((await listWaiting(s.db, s.clock()))[2]).toMatchObject({
      practitioner: { id: s.beta, displayName: 'Dr beta' },
      days: ['mon', 'fri'],
      nextAppointment: null,
      version: 1,
    });
  });

  it('refuses a patient who already waits, an unknown patient and an unavailable dentist', async () => {
    const s = await setup();
    const { patient } = await s.add('Exemple');
    const add = (input: Record<string, unknown>) =>
      s.write((w) => addWaiting(w, WaitingInputSchema.parse({ ...ANY, ...input })));
    await expect(add({ patientId: patient.id })).rejects.toMatchObject({ code: 'already_waiting' });
    await expect(add({ patientId: s.alpha })).rejects.toMatchObject({ code: 'patient_not_found' });
    await expect(s.add('Autre', { practitionerId: patient.id })).rejects.toMatchObject({
      code: 'practitioner_unavailable',
    });
    expect(await s.names()).toEqual(['Exemple']);
  });

  it('checks that the appointment fits between the two times', () => {
    const parse = (input: object) => WaitingUpdateSchema.safeParse({ ...ANY, ...input }).success;
    expect(parse({ timeFrom: '14:00', timeTo: '14:30' })).toBe(true);
    expect(parse({ timeFrom: '14:00', timeTo: '14:25' })).toBe(false);
    expect(parse({ timeFrom: '23:45' })).toBe(false);
    expect(parse({ timeTo: '00:15' })).toBe(false);
    expect(parse({ days: ['lundi'] })).toBe(false);
    expect(parse({ status: 'booked' })).toBe(false);
  });

  it('knows which times suit', () => {
    const entry = {
      practitioner: { id: 'a', displayName: null },
      durationMinutes: 60,
      days: ['mon' as const],
      timeFrom: '14:00',
      timeTo: '16:00',
    };
    const at = (time: string, date = MONDAY, practitionerId = 'a') =>
      suits(entry, { practitionerId, date, time });
    expect(at('14:00')).toBe(true);
    expect(at('15:00')).toBe(true);
    expect(at('13:55')).toBe(false);
    expect(at('15:05')).toBe(false);
    expect(at('14:00', TUESDAY)).toBe(false);
    expect(at('14:00', MONDAY, 'b')).toBe(false);
    const free = { ...entry, practitioner: null, days: [], timeFrom: null, timeTo: null };
    expect(suits(free, { practitionerId: 'b', date: TUESDAY, time: '22:55' })).toBe(true);
    expect(suits(free, { practitionerId: 'b', date: TUESDAY, time: '23:00' })).toBe(false);
  });

  it('proposes a time only to patients whose whole appointment fits', async () => {
    const s = await setup();
    const taken = await s.add('Occupe');
    await s.book(taken.id, s.at(TUESDAY, '10:00'));
    await s.add('Long', { durationMinutes: 60 });
    await s.add('Court');
    await s.add('Autre dentiste', { practitionerId: s.beta });
    await s.add('Autre jour', { days: ['mon'] });
    await s.add('Presse', { priority: 'urgent', timeTo: '12:00' });
    // The dentist is free from 09:30 to 10:00 only.
    expect(await s.match(TUESDAY, '09:30')).toEqual(['Presse', 'Court']);
    expect(await s.match(TUESDAY, '10:00')).toEqual([]);
    expect(await s.match(TUESDAY, '09:00')).toEqual(['Presse', 'Long', 'Court']);
    // Already past.
    expect(await s.match(MONDAY, '07:30')).toEqual([]);
    await s.write((w) =>
      addClosures(w, [{ from: TUESDAY, to: TUESDAY, reason: 'leave', label: null }]),
    );
    expect(await s.match(TUESDAY, '09:30')).toEqual([]);
  });

  it('does not propose a patient who has another appointment then, or a dentist who left', async () => {
    const s = await setup();
    const w1 = await s.add('Exemple');
    await s.book(w1.id, s.at(TUESDAY, '09:00', 30, s.beta));
    await s.write((w) =>
      addWaiting(w, WaitingInputSchema.parse({ ...ANY, patientId: w1.patient.id })),
    );
    expect(await s.match(TUESDAY, '09:00')).toEqual([]);
    expect(await s.match(TUESDAY, '09:30')).toEqual(['Exemple']);
    await s.write((w) => setStatus(w, s.alpha, 'disabled', s.beta));
    expect(await s.match(TUESDAY, '09:30')).toEqual([]);
  });

  it('proposes the time of a cancelled appointment', async () => {
    const s = await setup();
    const booked = await s.book((await s.add('Exemple')).id);
    if (booked.status !== 'saved') throw new Error('not saved');
    await s.add('Attente');
    expect(await s.match(TUESDAY, '09:00')).toEqual([]);
    await s.write((w) =>
      setAppointmentStatus(
        w,
        booked.appointment.id,
        1,
        { status: 'cancelled', reason: 'patient' },
        { confirmed: false },
      ),
    );
    expect(await s.match(TUESDAY, '09:00')).toEqual(['Attente']);
  });

  it('shows the soonest appointment the patient already has', async () => {
    const s = await setup();
    const entry = await s.add('Exemple');
    await s.book(entry.id, s.at(TUESDAY, '09:00'));
    const again = await s.write((w) =>
      addWaiting(w, WaitingInputSchema.parse({ ...ANY, patientId: entry.patient.id })),
    );
    expect(again.nextAppointment).toMatchObject({ startsAt: `${TUESDAY}T08:00:00.000Z` });
  });

  it('books once: the patient leaves the list with the appointment, or neither happens', async () => {
    const s = await setup();
    const first = await s.add('Premier');
    const second = await s.add('Deuxieme');
    expect((await s.book(first.id)).status).toBe('saved');
    expect(await s.names()).toEqual(['Deuxieme']);
    await expect(s.book(first.id, s.at(TUESDAY, '11:00'))).rejects.toMatchObject({
      code: 'waiting_entry_closed',
    });
    // Over the first appointment: asked, and still waiting.
    expect(await s.book(second.id)).toMatchObject({ status: 'confirm' });
    expect(await s.names()).toEqual(['Deuxieme']);
    // Refused: nothing is left behind.
    await expect(s.book(second.id, s.at('2026-12-18', '09:00'))).rejects.toMatchObject({
      code: 'appointment_in_past',
    });
    expect(await s.names()).toEqual(['Deuxieme']);
    expect(await s.book(second.id, undefined, true)).toMatchObject({ status: 'saved' });
    const booked = await listAppointments(s.db, { from: TUESDAY, to: TUESDAY });
    expect(booked).toHaveLength(2);
    const rows = await s.db
      .selectFrom('waiting_list_entry')
      .select(['status', 'appointment_id'])
      .orderBy('id')
      .execute();
    expect(rows.map((r) => r.status)).toEqual(['booked', 'booked']);
    expect(rows.map((r) => r.appointment_id).sort()).toEqual(booked.map((a) => a.id).sort());
  });

  it('changes only what differs, with the times together, and refuses an outdated change', async () => {
    const s = await setup();
    const entry = await s.add('Exemple', { timeFrom: '09:00', notes: 'Remarque inventée' });
    const input = WaitingUpdateSchema.parse({
      ...ANY,
      timeFrom: '09:00',
      notes: 'Remarque inventée',
    });
    const update = (version: number, part: object) =>
      s.write((w) =>
        updateWaiting(w, entry.id, version, WaitingUpdateSchema.parse({ ...input, ...part })),
      );
    expect((await update(1, {})).version).toBe(1);
    expect(await update(1, { priority: 'urgent' })).toMatchObject({ version: 2 });
    await expect(update(1, {})).rejects.toMatchObject({ code: 'stale_version' });
    await update(2, { priority: 'urgent', timeTo: '12:00' });
    const events = await s.db
      .selectFrom('sync_outbox')
      .select(['operation', 'payload'])
      .where('entity_type', '=', 'waiting_list_entry')
      .orderBy('seq')
      .execute();
    expect(events.map((e) => e.operation)).toEqual(['create', 'update', 'update']);
    expect(JSON.parse(events[1]!.payload)).toEqual({ changes: { priority: 'urgent' } });
    expect(JSON.parse(events[2]!.payload)).toEqual({
      changes: { time_from: '09:00', time_to: '12:00', duration_minutes: 30 },
    });
  });

  it('keeps a removed request, and writes no value to the audit log', async () => {
    const s = await setup();
    const entry = await s.add('Exemple', { notes: 'Remarque inventée' });
    await expect(s.write((w) => removeWaiting(w, entry.id, 2))).rejects.toMatchObject({
      code: 'stale_version',
    });
    await s.write((w) => removeWaiting(w, entry.id, 1));
    expect(await s.names()).toEqual([]);
    await expect(s.write((w) => removeWaiting(w, entry.id, 2))).rejects.toMatchObject({
      code: 'waiting_entry_closed',
    });
    await expect(s.write((w) => removeWaiting(w, s.alpha, 1))).rejects.toMatchObject({
      code: 'waiting_entry_not_found',
    });
    const row = await s.db.selectFrom('waiting_list_entry').selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({ status: 'removed', notes: 'Remarque inventée', deleted_at: null });
    // The same patient can be put back on the list.
    const patientId = entry.patient.id;
    await s.write((w) => addWaiting(w, WaitingInputSchema.parse({ ...ANY, patientId })));
    expect(await s.names()).toEqual(['Exemple']);
    const audit = await s.db
      .selectFrom('audit_log')
      .select('details')
      .where('entity_type', '=', 'waiting_list_entry')
      .execute();
    expect(audit).toHaveLength(3);
    expect(JSON.stringify(audit)).not.toContain('inventée');
    expect((await verifyAuditChain(s.db)).valid).toBe(true);
  });

  it('the database refuses a booked request without its appointment', async () => {
    const s = await setup();
    await s.add('Exemple');
    expect(() => s.raw.exec("update waiting_list_entry set status = 'booked'")).toThrow(
      /waiting_list_entry_booked/,
    );
  });
});
