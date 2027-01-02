/**
 * IPC routes for encrypted backups, restore and the application mode (docs/PHASE2_PLAN.md §17.5).
 *
 * - Folders and backup files are chosen only through native dialogs opened by the main process;
 *   the renderer never sends a path. A chosen file is referred to by an opaque handle bound to
 *   the window that chose it.
 * - No key, recovery code or snapshot key ever crosses the bridge: responses carry ids, dates,
 *   sizes, states and error codes.
 * - Restore and destination removal require a password confirmed in the last 5 minutes.
 */
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { z } from 'zod';
import {
  BackupScheduleSchema,
  FileHandleInput,
  IdInput,
  IPC_CHANNELS as C,
  RECOVERY_MODE_CHANNELS as R,
  RecoveryCodeInput,
  type AppModeView,
  type BackupFileSummary,
  type ChosenBackupFile,
  type RestoreContext,
} from '../shared/ipc';
import type { BackupService } from './backup/backup-service';
import type { RestoreService } from './backup/restore-service';
import { DomainError, route, type Access, type IpcRoutes } from './ipc-dispatch';
import { DEFAULT_PREFERENCES } from './services/preferences';

export interface NativeDialogs {
  /** Folder picker for a backup destination; null when cancelled. */
  chooseFolder(ownerId: number): Promise<string | null>;
  /** File picker for a `.dcmbackup` file; null when cancelled. */
  chooseBackupFile(ownerId: number): Promise<string | null>;
  /** File picker for a patient document; null when cancelled. */
  chooseDocument(ownerId: number): Promise<string | null>;
}

/** Application mode, shared by the route tables and the main process. */
export class AppModeState {
  private current: AppModeView;
  private readonly listeners: (() => void)[] = [];
  constructor(initial: AppModeView) {
    this.current = initial;
  }
  get(): AppModeView {
    return this.current;
  }
  /** Mode changes of a first start (preparing → first_run_failed). */
  set(next: AppModeView): void {
    this.current = next;
  }
  markRestartRequired(): void {
    this.current = { mode: 'restart_required' };
    for (const listener of this.listeners) listener();
  }
  /** Called once a restore is staged (diagnostics). */
  onRestartRequired(listener: () => void): void {
    this.listeners.push(listener);
  }
  get restartRequired(): boolean {
    return this.current.mode === 'restart_required';
  }
}

/** Channels still served once a restore is staged: everything else answers restart_required. */
export const RESTART_REQUIRED_CHANNELS: ReadonlySet<string> = new Set([
  C.appMode,
  C.appRestart,
  C.preferencesGet,
]);

/** Dispatcher gate: once a restore is staged, only the restart-related channels answer. */
export function restartGate(mode: AppModeState): (channel: string) => string | null {
  return (channel) =>
    mode.restartRequired && !RESTART_REQUIRED_CHANNELS.has(channel) ? 'restart_required' : null;
}

/** Opaque handles for files chosen in a native dialog, per window. */
export class FileHandles {
  private readonly handles = new Map<string, { ownerId: number; path: string }>();

  register(ownerId: number, path: string): ChosenBackupFile {
    // One pending choice per window.
    for (const [h, v] of this.handles) if (v.ownerId === ownerId) this.handles.delete(h);
    const handle = randomBytes(16).toString('hex');
    this.handles.set(handle, { ownerId, path });
    return { handle, fileName: basename(path) };
  }

  resolve(ownerId: number, handle: string): string {
    const entry = this.handles.get(handle);
    if (!entry || entry.ownerId !== ownerId) throw new DomainError('file_not_found');
    return entry.path;
  }

  /** Forgets a file once it has been used. */
  release(handle: string): void {
    this.handles.delete(handle);
  }
}

export interface BackupIpcContext {
  backups: BackupService;
  restore: RestoreService;
  dialogs: NativeDialogs;
  mode: AppModeState;
  /** Relaunches the application (app.relaunch + exit). */
  restart(): void;
  files?: FileHandles;
}

function summary(s: Awaited<ReturnType<RestoreService['inspect']>>): BackupFileSummary {
  return {
    backupId: s.backupId,
    createdAt: s.createdAt,
    appVersion: s.appVersion,
    schemaVersion: s.schemaVersion,
    compatible: s.compatible,
    needsRecoveryCode: s.needsRecoveryCode,
    sameClinic: s.sameClinic,
    documents: s.documents,
  };
}

const none = z.tuple([]);

/** choose-file / inspect / start for one restore entry point. */
function restoreRoutes(
  ctx: Pick<BackupIpcContext, 'restore' | 'dialogs' | 'mode'>,
  files: FileHandles,
  context: RestoreContext,
  channels: { choose: string; inspect: string; start: string },
  access: { read: Access; start: Access },
  onStaged: () => void,
): IpcRoutes {
  return {
    [channels.choose]: route(access.read, none, async (call) => {
      const path = await ctx.dialogs.chooseBackupFile(call.ownerId);
      return path ? files.register(call.ownerId, path) : null;
    }),
    [channels.inspect]: route(access.read, z.tuple([FileHandleInput]), async (call, handle) =>
      summary(await ctx.restore.inspect(files.resolve(call.ownerId, handle))),
    ),
    [channels.start]: route(
      access.start,
      z.tuple([FileHandleInput, RecoveryCodeInput, z.boolean()]),
      async (call, handle, code, acceptMissingDocuments) => {
        if (ctx.mode.restartRequired) throw new DomainError('restart_required');
        await ctx.restore.stage({
          file: files.resolve(call.ownerId, handle),
          ...(code !== null ? { recoveryCode: code } : {}),
          acceptMissingDocuments,
          entryPoint: context,
          userId: call.user?.userId ?? null,
        });
        onStaged();
        return { restartRequired: true as const };
      },
    ),
  };
}

