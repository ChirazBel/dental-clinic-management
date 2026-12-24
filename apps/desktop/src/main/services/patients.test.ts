/** Patient register (T3.1-T3.3). Synthetic data only. */
import { uuidv7 } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import { PatientInputSchema, type PatientView } from '../../shared/patients';
import type { LocalDatabase } from '../db/connection';
import {
  bulkInsertPatients,
  patientData,
  syntheticPatients,
} from '../test-fixtures/synthetic-patients';
import { useTestDatabase } from '../test-utils';
import { verifyAuditChain } from './audit';
import { DeviceContext } from './device';
import { searchPatients } from './patient-search';
import { createPatient, getPatient, updatePatient } from './patients';

const USER = '01900000-0000-7000-8000-0000000000aa';

async function register(local: LocalDatabase) {
  const { db } = local;
  let device = await DeviceContext.load(db);
  let now = new Date('2026-12-21T09:00:00Z').getTime();
  const write = <T>(fn: (w: Parameters<typeof createPatient>[0]) => Promise<T>) =>
    db
      .transaction()
      .execute((trx) => fn({ trx, device, userId: USER, now: new Date((now += 1000)) }));
  return {
    db,
    write,
    tryCreate: (input: Record<string, unknown>, confirmed = false) =>
      write((w) => createPatient(w, patientData(input), confirmed)),
    create: async (input: Record<string, unknown>): Promise<PatientView> => {
      const r = await write((w) => createPatient(w, patientData(input), true));
      if (r.status !== 'created') throw new Error('not created');
      return r.patient;
    },
    update: (id: string, version: number, input: Record<string, unknown>) =>
      write((w) => updatePatient(w, id, version, patientData(input))),
    find: async (text: string) =>
      (await searchPatients(db, { text })).patients.map((p) => p.fileNumber),
    /** What a restore does: the same data under a new device identity. */
    newDevice: async () => {
      await db.updateTable('local_device').set({ device_id: uuidv7() }).execute();
      device = await DeviceContext.load(db);
    },
  };
}

