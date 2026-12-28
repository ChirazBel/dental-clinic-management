/** Reminder list (T3.9). Synthetic data only. */
import { describe, expect, it } from 'vitest';
import { AppointmentInputSchema, AppointmentUpdateSchema } from '../../shared/appointments';
import { WEEKDAYS, type OpeningHours } from '../../shared/opening';
import { CallOutcomeInput, ReminderDayInput, type CallOutcome } from '../../shared/reminders';
import { patientData } from '../test-fixtures/synthetic-patients';
import { useTestDatabase } from '../test-utils';
import { createUser } from './accounts';
import {
  createAppointment,
  getAppointment,
  setAppointmentStatus,
  updateAppointment,
} from './appointments';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { addClosures, saveOpeningHours } from './opening';
import { createPatient } from './patients';
import { listReminders, recordCall } from './reminders';
import type { WriteContext } from './synced-write';

const FRIDAY = '2026-12-18';
const SATURDAY = '2026-12-19';
const SUNDAY = '2026-12-20';
const MONDAY = '2026-12-21';
const TUESDAY = '2026-12-22';

/** Open from Monday to Saturday. */
const HOURS = Object.fromEntries(
  WEEKDAYS.map((day) => [day, day === 'sun' ? [] : [{ from: '08:30', to: '18:00' }]]),
) as OpeningHours;

