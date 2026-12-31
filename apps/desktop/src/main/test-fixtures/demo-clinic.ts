/**
 * An invented clinic to try the application with (TASKS T3.11): two months of appointments behind
 * it and two weeks ahead. Everything goes through the real services, day by day, so that the
 * history, the audit log and the synchronisation events are those of a clinic that was used.
 *
 * Development only: `npm run demo`. Nothing here is part of the application.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clinicDateKey } from '@dcm/i18n';
import { addDays, ageInYears } from '@dcm/shared';
import { AppointmentTypeInputSchema } from '../../shared/appointment-types';
import { PlanInputSchema } from '../../shared/plans';
import { ExamInputSchema } from '../../shared/exams';
import { TreatmentInputSchema } from '../../shared/treatments';
import { ProcedureInputSchema } from '../../shared/procedures';
import {
  AppointmentInputSchema,
  minutesOfDay,
  type AppointmentStatusChange,
  type AppointmentView,
} from '../../shared/appointments';
import { FindingInputSchema } from '../../shared/chart';
import { DocumentInputSchema } from '../../shared/documents';
import { AllergyInputSchema, MedicalProfileInputSchema } from '../../shared/medical';
import { ClosureInputSchema, OpeningHoursSchema, weekdayOf } from '../../shared/opening';
import { WaitingInputSchema } from '../../shared/waiting';
import { zonedTime } from '../backup/schedule';
import type { LocalDatabase } from '../db/connection';
import { DOCUMENTS_DIR } from '../documents/store';
import { createUser } from '../services/accounts';
import { addAppointmentType, listAppointmentTypes } from '../services/appointment-types';
import {
  createAppointment,
  listAppointments,
  setAppointmentStatus,
} from '../services/appointments';
import { recordFinding } from '../services/chart';
import { ensureClinic, markSetupComplete, saveClinicProfile } from '../services/clinic';
import type { DeviceContext } from '../services/device';
import { addDocument } from '../services/documents';
import { addAllergy, saveMedicalProfile } from '../services/medical';
import { addNote, amendNote } from '../services/notes';
import { addClosures, saveOpeningHours } from '../services/opening';
import { createPatient } from '../services/patients';
import { createPlan, setPlanStatus } from '../services/plans';
import { addProcedure, listProcedures } from '../services/procedures';
import { correctExam, recordExam } from '../services/exams';
import { recordTreatment } from '../services/treatments';
import { acknowledgeRecoveryCode, issueRecoveryCode } from '../services/recovery';
import { listReminders, recordCall } from '../services/reminders';
import type { WriteContext } from '../services/synced-write';
import { addWaiting } from '../services/waiting';
import { syntheticPdf, syntheticPng } from './synthetic-documents';
import { patientData, random, syntheticPatients } from './synthetic-patients';

/** Public on purpose: these accounts only exist in the invented clinic. */
export const DEMO_PASSWORD = 'corail-velo-lampe-29';
export const DEMO_ACCOUNTS = [
  { username: 'dentiste', displayName: 'Dr Démo', roles: ['dentist', 'administrator'] },
  { username: 'assistant', displayName: 'Assistant Démo', roles: ['assistant'] },
  { username: 'accueil', displayName: 'Accueil Démo', roles: ['receptionist'] },
] as const;

const DAYS_BEFORE = 60;
const DAYS_AHEAD = 14;
const PATIENTS = 60;

const MORNING = { from: '08:30', to: '13:00' };
const AFTERNOON = { from: '14:00', to: '18:00' };
const FULL = [MORNING, AFTERNOON];
const HOURS = OpeningHoursSchema.parse({
  mon: FULL,
  tue: FULL,
  wed: FULL,
  thu: FULL,
  fri: FULL,
  sat: [MORNING],
  sun: [],
});

const TYPES = [
  { name: 'Contrôle', durationMinutes: 20, colour: 'green' },
  { name: 'Détartrage', durationMinutes: 30, colour: 'blue' },
  { name: 'Soin', durationMinutes: 45, colour: 'orange' },
  { name: 'Urgence', durationMinutes: 30, colour: 'red' },
].map((type) => AppointmentTypeInputSchema.parse(type));

/** Invented fees, for the demonstration only. */
const PROCEDURES = [
  { nameFr: 'Consultation', nameAr: 'فحص', category: 'consultation', feeMillimes: 40_000 },
  { nameFr: 'Radio rétro-alvéolaire', category: 'imaging', feeMillimes: 15_000 },
  { nameFr: 'Détartrage', nameAr: 'تنظيف الأسنان', category: 'prevention', feeMillimes: 62_500 },
  { nameFr: 'Composite une face', category: 'restorative', code: 'C1', feeMillimes: 70_000 },
  { nameFr: 'Traitement canalaire molaire', category: 'endodontics', feeMillimes: 160_000 },
  { nameFr: 'Extraction simple', nameAr: 'قلع بسيط', category: 'surgery', feeMillimes: 50_000 },
  { nameFr: 'Couronne céramique', category: 'prosthetics', feeMillimes: 450_000 },
  { nameFr: 'Appareil amovible', category: 'prosthetics', feeMillimes: null },
].map((procedure) => ProcedureInputSchema.parse(procedure));

