/**
 * Cross-platform backup compatibility (docs/PHASE2_PLAN.md, scenario S14), run by CI:
 *
 *   tsx scripts/cross-os-backup.ts create <out-dir>
 *     Builds a synthetic clinic (invented data only), backs it up with the production backup
 *     service and writes `<out-dir>/<platform>-<arch>/` with the `.dcmbackup` file and
 *     `expected.json` (what the restore must find, and the synthetic recovery code).
 *
 *   tsx scripts/cross-os-backup.ts restore <in-dir>
 *     Restores every backup found under <in-dir> (one per operating system) on this machine:
 *     stage with the recovery code (this computer has never seen the backup's key), apply the
 *     journal, then open the database and check its content, accounts, schema, audit chain
 *     and new device identity.
 *
 * The OS credential store is replaced by the reversible fake used in unit tests: what this
 * checks is the portability of the backup file, the encrypted database and the migrations
 * between Windows, macOS and Linux. The real OS key protection of a restore is exercised by
 * the Electron end-to-end tests on each operating system.
 */
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fdi } from '@dcm/shared';
import { BackupService } from '../src/main/backup/backup-service';
import { verifyInstallation } from '../src/main/backup/installation';
import { SEPARATE_DOCUMENTS_DIR } from '../src/main/backup/separate-documents';
import { applyPendingRestore } from '../src/main/backup/restore-journal';
import { memoryThrottle, RestoreService } from '../src/main/backup/restore-service';
import { currentSchemaVersion, openDatabase, openEncryptedRaw } from '../src/main/db/connection';
import { loadOrCreateDatabaseKey } from '../src/main/security/keystore';
import { PlanInputSchema } from '../src/shared/plans';
import { ExamInputSchema } from '../src/shared/exams';
import { TreatmentInputSchema } from '../src/shared/treatments';
import { ProcedureInputSchema } from '../src/shared/procedures';
import { authenticate, createUser } from '../src/main/services/accounts';
import { addAppointmentType, listAppointmentTypes } from '../src/main/services/appointment-types';
import { createAppointment, listAppointments } from '../src/main/services/appointments';
import { addClosures, addSeason, getOpening } from '../src/main/services/opening';
import { listReminders, recordCall } from '../src/main/services/reminders';
import { addWaiting, listWaiting } from '../src/main/services/waiting';
import { verifyAuditChain } from '../src/main/services/audit';
import { getChart, recordFinding } from '../src/main/services/chart';
import { DeviceContext } from '../src/main/services/device';
import { readDocument } from '../src/main/services/documents';
import { addAllergy, getMedicalRecord } from '../src/main/services/medical';
import { addNote, listNotes } from '../src/main/services/notes';
import { createPlan, listPlans, setPlanStatus } from '../src/main/services/plans';
import { addProcedure, listProcedures } from '../src/main/services/procedures';
import { listExams, recordExam } from '../src/main/services/exams';
import { listTreatments, recordTreatment } from '../src/main/services/treatments';
import { searchPatients } from '../src/main/services/patient-search';
import { createPatient } from '../src/main/services/patients';
import {
  createClinicFixture,
  FIXTURE_MARKER,
  FIXTURE_PASSWORD,
} from '../src/main/test-fixtures/clinic-fixture';
import { addSyntheticDocument } from '../src/main/test-fixtures/add-document';
import { fakeOs } from '../src/main/test-fixtures/fake-os';
import { syntheticPdf } from '../src/main/test-fixtures/synthetic-documents';
import { patientData } from '../src/main/test-fixtures/synthetic-patients';

interface Expected {
  platform: string;
  arch: string;
  /** Synthetic recovery code of the synthetic clinic (test data, not a secret). */
  recoveryCode: string;
  clinicId: string;
  sourceDeviceId: string;
  sourceKeyHex: string;
  schemaVersion: string;
  users: number;
  auditEntries: number;
}