describe('patient register', () => {
  const openDb = useTestDatabase();

  it('writes the row, one sync event and one audit entry without values, atomically', async () => {
    const local = await openDb();
    const r = await register(local);
    const p = await r.create({
      lastName: 'Trabelsi',
      firstName: 'Leïla',
      phonePrimary: '98123456',
    });
    expect(p).toMatchObject({ fileNumber: 'A-00001', lastName: 'Trabelsi', version: 1 });

    const [event, ...others] = await r.db.selectFrom('sync_outbox').selectAll().execute();
    expect(others).toEqual([]);
    expect(event).toMatchObject({ entity_type: 'patient', entity_id: p.id, operation: 'create' });
    expect(JSON.parse(event!.payload)).toMatchObject({
      last_name: 'Trabelsi',
      file_number: 'A-00001',
    });
    const audit = await r.db.selectFrom('audit_log').selectAll().execute();
    expect(audit.map((a) => [a.action, a.user_id])).toEqual([['patient.create', USER]]);
    expect(JSON.stringify(audit)).not.toMatch(/Trabelsi|Leïla|98123456|A-00001/);
    expect((await verifyAuditChain(r.db)).valid).toBe(true);
  });

  it('leaves nothing behind when registration fails', async () => {
    const r = await register(await openDb());
    await r.create({ fileNumber: 'P/12' });
    await expect(r.tryCreate({ lastName: 'Autre', fileNumber: 'p/12' })).rejects.toMatchObject({
      code: 'file_number_taken',
    });
    for (const table of ['patient', 'sync_outbox', 'patient_search_index'] as const) {
      expect(await r.db.selectFrom(table).selectAll().execute()).toHaveLength(1);
    }
  });

  describe('file numbers', () => {
    it('counts up, skipping numbers typed from paper files', async () => {
      const r = await register(await openDb());
      expect((await r.create({})).fileNumber).toBe('A-00001');
      expect((await r.create({ fileNumber: ' a-00002 ' })).fileNumber).toBe('A-00002');
      expect((await r.create({ fileNumber: '٢٠٢٤/٠١٧' })).fileNumber).toBe('2024/017');
      expect((await r.create({})).fileNumber).toBe('A-00003');
    });

    it('starts another series on a restored installation, so numbers cannot repeat', async () => {
      const r = await register(await openDb());
      await r.create({});
      await r.newDevice();
      expect((await r.create({})).fileNumber).toBe('B-00001');
      await r.create({ fileNumber: 'C-7' });
      await r.newDevice();
      expect((await r.create({})).fileNumber).toBe('D-00001');
    });
  });

  describe('editing', () => {
    it('records only the changed fields, and nothing when nothing changed', async () => {
      const r = await register(await openDb());
      const p = await r.create({ city: 'Sousse' });
      const same = { fileNumber: p.fileNumber, city: 'Sousse' };
      expect((await r.update(p.id, 1, same)).version).toBe(1);
      const next = await r.update(p.id, 1, { ...same, city: 'Sfax', phonePrimary: '22333444' });
      expect(next).toMatchObject({ version: 2, city: 'Sfax', createdAt: p.createdAt });
      const events = await r.db.selectFrom('sync_outbox').selectAll().orderBy('seq').execute();
      expect(events).toHaveLength(2);
      expect(events[1]).toMatchObject({ operation: 'update', base_version: 1 });
      expect(JSON.parse(events[1]!.payload)).toEqual({
        changes: { city: 'Sfax', phone_primary: '22333444' },
      });
      expect(await r.find('22 333 444')).toEqual([p.fileNumber]);
    });

    it('refuses to overwrite a change made since the form was opened', async () => {
      const r = await register(await openDb());
      const p = await r.create({});
      await r.update(p.id, 1, { fileNumber: p.fileNumber, city: 'Tunis' });
      await expect(
        r.update(p.id, 1, { fileNumber: p.fileNumber, city: 'Bizerte' }),
      ).rejects.toMatchObject({ code: 'stale_version' });
      expect((await getPatient(r.db, p.id)).city).toBe('Tunis');
    });

    it('refuses an unknown patient, a missing number and another patient’s number', async () => {
      const r = await register(await openDb());
      const [a, b] = [await r.create({}), await r.create({})];
      await expect(r.update(uuidv7(), 1, {})).rejects.toMatchObject({ code: 'patient_not_found' });
      await expect(r.update(b.id, 1, {})).rejects.toMatchObject({ code: 'file_number_required' });
      await expect(r.update(b.id, 1, { fileNumber: a.fileNumber })).rejects.toMatchObject({
        code: 'file_number_taken',
      });
    });
  });

  describe('possible duplicates (FR-PAT-8)', () => {
    const KNOWN = {
      lastName: 'Ben Salah',
      firstName: 'Zoé',
      lastNameAr: 'بن صالح',
      firstNameAr: 'زوي',
      birthDate: '1990-05-01',
      phonePrimary: '+216 98 123 456',
      nationalIdType: 'cin',
      nationalId: '01234567',
    };
    it.each([
      ['same document', { nationalIdType: 'cin', nationalId: '01234567' }, ['national_id']],
      [
        'same name in another spelling and order',
        { lastName: 'ZOE', firstName: 'Bensalah', birthDate: '1990-05-01' },
        ['name_birth_date'],
      ],
      [
        'same name in Arabic only, birth date unknown',
        { lastName: '', firstName: '', lastNameAr: 'بن صالح', firstNameAr: 'زوي' },
        ['name'],
      ],
      ['same phone as a second number', { phoneSecondary: '98.123.456' }, ['phone']],
    ])('reports %s and saves nothing', async (_label, input, reasons) => {
      const r = await register(await openDb());
      const known = await r.create(KNOWN);
      const result = await r.tryCreate(input);
      expect(result).toMatchObject({
        status: 'possible_duplicates',
        duplicates: [{ id: known.id, reasons }],
      });
      expect(await r.db.selectFrom('patient').select('id').execute()).toHaveLength(1);
      // The user confirms it is another person.
      expect((await r.tryCreate(input, true)).status).toBe('created');
    });

    it('does not report a namesake with another birth date', async () => {
      const r = await register(await openDb());
      await r.create(KNOWN);
      const namesake = { lastName: 'Ben Salah', firstName: 'Zoé', birthDate: '1985-01-01' };
      expect((await r.tryCreate(namesake)).status).toBe('created');
    });
  });

  describe('search (FR-PAT-6)', () => {
    it('finds either script, any accents, phone formats, file number and CIN', async () => {
      const r = await register(await openDb());
      await r.create({
        lastName: 'Ben Salah',
        firstName: 'Éléonore',
        phonePrimary: '+216 98 123 456',
        nationalIdType: 'cin',
        nationalId: '01234567',
      });
      await r.create({
        lastName: '',
        firstName: '',
        lastNameAr: 'الطرابلسي',
        firstNameAr: 'أحمد',
      });
      const [a, b] = [['A-00001'], ['A-00002']];
      for (const q of ['eleonore', 'BENSALAH', 'ben sal', 'sal éléo', '98 12', '+216 98 1']) {
        expect(await r.find(q), q).toEqual(a);
      }
      for (const q of ['a-00001', '1', '0123', '٩٨١٢٣٤٥٦']) expect(await r.find(q), q).toEqual(a);
      for (const q of ['احمد', 'طرابلسي', 'الطرابلسي', 'أحمد الطرا', 'a 00002']) {
        expect(await r.find(q), q).toEqual(b);
      }
      for (const q of ['zzz', '"', 'ben NOT salah*']) expect(await r.find(q), q).toEqual([]);
      expect(await r.find('')).toEqual(['A-00002', 'A-00001']);
    });

    it('follows edits: the old name no longer matches', async () => {
      const r = await register(await openDb());
      const p = await r.create({ lastName: 'Gharbi' });
      await r.update(p.id, 1, { fileNumber: p.fileNumber, lastName: 'Jaziri' });
      expect(await r.find('gharbi')).toEqual([]);
      expect(await r.find('jaziri')).toEqual([p.fileNumber]);
    });

    it('answers in under 200 ms with 50 000 patients (NFR-6)', { timeout: 120_000 }, async () => {
      const local = await openDb();
      bulkInsertPatients(local.raw, syntheticPatients(50_000));
      const { db } = local;
      const medians: Record<string, number> = {};
      const queries = ['', 'm', '2', 'ben', 'trab moh', 'محمد', '2000', 'S-000123', 'zzzz'];
      for (const text of queries) {
        const times: number[] = [];
        for (let i = 0; i < 5; i++) {
          const start = performance.now();
          await searchPatients(db, { text });
          times.push(performance.now() - start);
        }
        medians[text] = times.sort((x, y) => x - y)[2]!;
      }
      const slow = Object.entries(medians).filter(([, ms]) => ms >= 200);
      expect(slow, JSON.stringify(medians)).toEqual([]);

      const first = await searchPatients(db, { text: 'ben' });
      const second = await searchPatients(db, { text: 'ben', offset: 50 });
      expect(first).toMatchObject({ hasMore: true });
      expect(first.patients).toHaveLength(50);
      const ids = new Set([...first.patients, ...second.patients].map((p) => p.id));
      expect(ids.size).toBe(100);
    });
  });
});