const timeAt = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

function instant(date: string, time: string): Date {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const minutes = minutesOfDay(time);
  return zonedTime({ year, month, day, hour: Math.floor(minutes / 60), minute: minutes % 60 });
}

/** Patients of all ages; a child has a person responsible. No number can be dialled. */
function demoPatients(today: string) {
  return [...syntheticPatients(PATIENTS, 7)].map((patient, i) => {
    const phone = (last: number) => `00 000 ${String(last).padStart(3, '0')}`;
    const child = (ageInYears(patient.birthDate!, today) ?? 0) < 18;
    return patientData({
      ...patient,
      fileNumber: null,
      nationalIdType: null,
      nationalId: null,
      // A few files are incomplete, as in any clinic.
      phonePrimary: i % 15 === 14 || child ? null : phone(i + 1),
      phoneSecondary: i % 6 === 0 ? phone(i + 301) : null,
      ...(child && {
        guardianName: `Parent ${patient.lastName ?? patient.lastNameAr}`,
        guardianPhone: phone(i + 601),
      }),
    });
  });
}

export interface DemoInstallation {
  local: LocalDatabase;
  device: DeviceContext;
  dataDir: string;
}

/** Fills an empty installation; returns the recovery code. `now`: the day the clinic is shown. */
export async function fillDemoClinic(
  { local, device, dataDir }: DemoInstallation,
  now = new Date(),
): Promise<{ recoveryCode: string }> {
  const { db } = local;
  const today = clinicDateKey(now);
  const start = addDays(today, -DAYS_BEFORE);
  const next = random(11);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
  const write = <T>(at: Date, userId: string | null, fn: (w: WriteContext) => Promise<T>) =>
    db.transaction().execute((trx) => fn({ trx, device, userId, now: at }));

  const opened = instant(start, '08:00');
  await ensureClinic(db, opened);
  const { dentist, reception, recoveryCode } = await write(opened, null, async (w) => {
    await saveClinicProfile(w, {
      nameFr: 'Cabinet de démonstration',
      nameAr: 'عيادة تجريبية',
      city: 'Tunis',
    });
    const ids: string[] = [];
    for (const account of DEMO_ACCOUNTS) {
      ids.push(
        await createUser(w, {
          ...account,
          roles: [...account.roles],
          password: DEMO_PASSWORD,
          mustChangePassword: false,
        }),
      );
    }
    const issued = await issueRecoveryCode(w);
    const groups = issued.code.split('-');
    const [first, second] = issued.confirmGroups;
    await acknowledgeRecoveryCode(w, issued.keyId, [groups[first - 1]!, groups[second - 1]!]);
    await markSetupComplete(w.trx, w.now);
    return { dentist: ids[0]!, reception: ids[2]!, recoveryCode: issued.code };
  });
  const types = await write(opened, dentist, async (w) => {
    await saveOpeningHours(w, null, HOURS);
    await addClosures(w, [
      ClosureInputSchema.parse({
        from: addDays(today, 21),
        to: addDays(today, 27),
        reason: 'leave',
        label: 'Congés du cabinet',
      }),
    ]);
    for (const type of TYPES) await addAppointmentType(w, type);
    for (const procedure of PROCEDURES) await addProcedure(w, procedure);
    return listAppointmentTypes(w.trx);
  });

  const patients = await write(opened, reception, async (w) => {
    const ids: string[] = [];
    for (const patient of demoPatients(today)) {
      const created = await createPatient(w, patient, true);
      if (created.status !== 'created') throw new Error('patient not created');
      ids.push(created.patient.id);
    }
    return ids;
  });
  await write(opened, dentist, (w) => fillMedicalRecords(w, patients));
  const adults = await db
    .selectFrom('patient')
    .select('id')
    .where('birth_date', '<', addDays(today, -20 * 365))
    .orderBy('file_number')
    .execute();
  await fillCharts(
    (day, fn) => write(instant(addDays(start, day), '12:00'), dentist, fn),
    adults.map((p) => p.id),
  );

  /** Books part of a day, one appointment after the other. */
  const book = async (w: WriteContext, date: string, share: number) => {
    const booked = new Set<string>();
    for (const period of HOURS[weekdayOf(date)]) {
      let minute = minutesOfDay(period.from);
      for (;;) {
        const type = pick(types);
        const end = minute + type.durationMinutes;
        if (end > minutesOfDay(period.to)) break;
        const patientId = pick(patients);
        if (next() < share && !booked.has(patientId)) {
          booked.add(patientId);
          const input = AppointmentInputSchema.parse({
            patientId,
            practitionerId: dentist,
            date,
            time: timeAt(minute),
            durationMinutes: type.durationMinutes,
            typeId: type.id,
            notes: null,
          });
          // Never forced: a question here would mean that the clinic is not coherent.
          const saved = await createAppointment(w, input, { confirmed: false });
          if (saved.status !== 'saved') throw new Error(`appointment refused on ${date}`);
        }
        minute = end;
      }
    }
  };
  const setStatus = async (
    w: WriteContext,
    a: AppointmentView,
    change: AppointmentStatusChange,
  ) => {
    const saved = await setAppointmentStatus(w, a.id, a.version, change, { confirmed: false });
    if (saved.status !== 'saved') throw new Error('status refused');
    return saved.appointment;
  };

  // Every morning the clinic books a week ahead; every evening it says how the day went.
  for (let day = start; day <= today; day = addDays(day, 1)) {
    const morning = instant(day, '08:15');
    // The demonstration can be made before the clinic opens.
    const at = morning < now ? morning : now;
    await write(at, reception, async (w) => {
      if (day === start) for (let i = 0; i < 7; i++) await book(w, addDays(day, i), 0.6);
      await book(w, addDays(day, 7), 0.6);
      if (day === today) {
        for (let i = 8; i <= DAYS_AHEAD; i++) await book(w, addDays(day, i), 0.3);
      }
    });
    const evening = instant(day, '18:30');
    const until = evening < now ? evening : now;
    const over = (await listAppointments(db, { from: day, to: day })).filter(
      (a) => Date.parse(a.endsAt) <= until.getTime(),
    );
    await write(until, reception, async (w) => {
      for (const a of over) {
        const luck = next();
        if (luck < 0.07) await setStatus(w, a, { status: 'no_show' });
        else if (luck < 0.13) await setStatus(w, a, { status: 'cancelled', reason: 'patient' });
        else
          await setStatus(w, await setStatus(w, a, { status: 'arrived' }), { status: 'completed' });
      }
    });
  }

  await write(now, reception, async (w) => {
    // The calls for the next working day have begun.
    const { reminders } = await listReminders(w.trx, null, w.now);
    const [coming, unanswered] = reminders.map((r) => r.appointment);
    if (coming) await setStatus(w, coming, { status: 'confirmed' });
    if (unanswered) await recordCall(w, unanswered.id, unanswered.version, 'no_answer');
    const wishes = [
      { priority: 'urgent', durationMinutes: 30, days: [], timeFrom: null },
      { priority: 'normal', durationMinutes: 45, days: ['mon', 'wed'], timeFrom: '14:00' },
      { priority: 'normal', durationMinutes: 20, days: ['sat'], timeFrom: null },
    ];
    for (const [i, wish] of wishes.entries()) {
      const input = { ...wish, patientId: patients[i], practitionerId: null, timeTo: null };
      await addWaiting(w, WaitingInputSchema.parse({ ...input, notes: null }));
    }
  });
  await addDemoDocuments({ local, device, dataDir }, patients, dentist, now);
  return { recoveryCode };
}

