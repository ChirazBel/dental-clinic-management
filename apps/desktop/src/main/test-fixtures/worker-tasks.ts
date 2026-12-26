/** The application's worker threads, started from the TypeScript source. */
import { WorkerDatabaseTasks } from '../backup/database-tasks';

export function sourceWorkerTasks(): WorkerDatabaseTasks {
  return new WorkerDatabaseTasks(new URL('../backup/backup-worker.ts', import.meta.url), [
    '--import',
    'tsx',
  ]);
}
