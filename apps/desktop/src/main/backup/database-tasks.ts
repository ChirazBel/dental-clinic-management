/**
 * The heavy database work of a backup, kept off the main thread (T3.12): writing the encrypted
 * snapshot, opening and checking a snapshot that was read back from a backup file, and preparing
 * the restored database (T3.14). SQLite calls are synchronous, so on the main thread they freeze
 * every window (3.3 s with 50 000 patients).
 *
 * Each task runs in its own worker thread, which ends with the task. A worker is a thread of the
 * main process, not another process: the keys it is given never leave the process, and are not
 * written, logged or put in an error. Workers answer with a result or a code, never a message.
 */
import { Worker } from 'node:worker_threads';
import {
  prepareRestoredDatabase,
  RestoredDatabaseError,
  type RestoredDatabaseRequest,
} from './restored-database';
import {
  createSnapshot,
  inspectSnapshot,
  SnapshotError,
  type SnapshotContents,
  type SnapshotInfo,
} from './snapshot';

export type DatabaseTaskRequest =
  | { task: 'snapshot'; databaseFile: string; keyHex: string; file: string }
  | { task: 'inspect'; file: string; keyHex: string }
  | { task: 'prepare_restored'; request: RestoredDatabaseRequest }
  | { task: 'self_test' };

/** Errors do not keep their class between threads: the name and the code are sent. */
export type TaskFailure =
  | { name: 'SnapshotError'; code: SnapshotError['code'] }
  | { name: 'RestoredDatabaseError'; code: RestoredDatabaseError['code'] };

export type DatabaseTaskResponse =
  { ok: true; result: unknown } | { ok: false; error: TaskFailure | null };

export class DatabaseTaskError extends Error {
  /** `interrupted`: stopped because the application quits. `worker_failed`: the thread broke. */
  constructor(readonly code: 'interrupted' | 'worker_failed') {
    super(code);
    this.name = 'DatabaseTaskError';
  }
}

export interface DatabaseTasks {
  /** Writes an encrypted snapshot of `databaseFile` to `file`, under a new random key. */
  snapshot(databaseFile: string, keyHex: string, file: string): Promise<SnapshotInfo>;
  /** Contents of a snapshot file; SnapshotError when it does not open or is not intact. */
  inspect(file: string, keyHex: string): Promise<SnapshotContents>;
  /** Makes an extracted snapshot the database of this installation; RestoredDatabaseError. */
  prepareRestored(request: RestoredDatabaseRequest): Promise<void>;
}

/** Runs the tasks on the calling thread: scripts and tests without a window to keep responsive. */
export const inlineDatabaseTasks: DatabaseTasks = {
  snapshot: createSnapshot,
  inspect: (file, keyHex) => Promise.resolve().then(() => inspectSnapshot(file, keyHex)),
  prepareRestored: prepareRestoredDatabase,
};

function taskError(failure: TaskFailure): Error {
  return failure.name === 'SnapshotError'
    ? new SnapshotError(failure.code)
    : new RestoredDatabaseError(failure.code);
}

export class WorkerDatabaseTasks implements DatabaseTasks {
  private readonly active = new Set<{ worker: Worker; cancel: () => void }>();
  private stopped = false;

  /** `entry`: the worker script. `execArgv` is for tests, which run the TypeScript source. */
  constructor(
    private readonly entry: string | URL,
    private readonly execArgv: string[] = [],
  ) {}

  snapshot(databaseFile: string, keyHex: string, file: string): Promise<SnapshotInfo> {
    return this.run<SnapshotInfo>({ task: 'snapshot', databaseFile, keyHex, file });
  }

  inspect(file: string, keyHex: string): Promise<SnapshotContents> {
    return this.run<SnapshotContents>({ task: 'inspect', file, keyHex });
  }

  prepareRestored(request: RestoredDatabaseRequest): Promise<void> {
    return this.run<undefined>({ task: 'prepare_restored', request });
  }

  /** True when a worker starts and the encrypted database module works in it. */
  async selfTest(): Promise<boolean> {
    return (await this.run<string>({ task: 'self_test' })) === 'ok';
  }

  /**
   * Refuses new tasks and ends the running ones (`interrupted`). Resolves when their threads are
   * gone: a thread inside a SQLite call ends after that call, and the database must not be closed
   * for quitting before then.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.all(
      [...this.active].map(async ({ worker, cancel }) => {
        cancel();
        await worker.terminate();
      }),
    );
  }

  private run<T>(request: DatabaseTaskRequest): Promise<T> {
    if (this.stopped) return Promise.reject(new DatabaseTaskError('interrupted'));
    return new Promise<T>((resolve, reject) => {
      const worker = new Worker(this.entry, { workerData: request, execArgv: this.execArgv });
      const entry = { worker, cancel: () => reject(new DatabaseTaskError('interrupted')) };
      this.active.add(entry);
      worker.once('message', (response: DatabaseTaskResponse) => {
        if (response.ok) resolve(response.result as T);
        else if (response.error) reject(taskError(response.error));
        else reject(new DatabaseTaskError('worker_failed'));
      });
      // The error itself is dropped: a driver message could quote SQL or a path.
      worker.once('error', () => reject(new DatabaseTaskError('worker_failed')));
      worker.once('exit', () => {
        this.active.delete(entry);
        // No effect when the task already answered.
        reject(new DatabaseTaskError('worker_failed'));
      });
    });
  }
}