function appRoutes(ctx: Pick<BackupIpcContext, 'mode' | 'restart'>): IpcRoutes {
  return {
    [C.appMode]: route({ kind: 'public' }, none, () => Promise.resolve(ctx.mode.get())),
    [C.appRestart]: route({ kind: 'public' }, none, () => {
      // Only meaningful (and only allowed) once a restore is staged, or in recovery mode.
      if (ctx.mode.get().mode === 'normal') throw new DomainError('restart_not_required');
      ctx.restart();
      return Promise.resolve(null);
    }),
  };
}

export function backupRoutes(ctx: BackupIpcContext): IpcRoutes {
  const files = ctx.files ?? new FileHandles();
  const run: Access = { kind: 'permission', permission: 'admin.backup.run' };
  const runReauth: Access = { ...run, reauth: true };
  const restoreRead: Access = { kind: 'permission', permission: 'admin.backup.restore' };
  const restoreStart: Access = { ...restoreRead, reauth: true };
  const staged = () => {
    ctx.backups.block();
    ctx.mode.markRestartRequired();
  };
  return {
    ...appRoutes(ctx),

    [C.backupDestinations]: route(run, none, () => ctx.backups.listDestinations()),
    [C.backupAddDestination]: route(
      run,
      z.tuple([z.string().trim().min(1).max(120).nullable()]),
      async (call, label) => {
        const path = await ctx.dialogs.chooseFolder(call.ownerId);
        if (!path) return null;
        return ctx.backups.addDestination(call.user!.userId, {
          path,
          ...(label !== null ? { label } : {}),
        });
      },
    ),
    [C.backupRemoveDestination]: route(runReauth, z.tuple([IdInput]), async (call, id) => {
      await ctx.backups.removeDestination(call.user!.userId, id);
      return null;
    }),
    [C.backupRunNow]: route(run, none, (call) =>
      ctx.backups.run({ kind: 'manual', userId: call.user!.userId }),
    ),
    [C.backupHistory]: route(run, none, () => ctx.backups.history(100)),
    [C.backupVerify]: route(run, z.tuple([IdInput]), (call, id) =>
      ctx.backups.verify(call.user!.userId, id),
    ),
    [C.backupGetSchedule]: route(run, none, () => ctx.backups.getSchedule()),
    [C.backupSetSchedule]: route(run, z.tuple([BackupScheduleSchema]), (call, schedule) =>
      ctx.backups.setSchedule(call.user!.userId, schedule),
    ),
    [C.backupRecoverDocuments]: route(run, none, (call) =>
      ctx.backups.recoverDocuments(call.user!.userId),
    ),
    [C.backupRecoverDocumentsFromFile]: route(run, none, async (call) => {
      const file = await ctx.dialogs.chooseBackupFile(call.ownerId);
      return file ? ctx.backups.recoverDocuments(call.user!.userId, { file }) : null;
    }),

    ...restoreRoutes(
      ctx,
      files,
      'admin',
      { choose: C.restoreChooseFile, inspect: C.restoreInspect, start: C.restoreStart },
      { read: restoreRead, start: restoreStart },
      staged,
    ),
    // First-run setup: "Restore from a backup" instead of creating a new clinic. Only while
    // no account exists; the recovery code of the backup is the authorisation.
    ...restoreRoutes(
      ctx,
      files,
      'setup',
      {
        choose: C.setupRestoreChooseFile,
        inspect: C.setupRestoreInspect,
        start: C.setupRestoreStart,
      },
      { read: { kind: 'setup' }, start: { kind: 'setup' } },
      staged,
    ),
  };
}

/**
 * The whole route table in recovery mode: the database could not be opened, so there are no
 * accounts and no sessions. Restoring needs the recovery code of the backup (the
 * authorisation), whose attempts are throttled in memory.
 */
/**
 * Routes of a first start before the database exists (T2.32): the mode, a restart and the
 * workstation defaults. Every other channel answers `first_run_pending`.
 */
export function firstRunRoutes(ctx: Pick<BackupIpcContext, 'mode' | 'restart'>): IpcRoutes {
  const pub: Access = { kind: 'public' };
  const unavailable: IpcRoutes = Object.fromEntries(
    Object.values(C).map((channel) => [
      channel,
      route<unknown[], never>(pub, z.array(z.unknown()), () =>
        Promise.reject(new DomainError('first_run_pending')),
      ),
    ]),
  );
  return {
    ...unavailable,
    ...appRoutes(ctx),
    [C.preferencesGet]: route(pub, none, () => Promise.resolve(DEFAULT_PREFERENCES)),
  };
}

export function recoveryModeRoutes(
  ctx: Pick<BackupIpcContext, 'restore' | 'dialogs' | 'mode' | 'restart' | 'files'>,
): IpcRoutes {
  const files = ctx.files ?? new FileHandles();
  const pub: Access = { kind: 'public' };
  // Every other channel answers a structured `recovery_mode` error instead of having no
  // handler (an Electron exception in the renderer). Nothing behind them is reachable.
  const unavailable: IpcRoutes = Object.fromEntries(
    Object.values(C).map((channel) => [
      channel,
      route<unknown[], never>(pub, z.array(z.unknown()), () =>
        Promise.reject(new DomainError('recovery_mode')),
      ),
    ]),
  );
  return {
    ...unavailable,
    ...appRoutes(ctx),
    [C.preferencesGet]: route(pub, none, () => Promise.resolve(DEFAULT_PREFERENCES)),
    ...restoreRoutes(
      ctx,
      files,
      'recovery',
      { choose: R.chooseFile, inspect: R.inspect, start: R.restore },
      { read: pub, start: pub },
      () => ctx.mode.markRestartRequired(),
    ),
  };
}
