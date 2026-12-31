/** The invented clinic of `npm run demo` (T3.11). */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addDays } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import { DB_FILE, KEY_FILE } from '../backup/restore-journal';
import { openDatabase, type LocalDatabase } from '../db/connection';
import { DOCUMENTS_DIR } from '../documents/store';
import { loadOrCreateDatabaseKey, readDatabaseKey } from '../security/keystore';
import { authenticate } from '../services/accounts';
import { listAppointments } from '../services/appointments';
import { verifyAuditChain } from '../services/audit';
import { getSetupStatus } from '../services/clinic';
import { DeviceContext } from '../services/device';
import { readDocument } from '../services/documents';
import { getOpening } from '../services/opening';
import { listProcedures } from '../services/procedures';
import { recoveryStatus } from '../services/recovery';
import { listReminders } from '../services/reminders';
import { listWaiting } from '../services/waiting';
import { useTempDir } from '../test-utils';
import { DEMO_ACCOUNTS, DEMO_PASSWORD } from './demo-clinic';
import { DEMO_FILE, prepareDemo, readDemo } from './demo-installation';
import { fakeOs } from './fake-os';

const MONDAY = '2026-12-21';

describe('demonstration clinic', () => {
  const tempDir = useTempDir();
  const folder = () => join(tempDir(), 'demo');

  async function open(dir: string): Promise<LocalDatabase> {
    const file = join(dir, DB_FILE);
    const key = await readDatabaseKey({
      file: join(dir, KEY_FILE),
      os: fakeOs(),
      allowInsecureDevKey: true,
    });
    return openDatabase({ file, keyHex: key.hex });
  }

  it('is a clinic in use, ready to log in to', async () => {
    const dir = folder();
    const now = new Date(`${MONDAY}T10:00:00Z`);
    expect(await prepareDemo(dir, { now })).toMatchObject({ day: MONDAY, created: true });
    const { db, close } = await open(dir);
    try {
      expect((await getSetupStatus(db)).step).toBe('complete');
      const device = await DeviceContext.load(db);
      for (const { username } of DEMO_ACCOUNTS) {
        expect(await authenticate(db, device, username, DEMO_PASSWORD, now)).toMatchObject({
          ok: true,
        });
      }
      expect((await verifyAuditChain(db)).valid).toBe(true);

      const range = { from: addDays(MONDAY, -60), to: addDays(MONDAY, 14) };
      const all = await listAppointments(db, { from: addDays(MONDAY, -14), to: range.to });
      const past = all.filter((a) => Date.parse(a.endsAt) <= now.getTime());
      const coming = all.filter((a) => Date.parse(a.startsAt) > now.getTime());
      // The past has been followed up, the future has not begun.
      expect(new Set(past.map((a) => a.status))).toEqual(
        new Set(['completed', 'cancelled', 'no_show']),
      );
      expect(coming.length).toBeGreaterThan(20);
      expect(coming.every((a) => ['scheduled', 'confirmed'].includes(a.status))).toBe(true);
      expect(all.some((a) => a.startsAt.startsWith(MONDAY))).toBe(true);
      const { hours } = await getOpening(db, range);
      expect(hours?.sun).toEqual([]);

      const { reminders } = await listReminders(db, null, now);
      expect(reminders.length).toBeGreaterThan(2);
      expect(reminders.some((r) => r.calls.length > 0)).toBe(true);
      expect(await listWaiting(db, now)).toHaveLength(3);
      const findings = await db.selectFrom('tooth_condition').select('end_reason').execute();
      expect(findings.length).toBeGreaterThan(20);
      expect(await listProcedures(db)).toHaveLength(8);
      const plans = await db.selectFrom('treatment_plan').select('status').execute();
      expect(new Set(plans.map((p) => p.status))).toEqual(
        new Set(['draft', 'accepted', 'declined']),
      );
      const treatments = await db.selectFrom('procedure_record').select('plan_item_id').execute();
      expect(treatments.length).toBeGreaterThan(1);
      const exams = await db.selectFrom('clinical_exam').select('amendment_kind').execute();
      expect(exams.length).toBeGreaterThan(3);
      expect(exams.some((e) => e.amendment_kind === 'correction')).toBe(true);
      const notes = await db.selectFrom('clinical_note').select('amendment_kind').execute();
      expect(notes.length).toBeGreaterThan(3);
      expect(notes.some((n) => n.amendment_kind === 'correction')).toBe(true);
      expect(findings.some((f) => f.end_reason === 'replaced')).toBe(true);
      const { id } = await db.selectFrom('document').select('id').executeTakeFirstOrThrow();
      expect((await readDocument(db, join(dir, DOCUMENTS_DIR), id)).bytes.length).toBeGreaterThan(
        0,
      );
      expect(await recoveryStatus(db)).toMatchObject({ configured: true });
    } finally {
      await close();
    }
  });

  it('gives only numbers that cannot be dialled, and children a person responsible', async () => {
    const dir = folder();
    // Early on a Sunday: the clinic is closed and the day has not begun.
    await prepareDemo(dir, { now: new Date('2026-12-20T02:00:00Z') });
    const { db, close } = await open(dir);
    try {
      const patients = await db.selectFrom('patient').selectAll().execute();
      expect(patients).toHaveLength(60);
      const phones = patients.flatMap((p) => [
        p.phone_primary,
        p.phone_secondary,
        p.guardian_phone,
      ]);
      expect(phones.filter((phone) => phone && !/^00 000 \d{3}$/.test(phone))).toEqual([]);
      expect(patients.filter((p) => p.national_id || p.email || p.address)).toEqual([]);
      const children = patients.filter((p) => p.birth_date! > '2008-12-20');
      expect(children.length).toBeGreaterThan(0);
      expect(children.every((p) => p.guardian_name && p.guardian_phone)).toBe(true);
    } finally {
      await close();
    }
  });

  it('is kept until it is asked for again, and never replaces another folder', async () => {
    const dir = folder();
    const now = new Date(`${MONDAY}T10:00:00Z`);
    const first = await prepareDemo(dir, { now });
    expect(await prepareDemo(dir, { now })).toEqual({ ...first, created: false });
    const again = await prepareDemo(dir, { now, fresh: true });
    expect(again.created).toBe(true);
    expect(again.recoveryCode).not.toBe(first.recoveryCode);
    expect(readDemo(dir)?.recoveryCode).toBe(again.recoveryCode);

    const other = folder();
    mkdirSync(other);
    writeFileSync(join(other, DB_FILE), 'something else');
    await expect(prepareDemo(other, { fresh: true })).rejects.toThrow('left alone');
    expect(readdirSync(other)).toEqual([DB_FILE]);
    expect(existsSync(join(other, DEMO_FILE))).toBe(false);
  });

  it('cannot be opened by an installed application', async () => {
    const dir = folder();
    await prepareDemo(dir, { now: new Date(`${MONDAY}T10:00:00Z`) });
    await expect(
      loadOrCreateDatabaseKey({
        file: join(dir, KEY_FILE),
        os: fakeOs(),
        allowInsecureDevKey: false,
      }),
    ).rejects.toMatchObject({ code: 'protection_mismatch' });
  });
});