const access = { os: fakeOs(), allowInsecureDevKey: false };
const TYPE = { name: 'Contrôle inventé', durationMinutes: 45, colour: 'teal' } as const;
/** Far in the future: appointments cannot be booked on an earlier day. */
const APPOINTMENT_DAY = '2090-03-01';
const CLOSURE = {
  from: APPOINTMENT_DAY,
  to: APPOINTMENT_DAY,
  reason: 'leave',
  label: 'Congé إجازة',
} as const;

const MORNING = [{ from: '09:00', to: '13:00' }];
const SEASON = {
  name: 'Ramadan رمضان',
  from: APPOINTMENT_DAY,
  to: '2090-03-30',
  hours: {
    mon: MORNING,
    tue: MORNING,
    wed: MORNING,
    thu: MORNING,
    fri: MORNING,
    sat: [],
    sun: [],
  },
};

const CLINICAL_NOTE = 'Note inventée\nملاحظة';
const PROCEDURE = ProcedureInputSchema.parse({
  nameFr: 'Détartrage inventé',
  nameAr: 'تنظيف تجريبي',
  category: 'prevention',
  feeMillimes: 62_500,
});
const PLAN_TITLE = 'Plan inventé خطة';
const TREATMENT_DAY = '2026-01-05';
const WAITING_NOTE = 'Remarque inventée ملاحظة';

/** Attached to a second invented patient. */
const DOCUMENT = syntheticPdf('Document invente');

function say(message: string): void {
  process.stdout.write(`${message}\n`);
}

function fail(message: string): never {
  console.error(`CROSS-OS BACKUP FAILED: ${message}`);
  process.exit(1);
}