/** Allergies, treatments, and files where the questions have not been asked yet. */
async function fillMedicalRecords(w: WriteContext, patients: string[]): Promise<void> {
  const allergies = [
    { substance: 'Pénicilline', reaction: 'Urticaire', severity: 'severe' },
    { substance: 'Latex', reaction: null, severity: 'moderate' },
    { substance: 'Lidocaïne', reaction: 'Malaise', severity: 'anaphylaxis' },
  ].map((allergy) => AllergyInputSchema.parse(allergy));
  for (const [i, id] of patients.entries()) {
    if (i % 3 === 2) continue;
    const allergic = i % 8 === 0;
    if (allergic) await addAllergy(w, id, allergies[(i / 8) % allergies.length]!);
    const treated = i % 5 === 0;
    const answers = MedicalProfileInputSchema.parse({
      conditions: { diabetes: treated ? 'yes' : 'no', hypertension: 'no' },
      conditionDetails: treated ? 'Suivi régulier (exemple inventé)' : '',
      medications: treated ? 'Metformine (exemple inventé)' : '',
      pregnancy: '',
      smoking: i % 4 === 0 ? 'current' : 'never',
      otherNotes: '',
      noKnownAllergies: !allergic,
    });
    await saveMedicalProfile(w, id, null, answers);
  }
}