describe('patient input', () => {
  const issues = (input: Record<string, unknown>) => {
    const r = PatientInputSchema.safeParse(input);
    return r.success ? [] : r.error.issues.map((i) => `${String(i.path[0])}:${i.message}`);
  };
  const NAME = { lastName: 'Exemple', firstName: 'Test' };

  it('needs a complete name in one script', () => {
    expect(issues({})).toEqual(['lastName:patient_name_required']);
    expect(issues({ lastName: 'Seul' })).toEqual(['firstName:patient_name_required']);
    expect(issues({ firstNameAr: 'أحمد' })).toEqual(['lastNameAr:patient_name_required']);
    expect(issues({ lastNameAr: 'الغربي', firstNameAr: 'أحمد' })).toEqual([]);
  });

  it('checks dates and identity documents', () => {
    expect(issues({ ...NAME, birthDate: '2990-01-01' })).toEqual(['birthDate:birth_date_future']);
    expect(issues({ ...NAME, birthDate: '1899-12-31' })).toEqual(['birthDate:birth_date_too_old']);
    expect(issues({ ...NAME, birthDate: '2001-02-30' })).toHaveLength(1);
    expect(issues({ ...NAME, nationalId: '01234567' })).toEqual([
      'nationalIdType:national_id_type_required',
    ]);
    expect(issues({ ...NAME, nationalIdType: 'cin' })).toEqual(['nationalId:national_id_required']);
    expect(issues({ ...NAME, nationalIdType: 'cin', nationalId: '123' })).toEqual([
      'nationalId:cin_format',
    ]);
    expect(issues({ ...NAME, nationalIdType: 'passport', nationalId: 'x 123456' })).toEqual([]);
    expect(issues({ ...NAME, phonePrimary: '123' })).toEqual(['phonePrimary:phone_too_short']);
    expect(issues({ ...NAME, unknown: 1 })).toHaveLength(1);
  });

  it('normalises spaces and digits and removes control and bidi override characters', () => {
    const p = patientData({
      lastName: '  Ben \u202e  Salah\u0000 ',
      phonePrimary: '٩٨ ١٢٣ ٤٥٦',
      nationalIdType: 'cin',
      nationalId: '٠١٢٣٤٥٦٧',
      notesAdmin: ' ligne 1\nligne 2 ',
      email: '',
    });
    expect(p).toMatchObject({
      lastName: 'Ben Salah',
      phonePrimary: '98 123 456',
      nationalId: '01234567',
      notesAdmin: 'ligne 1\nligne 2',
      email: null,
      sex: null,
    });
  });
});