async function create(outDir: string): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), 'dcm-xos-create-'));
  try {
    const dataDir = join(work, 'data');
    mkdirSync(dataDir);
    const keyHex = randomBytes(32).toString('hex');
    const fixture = await createClinicFixture(dataDir, keyHex, new Date());
    // An invented patient, named in both scripts.
    await fixture.local.db.transaction().execute(async (trx) => {
      const w = { trx, device: fixture.device, userId: null, now: new Date() };
      const input = patientData({ lastName: 'Kéfi', lastNameAr: 'الكافي', firstNameAr: 'تجربة' });
      const created = await createPatient(w, input, true);
      if (created.status !== 'created') throw new Error('patient not created');
      await addAllergy(w, created.patient.id, {
        substance: 'Pénicilline',
        reaction: null,
        severity: 'severe',
      });
      await addNote(w, created.patient.id, { body: CLINICAL_NOTE, appointmentId: null });
      await recordFinding(w, created.patient.id, {
        tooth: fdi(16),
        condition: 'caries',
        surfaces: ['M', 'O'],
        replaces: [],
      });
      const practitionerId = await createUser(w, {
        username: 'dentiste.test',
        displayName: 'Dr Test',
        password: FIXTURE_PASSWORD,
        roles: ['dentist'],
        mustChangePassword: false,
      });
      const [procedure] = await addProcedure(w, PROCEDURE);
      const plan = PlanInputSchema.parse({
        title: PLAN_TITLE,
        items: [
          {
            id: null,
            procedureId: procedure!.id,
            phase: 1,
            tooth: 16,
            surfaces: [],
            feeMillimes: PROCEDURE.feeMillimes,
          },
        ],
      });
      const [draft] = await createPlan(w, created.patient.id, plan, null);
      const [{ id: planItemId, ...item }, { id: planId, version }] = [draft!.items[0]!, draft!];
      await setPlanStatus(w, planId, version, 'accepted');
      await recordTreatment(
        w,
        created.patient.id,
        TreatmentInputSchema.parse({
          planItemId,
          procedureId: item.procedureId,
          tooth: item.tooth,
          surfaces: item.surfaces,
          feeMillimes: item.feeMillimes,
          performedOn: TREATMENT_DAY,
          performedBy: practitionerId,
        }),
      );
      await recordExam(
        w,
        created.patient.id,
        ExamInputSchema.parse({
          ...{ complaint: CLINICAL_NOTE, extraoral: '', softTissues: '', periodontal: '' },
          ...{ occlusion: '', conclusion: '', hygiene: 'fair' },
          ...{ examinedOn: TREATMENT_DAY, examinedBy: practitionerId },
        }),
      );
      await addAppointmentType(w, TYPE);
      const [type] = await listAppointmentTypes(trx);
      const booked = await createAppointment(
        w,
        {
          patientId: created.patient.id,
          practitionerId,
          date: APPOINTMENT_DAY,
          time: '09:30',
          durationMinutes: 45,
          typeId: type!.id,
          notes: null,
        },
        { confirmed: false },
      );
      if (booked.status !== 'saved') throw new Error('appointment not saved');
      await recordCall(w, booked.appointment.id, booked.appointment.version, 'message_left');
      await addClosures(w, [CLOSURE]);
      await addSeason(w, SEASON);
      await addWaiting(w, {
        patientId: created.patient.id,
        practitionerId,
        durationMinutes: 30,
        priority: 'urgent',
        days: ['mon', 'fri'],
        timeFrom: '14:00',
        timeTo: null,
        notes: WAITING_NOTE,
      });
    });
    await addSyntheticDocument({ ...fixture, dataDir }, work, DOCUMENT);
    const target = join(outDir, `${process.platform}-${process.arch}`);
    mkdirSync(target, { recursive: true });
    const service = new BackupService({
      db: fixture.local.db,
      raw: fixture.local.raw,
      dbKeyHex: keyHex,
      dataDir,
      device: fixture.device,
      appVersion: 'cross-os',
    });
    await service.addDestination(null, { path: target });
    // One complete file, and one whose documents are next to it.
    for (const kind of ['manual', 'scheduled'] as const) {
      const [result] = await service.run({ kind, userId: null });
      if (result?.status !== 'verified') fail(`backup not verified: ${JSON.stringify(result)}`);
    }
    if (!existsSync(join(target, SEPARATE_DOCUMENTS_DIR))) fail('no folder of documents');
    const users = await fixture.local.db
      .selectFrom('user_account')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .executeTakeFirstOrThrow();
    const audit = await fixture.local.db
      .selectFrom('audit_log')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .executeTakeFirstOrThrow();
    const expected: Expected = {
      platform: process.platform,
      arch: process.arch,
      recoveryCode: fixture.recoveryCode,
      clinicId: fixture.clinicId,
      sourceDeviceId: fixture.device.deviceId,
      sourceKeyHex: keyHex,
      schemaVersion: (await currentSchemaVersion(fixture.local.db)) ?? 'none',
      users: Number(users.n),
      auditEntries: Number(audit.n),
    };
    await fixture.local.close();
    writeFileSync(join(target, 'expected.json'), JSON.stringify(expected, null, 2));
    const files = readdirSync(target);
    if (files.some((f) => f.endsWith('.partial'))) fail('a partial file was left behind');
    for (const f of files.filter((name) => name.endsWith('.dcmbackup'))) {
      const bytes = readFileSync(join(target, f));
      if (bytes.includes(Buffer.from(FIXTURE_MARKER))) fail('plaintext marker in the backup');
      if (bytes.includes(Buffer.from('SQLite format 3'))) fail('plaintext SQLite in the backup');
    }
    say(`OK: backup created and verified on ${process.platform}-${process.arch}.`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function restoreOne(dir: string): Promise<void> {
  const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8')) as Expected;
  const backups = readdirSync(dir).filter((f) => f.endsWith('.dcmbackup'));
  if (backups.length !== 2) fail(`${dir}: expected two backups, found ${backups.length}`);
  const kinds: string[] = [];
  for (const name of backups) kinds.push(await restoreFile(join(dir, name), expected));
  if (kinds.sort().join() !== 'included,separate') fail(`${dir}: unexpected kinds ${kinds.join()}`);
}

/** Restores one backup; returns where its documents were. */
async function restoreFile(file: string, expected: Expected): Promise<string> {
  let label = `${expected.platform}-${expected.arch} → ${process.platform}-${process.arch}`;
  const work = mkdtempSync(join(tmpdir(), 'dcm-xos-restore-'));
  try {
    const restore = new RestoreService({
      dataDir: work,
      current: null,
      throttle: memoryThrottle(),
      ...access,
    });
    const summary = await restore.inspect(file);
    label += `, documents ${summary.documents}`;
    if (!summary.compatible || !summary.needsRecoveryCode)
      fail(`${label}: unexpected summary ${JSON.stringify(summary)}`);
    await restore.stage({
      file,
      recoveryCode: expected.recoveryCode,
      entryPoint: 'setup',
      userId: null,
    });
    const applied = await applyPendingRestore(work, {
      verify: () => verifyInstallation(work, access),
    });
    if (applied.outcome !== 'applied') fail(`${label}: restore ${applied.outcome}`);

    const key = await loadOrCreateDatabaseKey({
      file: join(work, 'keystore.json'),
      existingDatabaseFile: join(work, 'clinic.db'),
      ...access,
    });
    const local = await openDatabase({ file: join(work, 'clinic.db'), keyHex: key.hex });
    try {
      const marker = await local.db
        .selectFrom('app_setting')
        .select('value')
        .where('key', '=', 'test.marker')
        .executeTakeFirst();
      if (marker?.value !== JSON.stringify(FIXTURE_MARKER)) fail(`${label}: content differs`);
      const login = await authenticate(
        local.db,
        await DeviceContext.load(local.db),
        'admin.test',
        FIXTURE_PASSWORD,
        new Date(),
      );
      if (!login.ok) fail(`${label}: the backed-up account cannot log in`);
      const schema = await currentSchemaVersion(local.db);
      if (schema !== expected.schemaVersion)
        fail(`${label}: schema ${schema}, expected ${expected.schemaVersion}`);
      const device = await DeviceContext.load(local.db);
      if (device.deviceId === expected.sourceDeviceId) fail(`${label}: device identity reused`);
      const chain = await verifyAuditChain(local.db);
      if (!chain.valid) fail(`${label}: audit chain invalid after restore`);
      const users = await local.db
        .selectFrom('user_account')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .executeTakeFirstOrThrow();
      if (Number(users.n) !== expected.users) fail(`${label}: user count differs`);
      for (const text of ['kefi', 'كافي']) {
        const found = (await searchPatients(local.db, { text })).patients;
        if (found.length !== 1 || found[0]!.lastName !== 'Kéfi')
          fail(`${label}: the patient register or its search index differs`);
        const { allergyStatus, allergies } = await getMedicalRecord(local.db, found[0]!.id);
        if (allergyStatus !== 'recorded' || allergies[0]?.substance !== 'Pénicilline')
          fail(`${label}: the medical record differs`);
        const [finding, ...more] = await getChart(local.db, found[0]!.id);
        if (more.length > 0 || finding?.tooth !== 16 || finding.surfaces.join('') !== 'MO')
          fail(`${label}: the dental chart differs`);
        const notes = await listNotes(local.db, found[0]!.id);
        if (notes.length !== 1 || notes[0]!.body !== CLINICAL_NOTE)
          fail(`${label}: the clinical notes differ`);
        const [plan, ...morePlans] = await listPlans(local.db, found[0]!.id);
        if (
          morePlans.length > 0 ||
          plan?.title !== PLAN_TITLE ||
          plan.items[0]?.nameAr !== PROCEDURE.nameAr ||
          plan.items[0].feeMillimes !== PROCEDURE.feeMillimes ||
          plan.items[0].doneOn !== TREATMENT_DAY
        )
          fail(`${label}: the treatment plans differ`);
        const [treatment, ...moreTreatments] = await listTreatments(local.db, found[0]!.id);
        if (
          moreTreatments.length > 0 ||
          treatment?.nameAr !== PROCEDURE.nameAr ||
          treatment.performedBy !== 'Dr Test' ||
          treatment.planTitle !== PLAN_TITLE
        )
          fail(`${label}: the treatments done differ`);
        const [exam, ...moreExams] = await listExams(local.db, found[0]!.id);
        if (
          moreExams.length > 0 ||
          exam?.current.complaint !== CLINICAL_NOTE ||
          exam.current.hygiene !== 'fair' ||
          exam.current.examinedOn !== TREATMENT_DAY
        )
          fail(`${label}: the examinations differ`);
      }
      const [procedure, ...rest] = await listProcedures(local.db);
      if (
        rest.length > 0 ||
        procedure?.nameAr !== PROCEDURE.nameAr ||
        procedure.feeMillimes !== PROCEDURE.feeMillimes
      )
        fail(`${label}: the procedures differ`);
      const day = { from: APPOINTMENT_DAY, to: APPOINTMENT_DAY };
      const [appointment, ...others] = await listAppointments(local.db, day);
      if (
        others.length > 0 ||
        appointment?.startsAt !== `${APPOINTMENT_DAY}T08:30:00.000Z` ||
        appointment.patient.lastName !== 'Kéfi' ||
        appointment.practitioner.displayName !== 'Dr Test' ||
        appointment.type?.name !== TYPE.name ||
        appointment.type.colour !== TYPE.colour
      )
        fail(`${label}: the appointments differ`);
      const { reminders } = await listReminders(local.db, APPOINTMENT_DAY, new Date());
      if (reminders.length !== 1 || reminders[0]!.calls[0]?.outcome !== 'message_left')
        fail(`${label}: the calls differ`);
      const { closures, seasons } = await getOpening(local.db, day);
      if (closures.length !== 1 || closures[0]!.label !== CLOSURE.label)
        fail(`${label}: the closed days differ`);
      if (
        seasons.length !== 1 ||
        seasons[0]!.name !== SEASON.name ||
        JSON.stringify(seasons[0]!.hours) !== JSON.stringify(SEASON.hours)
      )
        fail(`${label}: the hours of the period differ`);
      const waiting = await listWaiting(local.db, new Date());
      if (
        waiting.length !== 1 ||
        waiting[0]!.notes !== WAITING_NOTE ||
        waiting[0]!.days.join() !== 'mon,fri' ||
        waiting[0]!.nextAppointment?.id !== appointment.id
      )
        fail(`${label}: the waiting list differs`);
      const { id } = await local.db.selectFrom('document').select('id').executeTakeFirstOrThrow();
      const document = await readDocument(local.db, join(work, 'documents'), id);
      if (!DOCUMENT.equals(document.bytes)) fail(`${label}: the document differs`);
    } finally {
      await local.close();
    }
    // The source computer's database key does not open the restored database.
    let sourceKeyOpens = true;
    try {
      openEncryptedRaw(join(work, 'clinic.db'), expected.sourceKeyHex).close();
    } catch {
      sourceKeyOpens = false;
    }
    if (sourceKeyOpens) fail(`${label}: the source key still opens the restored database`);
    say(`OK: ${label}`);
    return summary.documents;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function restoreAll(inDir: string): Promise<void> {
  const dirs = readdirSync(inDir, { recursive: true })
    .map(String)
    .filter((p) => p.endsWith('expected.json'))
    .map((p) => join(inDir, p, '..'));
  if (dirs.length === 0) fail(`no backups found under ${inDir}`);
  for (const dir of dirs) await restoreOne(dir);
  const platforms = dirs.map(
    (d) => (JSON.parse(readFileSync(join(d, 'expected.json'), 'utf8')) as Expected).platform,
  );
  const required = (process.env.DCM_CROSS_OS_REQUIRED ?? '').split(',').filter(Boolean);
  for (const platform of required) {
    if (!platforms.includes(platform)) fail(`no backup from ${platform} was restored`);
  }
  say(`OK: restored ${dirs.length} backup(s) from ${[...new Set(platforms)].join(', ')}.`);
}

const [command, dir] = process.argv.slice(2);
if (!dir || (command !== 'create' && command !== 'restore')) {
  fail('usage: cross-os-backup.ts create|restore <dir>');
}
if (command === 'restore' && !existsSync(dir)) fail(`${dir} does not exist`);
await (command === 'create' ? create(dir) : restoreAll(dir));