/** What a first examination finds in every other adult, and a treatment a few weeks later. */
async function fillCharts(
  on: <T>(day: number, fn: (w: WriteContext) => Promise<T>) => Promise<T>,
  adults: string[],
): Promise<void> {
  const examined = adults.filter((_, i) => i % 2 === 0);
  const finding = (tooth: number, condition: string, surfaces = '') =>
    FindingInputSchema.parse({ tooth, condition, surfaces: [...surfaces], replaces: [] });
  const caries = await on(0, async (w) => {
    const found = [];
    for (const [i, id] of examined.entries()) {
      const teeth = [
        finding(36, 'caries', 'MO'),
        finding(14, 'restoration', 'OD'),
        ...(i % 2 === 0 ? [finding(26, 'crown'), finding(26, 'root_canal')] : []),
        ...(i % 3 === 0 ? [finding(46, 'missing'), finding(11, 'fracture', 'I')] : []),
        ...(i % 4 === 0 ? [finding(48, 'impacted'), finding(31, 'mobility_1')] : []),
      ];
      const [first] = await recordFinding(w, id, teeth[0]!);
      for (const next of teeth.slice(1)) await recordFinding(w, id, next);
      const exam = ExamInputSchema.parse({
        complaint:
          i % 2 === 0 ? 'Douleur à la mastication, à gauche (exemple inventé).' : 'Contrôle.',
        extraoral: '',
        softTissues: i % 3 === 0 ? 'Muqueuses saines.' : '',
        periodontal: i % 2 === 0 ? 'Tartre en bas devant.\nSaignement au sondage.' : '',
        occlusion: '',
        conclusion: 'Soin de la dent 36, puis détartrage.',
        hygiene: i % 2 === 0 ? 'fair' : 'good',
        examinedOn: clinicDateKey(w.now),
        examinedBy: w.userId,
      });
      const [recorded] = await recordExam(w, id, exam);
      if (i === 0) {
        const corrected = { ...exam, occlusion: 'Classe I des deux côtés.' };
        await correctExam(w, recorded!.id, recorded!.id, corrected);
      }
      found.push({ id, caries: first! });
    }
    return found;
  });
  await on(30, async (w) => {
    for (const { id, caries: treated } of caries.filter((_, i) => i % 2 === 0)) {
      const { version } = treated;
      const filling = finding(36, 'restoration', 'MO');
      await recordFinding(w, id, { ...filling, replaces: [{ id: treated.id, version }] });
      const text = 'Obturation de la dent 36 (exemple inventé).\nContrôle dans six mois.';
      const [note] = await addNote(w, id, { body: text, appointmentId: null });
      if (id === caries[0]!.id) {
        const body = 'Contrôle avancé à trois mois (exemple inventé).';
        await amendNote(w, note!.id, { kind: 'correction', body });
      }
    }
  });
  await on(35, async (w) => {
    const procedures = await listProcedures(w.trx);
    const item = (name: string, phase: number, tooth: number | null, surfaces = '') => {
      const { id: procedureId, feeMillimes } = procedures.find((p) => p.nameFr === name)!;
      return { id: null, procedureId, phase, tooth, surfaces: [...surfaces], feeMillimes };
    };
    const plan = (title: string, items: ReturnType<typeof item>[]) =>
      PlanInputSchema.parse({ title, items });
    const crown = plan('Option A : couronne', [
      item('Détartrage', 1, null),
      item('Traitement canalaire molaire', 1, 36),
      item('Couronne céramique', 2, 36),
    ]);
    const denture = plan('Option B : extraction et appareil', [
      item('Extraction simple', 1, 36),
      item('Appareil amovible', 2, null),
    ]);
    for (const [i, { id }] of caries.filter((_, n) => n % 2 === 1).entries()) {
      const [first] = await createPlan(w, id, crown, null);
      if (i % 2 === 0) await createPlan(w, id, denture, first!.id);
      if (i % 3 !== 0) continue;
      await setPlanStatus(w, first!.id, first!.version, 'accepted');
      const { id: planItemId, procedureId, tooth, surfaces, feeMillimes } = first!.items[0]!;
      const performedOn = clinicDateKey(w.now);
      const done = { planItemId, procedureId, tooth, surfaces, feeMillimes, performedOn };
      await recordTreatment(w, id, TreatmentInputSchema.parse({ ...done, performedBy: w.userId }));
    }
  });
}

async function addDemoDocuments(
  { local, device, dataDir }: DemoInstallation,
  patients: string[],
  userId: string,
  now: Date,
): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'dcm-demo-'));
  try {
    const documents = [
      { name: 'image.png', content: syntheticPng(90, 256), category: 'xray_panoramic' },
      { name: 'lettre.pdf', content: syntheticPdf('Document invente'), category: 'other' },
    ];
    for (const [i, { name, content, category }] of documents.entries()) {
      const path = join(work, name);
      writeFileSync(path, content);
      await addDocument(
        { db: local.db, device, dir: join(dataDir, DOCUMENTS_DIR), userId, now },
        patients[i]!,
        path,
        DocumentInputSchema.parse({ category, title: 'Exemple inventé', capturedOn: null }),
      );
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
