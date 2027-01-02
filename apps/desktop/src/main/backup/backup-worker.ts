/** Worker thread entry of `WorkerDatabaseTasks`: runs one task, answers, and ends. */
import { parentPort, workerData } from 'node:worker_threads';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import type { DatabaseTaskRequest, DatabaseTaskResponse, TaskFailure } from './database-tasks';
import { prepareRestoredDatabase, RestoredDatabaseError } from './restored-database';
import { createSnapshot, inspectSnapshot, SnapshotError } from './snapshot';

/** The native module loads in this thread and has its cipher (an in-memory database has no key). */
function selfTest(): string {
  const raw = new Sqlite(':memory:');
  try {
    raw.pragma(`cipher='sqlcipher'`);
    return raw.pragma('cipher', { simple: true }) === 'sqlcipher' ? 'ok' : 'no_cipher';
  } finally {
    raw.close();
  }
}

async function perform(request: DatabaseTaskRequest): Promise<unknown> {
  switch (request.task) {
    case 'snapshot':
      return createSnapshot(request.databaseFile, request.keyHex, request.file);
    case 'inspect':
      return inspectSnapshot(request.file, request.keyHex);
    case 'prepare_restored':
      return prepareRestoredDatabase(request.request);
    case 'self_test':
      return selfTest();
  }
}

function failure(error: unknown): TaskFailure | null {
  if (error instanceof SnapshotError) return { name: 'SnapshotError', code: error.code };
  if (error instanceof RestoredDatabaseError)
    return { name: 'RestoredDatabaseError', code: error.code };
  return null;
}

let response: DatabaseTaskResponse;
try {
  response = { ok: true, result: await perform(workerData as DatabaseTaskRequest) };
} catch (error) {
  response = { ok: false, error: failure(error) };
}
parentPort?.postMessage(response);
