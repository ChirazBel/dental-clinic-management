import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clinicDateKey } from '@dcm/i18n';
import { uuidv7 } from '@dcm/shared';
import type Sqlite from 'better-sqlite3-multiple-ciphers';
import { Migrator } from 'kysely/migration';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, openEncryptedRaw, type LocalDatabase } from '../db/connection';
import { bundledMigrationProvider, LATEST_SCHEMA_VERSION, MIGRATIONS } from '../db/migrations';
import { loadOrCreateDatabaseKey, writeProtectedKeyFile } from '../security/keystore';
import { authenticate, createUser } from '../services/accounts';
import { verifyAuditChain } from '../services/audit';
import { DeviceContext } from '../services/device';
import {
  createClinicFixture,
  FIXTURE_MARKER,
  FIXTURE_PASSWORD,
  type ClinicFixture,
} from '../test-fixtures/clinic-fixture';
import { patientData } from '../test-fixtures/synthetic-patients';
import { FindingInputSchema } from '../../shared/chart';
import { MedicalProfileInputSchema } from '../../shared/medical';
import { PlanInputSchema } from '../../shared/plans';
import { ExamInputSchema } from '../../shared/exams';
import { TreatmentInputSchema } from '../../shared/treatments';
import { ProcedureInputSchema } from '../../shared/procedures';
import { createAppointment, listAppointments, listPractitioners } from '../services/appointments';
import { getChart, recordFinding } from '../services/chart';
import { addAllergy, getMedicalRecord, saveMedicalProfile } from '../services/medical';
import { addNote, amendNote, listNotes } from '../services/notes';
import { createPlan, listPlans, setPlanStatus } from '../services/plans';
import { addProcedure, listProcedures } from '../services/procedures';
import { listDrafts, saveDraft } from '../services/drafts';
import { correctExam, listExams, recordExam } from '../services/exams';
import { listTreatments, recordTreatment, withdrawTreatment } from '../services/treatments';
import { searchPatients } from '../services/patient-search';
import { createPatient } from '../services/patients';
import { fakeOs, useTempDir } from '../test-utils';
import { BackupService } from './backup-service';
import {
  bufferSource,
  MANIFEST_PART,
  SNAPSHOT_PART,
  writeBackupFile,
  type BackupManifest,
} from './format';
import { verifyInstallation } from './installation';
import { applyPendingRestore, readJournal, type RestoreJournal } from './restore-journal';
import {
  databaseThrottle,
  memoryThrottle,
  RestoreService,
  type RestoreDeps,
} from './restore-service';
import { createSnapshot } from './snapshot';
import { KdfParamsSchema, WrappedKeySchema } from '../security/recovery-code';

const T0 = new Date('2026-12-21T09:00:00Z');
const access = { os: fakeOs(), allowInsecureDevKey: false };

