/** Worker thread entry of `WorkerDatabaseTasks`: runs one task, answers, and ends. */
import { parentPort, workerData } from 'node:worker_threads';
import Sqlite from 'better-sqlite3-multiple-ciphers';
import type { DatabaseTaskRequest, DatabaseTaskResponse } from './database-tasks';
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
    case 'self_test':
      return selfTest();
  }
}

let response: DatabaseTaskResponse;
try {
  response = { ok: true, result: await perform(workerData as DatabaseTaskRequest) };
} catch (error) {
  response = { ok: false, code: error instanceof SnapshotError ? error.code : null };
}
parentPort?.postMessage(response);
