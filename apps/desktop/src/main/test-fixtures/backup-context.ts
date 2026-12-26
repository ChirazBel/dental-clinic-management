/** Backup/restore IPC context over a test database, with scripted native dialogs. */
import type { Kysely } from 'kysely';
import type Sqlite from 'better-sqlite3-multiple-ciphers';
import { BackupService } from '../backup/backup-service';
import { databaseThrottle, RestoreService } from '../backup/restore-service';
import type { Database } from '../db/schema';
import { AppModeState, FileHandles, type BackupIpcContext } from '../ipc-backup-routes';
import type { DeviceContext } from '../services/device';
import { fakeOs } from './fake-os';

export interface ScriptedDialogs {
  /** Next answer of the folder dialog (null: cancelled). */
  folder: string | null;
  /** Next answer of the file dialog (null: cancelled). */
  file: string | null;
  /** Next answer of the document dialog (null: cancelled). */
  document: string | null;
}

export function testBackupContext(input: {
  db: Kysely<Database>;
  raw: Sqlite.Database;
  keyHex: string;
  device: DeviceContext;
  dataDir: string;
  clock?: () => Date;
}): BackupIpcContext & { dialogAnswers: ScriptedDialogs; restarts: () => number } {
  const dialogAnswers: ScriptedDialogs = {
    folder: null,
    file: null,
    document: null,
  };
  let restarts = 0;
  const now = input.clock ?? (() => new Date());
  return {
    backups: new BackupService({
      db: input.db,
      raw: input.raw,
      dbKeyHex: input.keyHex,
      dataDir: input.dataDir,
      device: input.device,
      appVersion: '0.0.0-test',
      now,
    }),
    restore: new RestoreService({
      dataDir: input.dataDir,
      os: fakeOs(),
      allowInsecureDevKey: false,
      current: { db: input.db, device: input.device },
      throttle: databaseThrottle(input.db),
      now,
    }),
    dialogs: {
      chooseFolder: () => Promise.resolve(dialogAnswers.folder),
      chooseBackupFile: () => Promise.resolve(dialogAnswers.file),
      chooseDocument: () => Promise.resolve(dialogAnswers.document),
    },
    mode: new AppModeState({ mode: 'normal', restore: null }),
    restart: () => {
      restarts += 1;
    },
    files: new FileHandles(),
    dialogAnswers,
    restarts: () => restarts,
  };
}