describe('restore', () => {
  const tempDir = useTempDir();
  const toClose: { close(): Promise<void> }[] = [];
  afterEach(async () => {
    for (const c of toClose.splice(0)) await c.close();
  });

  /** An installation: data folder with a key file and a set-up clinic. */
  async function installation(): Promise<ClinicFixture & { dataDir: string }> {
    const dataDir = tempDir();
    const keyHex = randomBytes(32).toString('hex');
    await writeProtectedKeyFile({ file: join(dataDir, 'keystore.json'), hex: keyHex, ...access });
    const fixture = await createClinicFixture(dataDir, keyHex, T0);
    toClose.push(fixture.local);
    return { ...fixture, dataDir };
  }

  async function backupOf(inst: ClinicFixture & { dataDir: string }): Promise<string> {
    const dest = tempDir();
    const service = new BackupService({
      db: inst.local.db,
      raw: inst.local.raw,
      dbKeyHex: inst.keyHex,
      dataDir: inst.dataDir,
      device: inst.device,
      appVersion: '0.1.0-test',
      now: () => T0,
    });
    await service.addDestination(null, { path: dest });
    const [r] = await service.run({ kind: 'manual', userId: null });
    expect(r?.status).toBe('verified');
    return join(dest, readdirSync(dest)[0]!);
  }

  /** Starts an installation from its data folder as the application does. */
  async function start(dataDir: string): Promise<LocalDatabase> {
    const key = await loadOrCreateDatabaseKey({
      file: join(dataDir, 'keystore.json'),
      existingDatabaseFile: join(dataDir, 'clinic.db'),
      ...access,
    });
    const local = await openDatabase({ file: join(dataDir, 'clinic.db'), keyHex: key.hex });
    toClose.push(local);
    return local;
  }

  function service(dataDir: string, current: RestoreDeps['current'], throttle = memoryThrottle()) {
    return new RestoreService({ dataDir, current, throttle, now: () => T0, ...access });
  }

  /** A fresh, empty data folder: another computer. */
  function newComputer(): string {
    return tempDir();
  }

  describe('S13: on another computer with the recovery code', () => {
    it('restores the data under a new key and a new device identity', async () => {
      const a = await installation();
      const file = await backupOf(a);
      const target = newComputer();
      const restore = service(target, null);

      const summary = await restore.inspect(file);
      expect(summary).toMatchObject({
        clinicId: a.clinicId,
        sourceDeviceId: a.device.deviceId,
        schemaVersion: LATEST_SCHEMA_VERSION,
        compatible: true,
        needsRecoveryCode: true,
        sameClinic: null,
      });
      await expect(
        restore.stage({ file, entryPoint: 'setup', userId: null }),
      ).rejects.toMatchObject({
        code: 'recovery_code_required',
      });
      const staged = await restore.stage({
        file,
        recoveryCode: a.recoveryCode,
        entryPoint: 'setup',
        userId: null,
      });
      expect(readJournal(target)).toMatchObject({ state: 'staged', id: staged.restoreId });
      // Nothing in the staging folder is plaintext.
      const stagedDir = join(target, 'restore', staged.restoreId);
      for (const f of readdirSync(stagedDir)) {
        const bytes = readFileSync(join(stagedDir, f));
        expect(bytes.includes(Buffer.from(FIXTURE_MARKER))).toBe(false);
        expect(bytes.includes(Buffer.from('SQLite format 3'))).toBe(false);
      }

      const applied = await applyPendingRestore(target, {
        verify: () => verifyInstallation(target, access),
      });
      expect(applied.outcome).toBe('applied');
      const local = await start(target);
      expect(
        await local.db
          .selectFrom('app_setting')
          .select('value')
          .where('key', '=', 'test.marker')
          .executeTakeFirst(),
      ).toEqual({ value: JSON.stringify(FIXTURE_MARKER) });
      // The source installation's key does not open the restored database.
      expect(() => openEncryptedRaw(join(target, 'clinic.db'), a.keyHex)).toThrow();
      // The backed-up accounts work.
      expect(
        await authenticate(local.db, a.device, 'admin.test', FIXTURE_PASSWORD, T0),
      ).toMatchObject({
        ok: true,
      });
      const device = await DeviceContext.load(local.db);
      expect(device.deviceId).not.toBe(a.device.deviceId);
      const chain = await verifyAuditChain(local.db);
      expect(chain.valid).toBe(true);
      const first = await local.db
        .selectFrom('audit_log')
        .selectAll()
        .where('device_id', '=', device.deviceId)
        .orderBy('seq')
        .executeTakeFirstOrThrow();
      expect(first.action).toBe('restore.completed');
      expect(JSON.parse(first.details)).toEqual({
        previous_device_id: a.device.deviceId,
        source_device_id: a.device.deviceId,
        entry_point: 'setup',
        backup_schema_version: LATEST_SCHEMA_VERSION,
        audit: 'valid',
        missing_documents: 0,
      });
      expect(await local.db.selectFrom('auth_session').selectAll().execute()).toEqual([]);

      // The next start removes the restore leftovers.
      expect(
        (await applyPendingRestore(target, { verify: () => Promise.resolve(false) })).outcome,
      ).toBe('finalized');
      expect(
        readdirSync(target)
          .filter((f) => !/-(wal|shm)$/.test(f))
          .sort(),
      ).toEqual(['clinic.db', 'keystore.json']);
    });

    it('brings back the patient register, medical records, appointments, search index, and a new number series', async () => {
      const a = await installation();
      const names = ['Trabelsi', 'Gharbi', 'Jaziri'];
      const create = (local: LocalDatabase, device: DeviceContext, lastName: string) =>
        local.db
          .transaction()
          .execute((trx) =>
            createPatient({ trx, device, userId: null, now: T0 }, patientData({ lastName }), true),
          );
      for (const name of names) await create(a.local, a.device, name);
      // A gap in the index keys: VACUUM must not shift the search index against its rows.
      const first = await a.local.db
        .selectFrom('patient')
        .select('id')
        .where('last_name', '=', 'Trabelsi')
        .executeTakeFirstOrThrow();
      await a.local.db.deleteFrom('patient').where('id', '=', first.id).execute();

      const { id } = await a.local.db
        .selectFrom('patient')
        .select('id')
        .where('last_name', '=', 'Gharbi')
        .executeTakeFirstOrThrow();
      const medical = await a.local.db.transaction().execute(async (trx) => {
        const w = { trx, device: a.device, userId: null, now: T0 };
        const input = MedicalProfileInputSchema.parse({
          conditions: { diabetes: 'yes' },
          noKnownAllergies: false,
        });
        await saveMedicalProfile(w, id, null, input);
        return addAllergy(w, id, { substance: 'Latex', reaction: null, severity: 'severe' });
      });
      const booked = await a.local.db.transaction().execute(async (trx) => {
        const w = { trx, device: a.device, userId: null, now: T0 };
        const practitionerId = await createUser(w, {
          username: 'dentiste.test',
          displayName: 'Dr Test',
          password: 'corail-velo-lampe-29',
          roles: ['dentist'],
          mustChangePassword: false,
        });
        return createAppointment(
          w,
          {
            patientId: id,
            practitionerId,
            date: clinicDateKey(T0),
            time: '16:30',
            durationMinutes: 45,
            typeId: null,
            notes: null,
          },
          { confirmed: false },
        );
      });
      if (booked.status !== 'saved') throw new Error('appointment not saved');

      const chart = await a.local.db.transaction().execute((trx) =>
        recordFinding(
          { trx, device: a.device, userId: null, now: T0 },
          id,
          FindingInputSchema.parse({
            tooth: 16,
            condition: 'caries',
            surfaces: ['M', 'O'],
            replaces: [],
          }),
        ),
      );

      const notes = await a.local.db.transaction().execute(async (trx) => {
        const w = { trx, device: a.device, userId: null, now: T0 };
        const [note] = await addNote(w, id, { body: 'Texte inventé', appointmentId: null });
        return amendNote(w, note!.id, { kind: 'correction', body: 'Texte corrigé' });
      });

      const procedures = await a.local.db.transaction().execute((trx) =>
        addProcedure(
          { trx, device: a.device, userId: null, now: T0 },
          ProcedureInputSchema.parse({
            nameFr: 'Acte inventé',
            category: 'other',
            feeMillimes: 62_500,
          }),
        ),
      );

      const plans = await a.local.db.transaction().execute(async (trx) => {
        const w = { trx, device: a.device, userId: null, now: T0 };
        const { id: procedureId, feeMillimes } = procedures[0]!;
        const item = { id: null, procedureId, phase: 1, tooth: 16, surfaces: ['O'], feeMillimes };
        const input = PlanInputSchema.parse({ title: 'Plan inventé', items: [item] });
        const [plan] = await createPlan(w, id, input, null);
        return setPlanStatus(w, plan!.id, 1, 'accepted');
      });

      const treatments = await a.local.db.transaction().execute(async (trx) => {
        const w = { trx, device: a.device, userId: null, now: T0 };
        const [dentist] = await listPractitioners(trx);
        const { id: planItemId, procedureId, tooth, surfaces, feeMillimes } = plans[0]!.items[0]!;
        const input = TreatmentInputSchema.parse({
          ...{ planItemId, procedureId, tooth, surfaces, feeMillimes },
          ...{ performedOn: '2026-01-05', performedBy: dentist!.id },
        });
        const [first] = await recordTreatment(w, id, { ...input, planItemId: null });
        await withdrawTreatment(w, first!.id, 'Erreur');
        return recordTreatment(w, id, input);
      });

      const exams = await a.local.db.transaction().execute(async (trx) => {
        const w = { trx, device: a.device, userId: null, now: T0 };
        const [dentist] = await listPractitioners(trx);
        const input = ExamInputSchema.parse({
          ...{ complaint: 'Douleur inventée', extraoral: '', softTissues: '', periodontal: '' },
          ...{ occlusion: '', conclusion: 'Ligne 1\nملاحظة', hygiene: 'fair' },
          ...{ examinedOn: '2026-01-05', examinedBy: dentist!.id },
        });
        const [first] = await recordExam(w, id, input);
        return correctExam(w, first!.id, first!.id, { ...input, hygiene: 'poor' });
      });

      const drafts = await a.local.db.transaction().execute(async (trx) => {
        const [dentist] = await listPractitioners(trx);
        const draft = { targetId: id, body: 'À moitié', appointmentId: null };
        await saveDraft(trx, dentist!.id, { form: 'note', ...draft }, T0);
        return { of: dentist!.id, list: await listDrafts(trx, dentist!.id, id) };
      });

      const file = await backupOf(a);
      const target = newComputer();
      await service(target, null).stage({
        file,
        recoveryCode: a.recoveryCode,
        entryPoint: 'setup',
        userId: null,
      });
      const applied = await applyPendingRestore(target, {
        verify: () => verifyInstallation(target, access),
      });
      expect(applied.outcome).toBe('applied');
      const local = await start(target);
      const find = async (text: string) =>
        (await searchPatients(local.db, { text })).patients.map((p) => p.lastName);
      expect(await find('trab')).toEqual([]);
      expect(await find('ghar')).toEqual(['Gharbi']);
      expect(await find('jaz')).toEqual(['Jaziri']);
      expect(await getMedicalRecord(local.db, id)).toEqual(medical);
      expect(await getChart(local.db, id)).toEqual(chart);
      expect(await listNotes(local.db, id)).toEqual(notes);
      expect(await listProcedures(local.db)).toEqual(procedures);
      expect(await listTreatments(local.db, id)).toEqual(treatments);
      expect(await listExams(local.db, id)).toEqual(exams);
      expect(drafts.list).toHaveLength(1);
      expect(await listDrafts(local.db, drafts.of, id)).toEqual(drafts.list);
      expect((await listPlans(local.db, id))[0]).toMatchObject({
        title: 'Plan inventé',
        accepted: plans[0]!.accepted,
        items: [{ feeMillimes: 62_500, doneOn: '2026-01-05' }],
      });
      const day = clinicDateKey(T0);
      expect(await listAppointments(local.db, { from: day, to: day })).toEqual([
        booked.appointment,
      ]);
      const added = await create(local, await DeviceContext.load(local.db), 'Mejri');
      expect(added).toMatchObject({ status: 'created', patient: { fileNumber: 'B-00001' } });
    });

    it('refuses a wrong code, then locks after repeated failures, staging nothing', async () => {
      const a = await installation();
      const file = await backupOf(a);
      const target = newComputer();
      const restore = service(target, null);
      const wrong = 'AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH';
      for (let i = 0; i < 5; i++) {
        await expect(
          restore.stage({ file, recoveryCode: wrong, entryPoint: 'recovery', userId: null }),
        ).rejects.toMatchObject({ code: 'invalid_code' });
      }
      await expect(
        restore.stage({ file, recoveryCode: a.recoveryCode, entryPoint: 'recovery', userId: null }),
      ).rejects.toMatchObject({ code: 'locked' });
      expect(readJournal(target)).toBeNull();
      expect(existsSync(join(target, 'restore'))).toBe(false);
    }, 60_000);

    it('throttles code attempts in the database of a set-up installation and audits failures', async () => {
      const a = await installation();
      const file = await backupOf(a);
      const b = await installation();
      const restore = service(
        b.dataDir,
        { db: b.local.db, device: b.device },
        databaseThrottle(b.local.db),
      );
      expect((await restore.inspect(file)).sameClinic).toBe(false);
      await expect(
        restore.stage({ file, recoveryCode: b.recoveryCode, entryPoint: 'admin', userId: 'u1' }),
      ).rejects.toMatchObject({ code: 'invalid_code' });
      const row = await b.local.db
        .selectFrom('login_throttle')
        .selectAll()
        .executeTakeFirstOrThrow();
      expect(row).toMatchObject({ username_key: '#recovery', failed_count: 1 });
      const audit = await b.local.db
        .selectFrom('audit_log')
        .select(['action', 'details'])
        .where('action', 'like', 'restore.%')
        .execute();
      expect(audit).toHaveLength(1);
      expect(audit[0]?.action).toBe('restore.failed');
      expect(JSON.parse(audit[0]!.details)).toMatchObject({ error_code: 'invalid_code' });
      expect(audit[0]!.details).not.toContain(b.recoveryCode);
    });
  });

  describe('on the same installation', () => {
    it('uses the local key without the recovery code, also after a code rotation', async () => {
      const a = await installation();
      const file = await backupOf(a);
      // Rotate the recovery code: the backup's key id is now retired.
      await a.local.db.updateTable('recovery_key').set({ retired_at: T0.toISOString() }).execute();
      const restore = service(a.dataDir, { db: a.local.db, device: a.device });
      expect((await restore.inspect(file)).needsRecoveryCode).toBe(false);
      expect((await restore.inspect(file)).sameClinic).toBe(true);
      await a.local.db
        .insertInto('app_setting')
        .values({ key: 'after.backup', value: '"x"', updated_at: T0.toISOString() })
        .execute();
      await restore.stage({ file, entryPoint: 'admin', userId: 'u1' });
      await expect(
        restore.stage({ file, entryPoint: 'admin', userId: 'u1' }),
      ).rejects.toMatchObject({
        code: 'restore_in_progress',
      });
      await a.local.close();
      toClose.splice(toClose.indexOf(a.local), 1);

      const applied = await applyPendingRestore(a.dataDir, {
        verify: () => verifyInstallation(a.dataDir, access),
      });
      expect(applied.outcome).toBe('applied');
      // The previous installation is kept (encrypted) until the next start.
      expect(readdirSync(a.dataDir).some((f) => f.startsWith('pre-restore-'))).toBe(true);
      const local = await start(a.dataDir);
      // Data written after the backup is gone: the backup's state is restored.
      expect(
        await local.db
          .selectFrom('app_setting')
          .select('key')
          .where('key', '=', 'after.backup')
          .execute(),
      ).toEqual([]);
      const actions = (
        await local.db.selectFrom('audit_log').select('action').orderBy('seq').execute()
      ).map((r) => r.action);
      expect(actions.at(-1)).toBe('restore.completed');
      // restore.staged was written to the previous database only.
      expect(actions).not.toContain('restore.staged');
    });
  });

  describe('integrity of the backup file', () => {
    it('refuses damaged files and non-backups without staging anything', async () => {
      const a = await installation();
      const file = await backupOf(a);
      const target = newComputer();
      const restore = service(target, null);
      const bytes = readFileSync(file);
      bytes[bytes.length - 10] = bytes[bytes.length - 10]! ^ 0x80;
      const damaged = join(tempDir(), 'damaged.dcmbackup');
      writeFileSync(damaged, bytes);
      await expect(
        restore.stage({
          file: damaged,
          recoveryCode: a.recoveryCode,
          entryPoint: 'setup',
          userId: null,
        }),
      ).rejects.toMatchObject({ code: 'damaged' });
      const other = join(tempDir(), 'photo.jpg');
      writeFileSync(other, randomBytes(4096));
      await expect(restore.inspect(other)).rejects.toMatchObject({ code: 'not_a_backup' });
      expect(existsSync(join(target, 'restore'))).toBe(false);
    }, 30_000);
  });

  /**
   * Writes a backup of `inst` after applying `mutate` to the snapshot (simulating a buggy or
   * compromised writer that holds the backup master key).
   */
  async function customBackup(
    inst: ClinicFixture & { dataDir: string },
    options: {
      mutate?: (raw: Sqlite.Database) => void;
      manifest?: (m: BackupManifest) => BackupManifest;
      schemaVersion?: string;
    },
  ): Promise<string> {
    const work = tempDir();
    const snap = await createSnapshot(inst.local.raw.name, inst.keyHex, join(work, 'snap.db'));
    if (options.mutate) {
      const raw = openEncryptedRaw(snap.file, snap.snapshotKey);
      options.mutate(raw);
      raw.close();
    }
    const { fileDigest } = await import('./format');
    const digest = await fileDigest(snap.file);
    const backupId = uuidv7();
    const key = await inst.local.db
      .selectFrom('recovery_key')
      .selectAll()
      .where('key_id', '=', inst.keyId)
      .executeTakeFirstOrThrow();
    const schemaVersion = options.schemaVersion ?? snap.schemaVersion;
    let manifest: BackupManifest = {
      format: 1,
      backup_id: backupId,
      clinic_id: inst.clinicId,
      created_at: T0.toISOString(),
      schema_version: schemaVersion,
      snapshot_key: snap.snapshotKey,
      parts: [{ name: SNAPSHOT_PART, size: digest.size, sha256: digest.sha256 }],
      tables: snap.tables,
      audit: snap.audit,
    };
    if (options.manifest) manifest = options.manifest(manifest);
    const manifestBytes = Buffer.from(JSON.stringify(manifest));
    const snapBytes = readFileSync(snap.file);
    const out = join(tempDir(), 'custom.dcmbackup');
    await writeBackupFile(out, {
      header: {
        backup_id: backupId,
        clinic_id: inst.clinicId,
        source_device_id: inst.device.deviceId,
        created_at: T0.toISOString(),
        app_version: '0.1.0-test',
        schema_version: schemaVersion,
        key_id: key.key_id,
        kdf: KdfParamsSchema.parse(JSON.parse(key.kdf)),
        wrapped_bmk: WrappedKeySchema.parse(JSON.parse(key.wrapped_bmk)),
      },
      bmk: Buffer.from(key.bmk, 'hex'),
      parts: [
        {
          name: MANIFEST_PART,
          size: manifestBytes.length,
          read: () => bufferSource(manifestBytes),
        },
        { name: SNAPSHOT_PART, size: snapBytes.length, read: () => bufferSource(snapBytes) },
      ],
    });
    return out;
  }

  describe('S16: audit anchors', () => {
    it('refuses a snapshot whose audit chain was altered behind unchanged heads', async () => {
      const a = await installation();
      const file = await customBackup(a, {
        mutate: (raw) => {
          raw.exec('drop trigger if exists audit_log_no_update');
          for (const t of raw
            .prepare(
              "select name from sqlite_master where type = 'trigger' and tbl_name = 'audit_log'",
            )
            .all() as { name: string }[]) {
            raw.exec(`drop trigger "${t.name}"`);
          }
          raw.exec(
            "update audit_log set action = 'tampered' where seq = (select min(seq) from audit_log)",
          );
        },
      });
      const restore = service(newComputer(), null);
      await expect(
        restore.stage({ file, recoveryCode: a.recoveryCode, entryPoint: 'setup', userId: null }),
      ).rejects.toMatchObject({ code: 'audit_anchor_mismatch' });
    }, 30_000);

    it('refuses a snapshot whose newest audit entries were removed', async () => {
      const a = await installation();
      const file = await customBackup(a, {
        mutate: (raw) => {
          for (const t of raw
            .prepare(
              "select name from sqlite_master where type = 'trigger' and tbl_name = 'audit_log'",
            )
            .all() as { name: string }[]) {
            raw.exec(`drop trigger "${t.name}"`);
          }
          raw.exec('delete from audit_log where seq = (select max(seq) from audit_log)');
        },
      });
      const restore = service(newComputer(), null);
      await expect(
        restore.stage({ file, recoveryCode: a.recoveryCode, entryPoint: 'setup', userId: null }),
      ).rejects.toMatchObject({ code: 'invalid_content' });
    }, 30_000);

    it('restores a backup whose chain was already broken, flagging it', async () => {
      const a = await installation();
      const file = await customBackup(a, {
        manifest: (m) => ({ ...m, audit: { ...m.audit, valid: false } }),
      });
      const target = newComputer();
      await service(target, null).stage({
        file,
        recoveryCode: a.recoveryCode,
        entryPoint: 'setup',
        userId: null,
      });
      expect(
        (await applyPendingRestore(target, { verify: () => verifyInstallation(target, access) }))
          .outcome,
      ).toBe('applied');
      const local = await start(target);
      const entry = await local.db
        .selectFrom('audit_log')
        .select('details')
        .where('action', '=', 'restore.completed')
        .executeTakeFirstOrThrow();
      expect(JSON.parse(entry.details)).toMatchObject({ audit: 'broken_at_backup' });
    }, 30_000);
  });

  describe('S15: schema compatibility', () => {
    it('migrates a backup made with an older schema', async () => {
      const dataDir = tempDir();
      const keyHex = randomBytes(32).toString('hex');
      await writeProtectedKeyFile({ file: join(dataDir, 'keystore.json'), hex: keyHex, ...access });
      const fixture = await createClinicFixture(dataDir, keyHex, T0);
      toClose.push(fixture.local);
      // A second database migrated to 0002 only, holding the same clinic, accounts and keys.
      const dir2 = tempDir();
      const raw2File = join(dir2, 'v2.db');
      const Sqlite = (await import('better-sqlite3-multiple-ciphers')).default;
      const raw2 = new Sqlite(raw2File);
      const { keyConnection } = await import('../db/connection');
      keyConnection(raw2, keyHex);
      const { Kysely, SqliteDialect } = await import('kysely');
      const db2 = new Kysely({ dialect: new SqliteDialect({ database: raw2 }) });
      const migrated = await new Migrator({
        db: db2,
        provider: bundledMigrationProvider,
      }).migrateTo('0002_security');
      expect(migrated.error).toBeUndefined();
      // Copy the clinic, accounts and recovery key rows from the fixture.
      raw2.exec(`attach database '${fixture.file.replace(/'/g, "''")}' as src key "x'${keyHex}'"`);
      for (const t of [
        'local_device',
        'clinic',
        'user_account',
        'user_credential',
        'user_role',
        'recovery_key',
        'audit_log',
      ]) {
        raw2.exec(`insert into main.${t} select * from src.${t}`);
      }
      raw2.exec('detach database src');
      const v2 = {
        ...fixture,
        local: { db: db2, raw: raw2, close: () => db2.destroy() },
      } as unknown as ClinicFixture & { dataDir: string };
      toClose.push(v2.local);
      const file = await customBackup({ ...v2, dataDir }, {});
      const target = newComputer();
      const restore = service(target, null);
      expect(await restore.inspect(file)).toMatchObject({
        schemaVersion: '0002_security',
        compatible: true,
      });
      await restore.stage({
        file,
        recoveryCode: fixture.recoveryCode,
        entryPoint: 'setup',
        userId: null,
      });
      expect(
        (await applyPendingRestore(target, { verify: () => verifyInstallation(target, access) }))
          .outcome,
      ).toBe('applied');
      const local = await start(target);
      expect(
        (
          await local.db
            .selectFrom('kysely_migration' as never)
            .select('name' as never)
            .execute()
        ).length,
      ).toBe(Object.keys(MIGRATIONS).length);
      expect(await local.db.selectFrom('backup_destination').selectAll().execute()).toEqual([]);
      const entry = await local.db
        .selectFrom('audit_log')
        .select('details')
        .where('action', '=', 'restore.completed')
        .executeTakeFirstOrThrow();
      expect(JSON.parse(entry.details)).toMatchObject({ backup_schema_version: '0002_security' });
      expect(await verifyAuditChain(local.db)).toMatchObject({ valid: true });
    }, 30_000);

    it('refuses a backup from a newer application version before asking for any key', async () => {
      const a = await installation();
      const file = await customBackup(a, { schemaVersion: '9999_future' });
      const restore = service(newComputer(), null);
      expect(await restore.inspect(file)).toMatchObject({ compatible: false });
      await expect(
        restore.stage({ file, entryPoint: 'setup', userId: null }),
      ).rejects.toMatchObject({
        code: 'backup_too_new',
      });
    });
  });

  describe('S17: interrupted restore', () => {
    async function stagedRestore() {
      const a = await installation();
      const file = await backupOf(a);
      const target = await installation();
      await target.local.close();
      toClose.splice(toClose.indexOf(target.local), 1);
      await service(target.dataDir, null).stage({
        file,
        recoveryCode: a.recoveryCode,
        entryPoint: 'recovery',
        userId: null,
      });
      return { a, target };
    }

    const crashStates: RestoreJournal['state'][] = ['moving_out', 'moving_in', 'verifying'];
    it.each(crashStates)(
      'completes after a crash right after entering %s',
      async (state) => {
        const { a, target } = await stagedRestore();
        await expect(
          applyPendingRestore(target.dataDir, {
            verify: () => verifyInstallation(target.dataDir, access),
            afterStep: (s) => {
              if (s === state) throw new Error('simulated crash');
            },
          }),
        ).rejects.toThrow('simulated crash');
        expect(readJournal(target.dataDir)?.state).toBe(state);
        const resumed = await applyPendingRestore(target.dataDir, {
          verify: () => verifyInstallation(target.dataDir, access),
        });
        expect(resumed.outcome).toBe('applied');
        const local = await start(target.dataDir);
        const clinic = await local.db
          .selectFrom('clinic')
          .select('clinic_id')
          .executeTakeFirstOrThrow();
        expect(clinic.clinic_id).toBe(a.clinicId);
      },
      30_000,
    );

    it('rolls back to the previous installation when the restored database cannot be opened', async () => {
      const { target } = await stagedRestore();
      const before = target.clinicId;
      const result = await applyPendingRestore(target.dataDir, {
        verify: () => Promise.resolve(false),
      });
      expect(result.outcome).toBe('rolled_back');
      const local = await start(target.dataDir);
      expect(
        (await local.db.selectFrom('clinic').select('clinic_id').executeTakeFirstOrThrow())
          .clinic_id,
      ).toBe(before);
      expect(readdirSync(target.dataDir).filter((f) => f.startsWith('pre-restore-'))).toEqual([]);
    }, 30_000);

    it.each(['rolling_back'] as const)(
      'finishes a rollback interrupted in %s',
      async (state) => {
        const { target } = await stagedRestore();
        await expect(
          applyPendingRestore(target.dataDir, {
            verify: () => Promise.resolve(false),
            afterStep: (s) => {
              if (s === state) throw new Error('simulated crash');
            },
          }),
        ).rejects.toThrow('simulated crash');
        const result = await applyPendingRestore(target.dataDir, {
          verify: () => Promise.resolve(true),
        });
        expect(result.outcome).toBe('rolled_back');
        const local = await start(target.dataDir);
        expect(
          (await local.db.selectFrom('clinic').select('clinic_id').executeTakeFirstOrThrow())
            .clinic_id,
        ).toBe(target.clinicId);
      },
      30_000,
    );

    it('discards staging folders whose restore was never confirmed', async () => {
      const dataDir = tempDir();
      mkdirSync(join(dataDir, 'restore', 'abandoned'), { recursive: true });
      writeFileSync(join(dataDir, 'restore', 'abandoned', 'clinic.db'), 'x');
      expect(
        (await applyPendingRestore(dataDir, { verify: () => Promise.resolve(true) })).outcome,
      ).toBe('none');
      expect(existsSync(join(dataDir, 'restore'))).toBe(false);
    });
  });

  it('prepares one restore at a time, and another after a failed one', async () => {
    const a = await installation();
    const file = await backupOf(a);
    const target = newComputer();
    const restore = service(target, null);
    const input = {
      file,
      recoveryCode: a.recoveryCode,
      entryPoint: 'setup',
      userId: null,
    } as const;
    await expect(
      restore.stage({ ...input, recoveryCode: 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA' }),
    ).rejects.toMatchObject({ code: 'invalid_code' });
    const first = restore.stage(input);
    await expect(restore.stage(input)).rejects.toMatchObject({ code: 'restore_in_progress' });
    const { restoreId } = await first;
    expect(readJournal(target)).toMatchObject({ state: 'staged', id: restoreId });
    expect(readdirSync(join(target, 'restore')).sort()).toEqual([restoreId, 'journal.json'].sort());
  }, 30_000);

  it('restores from the recovery screen over a corrupt journal, keeping its evidence', async () => {
    const a = await installation();
    const file = await backupOf(a);
    const target = newComputer();
    mkdirSync(join(target, 'restore'), { recursive: true });
    writeFileSync(join(target, 'restore', 'journal.json'), '{not json');
    await expect(
      service(target, null).stage({
        file,
        recoveryCode: a.recoveryCode,
        entryPoint: 'setup',
        userId: null,
      }),
    ).rejects.toMatchObject({ code: 'restore_in_progress' });
    await service(target, null).stage({
      file,
      recoveryCode: a.recoveryCode,
      entryPoint: 'recovery',
      userId: null,
    });
    expect(readdirSync(target).some((f) => f.startsWith('restore-journal-corrupt-'))).toBe(true);
    expect(
      (await applyPendingRestore(target, { verify: () => verifyInstallation(target, access) }))
        .outcome,
    ).toBe('applied');
  }, 30_000);
});