describe('reminder list', () => {
  const openDb = useTestDatabase();

  /** `at`: the clock when the test starts, in UTC; Tunis is one hour ahead. */
  async function setup(at = `${FRIDAY}T09:00:00Z`) {
    const { db, raw } = await openDb();
    const device = await DeviceContext.load(db);
    let now = Date.parse(at);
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
    const slot = (date: string, time: string) => ({
      practitionerId,
      date,
      time,
      durationMinutes: 30,
      typeId: null,
      notes: null,
    });
    const book = async (
      lastName: string,
      date: string,
      time: string,
      contact: Parameters<typeof patientData>[0] = {},
    ) => {
      const created = await write((w) =>
        createPatient(w, patientData({ lastName, ...contact }), true),
      );
      if (created.status !== 'created') throw new Error('not created');
      const input = AppointmentInputSchema.parse({
        patientId: created.patient.id,
        ...slot(date, time),
      });
      const saved = await write((w) => createAppointment(w, input, { confirmed: true }));
      if (saved.status !== 'saved') throw new Error('not saved');
      return saved.appointment.id;
    };
    return {
      db,
      raw,
      write,
      book,
      setClock: (iso: string) => (now = Date.parse(iso)),
      list: (date: string | null = null) => listReminders(db, date, new Date(now)),
      names: async (date: string | null = null) =>
        (await listReminders(db, date, new Date(now))).reminders.map(
          (r) => r.appointment.patient.lastName,
        ),
      status: async (id: string, status: 'confirmed' | 'scheduled' | 'cancelled') => {
        const { version } = await getAppointment(db, id);
        const change = status === 'cancelled' ? { status, reason: 'patient' as const } : { status };
        return write((w) => setAppointmentStatus(w, id, version, change, { confirmed: true }));
      },
      move: async (id: string, date: string, time: string) => {
        const { version } = await getAppointment(db, id);
        const input = AppointmentUpdateSchema.parse(slot(date, time));
        return write((w) => updateAppointment(w, id, version, input, { confirmed: true }));
      },
      call: async (id: string, outcome: CallOutcome = 'no_answer', version?: number) => {
        const current = version ?? (await getAppointment(db, id)).version;
        return write((w) => recordCall(w, id, current, outcome));
      },
    };
  }

  it('lists the appointments of the day by time, without those that ended', async () => {
    const s = await setup();
    await s.book('Deuxieme', SATURDAY, '10:00');
    await s.book('Premier', SATURDAY, '09:00');
    await s.status(await s.book('Confirme', SATURDAY, '11:00'), 'confirmed');
    await s.status(await s.book('Annule', SATURDAY, '12:00'), 'cancelled');
    await s.book('Ailleurs', MONDAY, '09:00');
    expect(await s.names()).toEqual(['Premier', 'Deuxieme', 'Confirme']);
    expect(await s.names(MONDAY)).toEqual(['Ailleurs']);
    expect(await s.list(TUESDAY)).toEqual({ date: TUESDAY, reminders: [] });
  });

  it('gives every number that can be called, the person responsible included', async () => {
    const s = await setup();
    await s.book('Enfant', SATURDAY, '09:00', {
      phonePrimary: '98 000 111',
      phoneSecondary: '98 000 222',
      guardianName: 'Parent Exemple',
      guardianPhone: '98 000 333',
    });
    await s.book('Sans', SATURDAY, '10:00', { phonePrimary: null });
    const [child, none] = (await s.list()).reminders;
    expect(child).toMatchObject({
      appointment: { patient: { phonePrimary: '98 000 111' } },
      phoneSecondary: '98 000 222',
      guardian: { name: 'Parent Exemple', phone: '98 000 333' },
      calls: [],
    });
    expect(none).toMatchObject({
      appointment: { patient: { phonePrimary: null } },
      phoneSecondary: null,
      guardian: null,
    });
  });

  it('leaves out appointments of today that have begun', async () => {
    const s = await setup();
    await s.book('Passe', FRIDAY, '09:30');
    await s.book('Bientot', FRIDAY, '15:00');
    expect(await s.names(FRIDAY)).toEqual(['Bientot']);
  });

  describe('without a chosen day', () => {
    it('is tomorrow while the hours are not entered, even a Sunday', async () => {
      const s = await setup(`${SATURDAY}T09:00:00Z`);
      expect((await s.list()).date).toBe(SUNDAY);
    });

    it('is tomorrow in Tunis, not in UTC', async () => {
      const s = await setup(`${FRIDAY}T23:30:00Z`);
      expect((await s.list()).date).toBe(SUNDAY);
    });

    it('skips closed days', async () => {
      const s = await setup(`${SATURDAY}T09:00:00Z`);
      await s.write((w) => saveOpeningHours(w, null, HOURS));
      expect((await s.list()).date).toBe(MONDAY);
      await s.write((w) =>
        addClosures(w, [{ from: MONDAY, to: MONDAY, reason: 'leave', label: null }]),
      );
      expect((await s.list()).date).toBe(TUESDAY);
    });

    it('does not skip a closed day with an appointment, unless it is cancelled', async () => {
      const s = await setup(`${SATURDAY}T09:00:00Z`);
      await s.write((w) => saveOpeningHours(w, null, HOURS));
      const id = await s.book('Urgence', SUNDAY, '10:00');
      expect((await s.list()).date).toBe(SUNDAY);
      await s.status(id, 'cancelled');
      expect((await s.list()).date).toBe(MONDAY);
    });

    it('is tomorrow when the clinic is closed for longer than is looked at', async () => {
      const s = await setup();
      await s.write((w) =>
        addClosures(w, [{ from: SATURDAY, to: '2027-02-28', reason: 'leave', label: null }]),
      );
      expect((await s.list()).date).toBe(SATURDAY);
    });
  });

  it('records calls that reached nobody, the latest first, and changes no appointment', async () => {
    const s = await setup();
    const id = await s.book('Appel', SATURDAY, '09:00');
    const before = await getAppointment(s.db, id);
    await s.call(id, 'no_answer');
    await s.call(id, 'message_left');
    const [reminder] = (await s.list()).reminders;
    expect(reminder?.calls.map((c) => c.outcome)).toEqual(['message_left', 'no_answer']);
    expect(await getAppointment(s.db, id)).toEqual(before);
  });

  it('starts again once the appointment has moved', async () => {
    const s = await setup();
    const id = await s.book('Deplace', SATURDAY, '09:00');
    await s.call(id);
    await s.move(id, SATURDAY, '15:00');
    expect((await s.list()).reminders[0]).toMatchObject({ calls: [] });
  });

  it('refuses a call about an appointment that changed, ended or is unknown', async () => {
    const s = await setup();
    const id = await s.book('Refus', SATURDAY, '09:00');
    const { version } = await getAppointment(s.db, id);
    await s.move(id, SATURDAY, '10:00');
    await expect(s.call(id, 'no_answer', version)).rejects.toMatchObject({
      code: 'appointment_changed',
    });
    await s.status(id, 'confirmed');
    await expect(s.call(id)).rejects.toMatchObject({ code: 'appointment_changed' });
    await s.status(id, 'scheduled');
    s.setClock(`${SATURDAY}T12:00:00Z`);
    await expect(s.call(id)).rejects.toMatchObject({ code: 'appointment_in_past' });
    await expect(
      s.call('01900000-0000-7000-8000-0000000000ff', 'no_answer', 1),
    ).rejects.toMatchObject({ code: 'appointment_not_found' });
    expect(await s.db.selectFrom('reminder_call').selectAll().execute()).toEqual([]);
  });

  it('is synchronised, and leaves only field names in the audit log', async () => {
    const s = await setup();
    const id = await s.book('Journal', SATURDAY, '09:00', { guardianPhone: '98 000 333' });
    await s.call(id);
    const event = await s.db
      .selectFrom('sync_outbox')
      .select(['entity_type', 'operation'])
      .where('entity_type', '=', 'reminder_call')
      .execute();
    expect(event).toEqual([{ entity_type: 'reminder_call', operation: 'create' }]);
    const audit = JSON.stringify(
      await s.db
        .selectFrom('audit_log')
        .selectAll()
        .where('entity_type', '=', 'reminder_call')
        .execute(),
    );
    expect(audit).toContain('outcome');
    expect(audit).not.toMatch(/no_answer|98 000|Journal/);
    expect((await verifyAuditChain(s.db)).valid).toBe(true);
  });

  it('is append-only, with known outcomes only, in the database itself', async () => {
    const s = await setup();
    await s.call(await s.book('Fixe', SATURDAY, '09:00'));
    expect(() => s.raw.exec(`update reminder_call set outcome = 'message_left'`)).toThrow(
      'append_only',
    );
    expect(() => s.raw.exec('delete from reminder_call')).toThrow('append_only');
    expect(() =>
      s.raw.exec(`insert into reminder_call (id, appointment_id, starts_at, outcome, created_at,
        updated_at, origin_device_id, last_hlc)
        select 'x', appointment_id, starts_at, 'other', created_at, updated_at, origin_device_id,
        last_hlc from reminder_call`),
    ).toThrow(/CHECK/);
  });

  it('validates what the window sends', () => {
    expect(ReminderDayInput.safeParse(null).success).toBe(true);
    expect(ReminderDayInput.safeParse(MONDAY).success).toBe(true);
    for (const bad of ['2026-02-30', '21/12/2026', '', undefined, 5]) {
      expect(ReminderDayInput.safeParse(bad).success, String(bad)).toBe(false);
    }
    expect(CallOutcomeInput.safeParse('confirmed').success).toBe(false);
  });
});
