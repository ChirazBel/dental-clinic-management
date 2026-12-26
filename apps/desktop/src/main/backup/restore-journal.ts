/**
 * Crash-safe replacement of the local database by a restored one (docs/PHASE2_PLAN.md §17.3,
 * decision 1).
 *
 * A restore never touches the live database while it is open. It prepares, in
 * `<data>/restore/<id>/`, a complete replacement: the restored, migrated and checked database
 * (`clinic.db`, encrypted with a new key), its OS-protected key file (`keystore.json`) and the
 * encrypted patient documents (`documents/`, absent if there are none). It then
 * writes `<data>/restore/journal.json` in state `staged`. At the next start, before the database
 * is opened, `applyPendingRestore` performs the swap step by step, recording each step in the
 * journal first so that a crash at any point resumes or rolls back:
 *
 *   staged ─► moving_out ─► moving_in ─► verifying ─► done
 *                                            │
 *                                            └─► rolling_back ─► rolled_back
 *
 * - moving_out: the current database (+ -wal/-shm) and key file are renamed into
 *   `<data>/pre-restore-<id>/` (same volume: each rename is atomic). The list of files that
 *   existed is recorded first.
 * - moving_in:  the staged database and key file are renamed into place.
 * - verifying:  the caller loads the key and opens the database (quick_check). Success → done.
 *   Failure → rolling_back: the previous files are renamed back and files that did not exist
 *   before are removed.
 *
 * At every instant the data folder holds either the complete previous installation, the complete
 * restored one, or a state the journal resolves at the next start: never a missing or partially
 * restored database. The `pre-restore-<id>` copy (still encrypted with the previous key) is kept
 * until the start after a successful restore, then deleted. Journals hold no secrets.
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { DOCUMENTS_DIR } from '../documents/store';

export const DB_FILE = 'clinic.db';
export const KEY_FILE = 'keystore.json';
/** Every file (and the documents folder) of the live installation that a restore replaces. */
export const LIVE_FILES = [
  DB_FILE,
  `${DB_FILE}-wal`,
  `${DB_FILE}-shm`,
  KEY_FILE,
  DOCUMENTS_DIR,
] as const;
/** What a staged restore must provide. */
export const STAGED_FILES = [DB_FILE, KEY_FILE] as const;

export type RestoreEntryPoint = 'setup' | 'admin' | 'recovery';

const JournalSchema = z
  .object({
    version: z.literal(1),
    id: z.string().regex(/^[0-9a-f-]{36}$/),
    state: z.enum([
      'staged',
      'moving_out',
      'moving_in',
      'verifying',
      'done',
      'rolling_back',
      'rolled_back',
    ]),
    created_at: z.string(),
    backup_id: z.string().regex(/^[0-9a-f-]{36}$/),
    entry_point: z.enum(['setup', 'admin', 'recovery']),
    /** Live files that existed when the swap started (moving_out onwards). */
    moved: z.array(z.enum(LIVE_FILES)).optional(),
    finished_at: z.string().optional(),
  })
  .strict();
export type RestoreJournal = z.infer<typeof JournalSchema>;

export function restoreRoot(dataDir: string): string {
  return join(dataDir, 'restore');
}
export function journalPath(dataDir: string): string {
  return join(restoreRoot(dataDir), 'journal.json');
}
export function stagingDir(dataDir: string, id: string): string {
  return join(restoreRoot(dataDir), id);
}
export function preRestoreDir(dataDir: string, id: string): string {
  return join(dataDir, `pre-restore-${id}`);
}

function fsyncPath(path: string): void {
  // Directories cannot be opened for fsync on Windows; NTFS journals renames itself.
  if (process.platform === 'win32' && !path.endsWith('.json') && !path.endsWith('.db')) return;
  try {
    const fd = openSync(path, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch {
    // best effort (some file systems refuse fsync on directories)
  }
}

/** Atomic and durable: temporary file, fsync, rename, fsync of the folder. */
export function writeJournal(dataDir: string, journal: RestoreJournal): void {
  const file = journalPath(dataDir);
  mkdirSync(restoreRoot(dataDir), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(JournalSchema.parse(journal)), { mode: 0o600 });
  fsyncPath(tmp);
  renameSync(tmp, file);
  fsyncPath(restoreRoot(dataDir));
}

export class JournalError extends Error {
  constructor(readonly code: 'corrupt_journal') {
    super(code);
    this.name = 'JournalError';
  }
}

export function readJournal(dataDir: string): RestoreJournal | null {
  const file = journalPath(dataDir);
  if (!existsSync(file)) return null;
  try {
    return JournalSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    throw new JournalError('corrupt_journal');
  }
}

function move(from: string, to: string): void {
  renameSync(from, to);
}

export type ApplyOutcome =
  | { outcome: 'none' }
  | { outcome: 'finalized'; journal: RestoreJournal }
  | { outcome: 'applied'; journal: RestoreJournal }
  | { outcome: 'rolled_back'; journal: RestoreJournal };

export interface ApplyOptions {
  /** Opens the database now in place with its key file; true if it is readable and sound. */
  verify: () => Promise<boolean>;
  /** Test hook: called after each journal transition, to simulate a crash there. */
  afterStep?: (state: RestoreJournal['state']) => void;
  now?: () => Date;
}

/**
 * Called at every start before the key is loaded. Completes, resumes or rolls back a pending
 * restore; on the start after a successful restore, deletes the previous installation's copy.
 */
export async function applyPendingRestore(
  dataDir: string,
  options: ApplyOptions,
): Promise<ApplyOutcome> {
  let journal = readJournal(dataDir);
  if (!journal) {
    // Staging folders without a journal were abandoned before the restore was confirmed.
    if (existsSync(restoreRoot(dataDir)))
      rmSync(restoreRoot(dataDir), { recursive: true, force: true });
    return { outcome: 'none' };
  }
  const now = options.now ?? (() => new Date());
  const staging = stagingDir(dataDir, journal.id);
  const pre = preRestoreDir(dataDir, journal.id);
  const step = (next: Partial<RestoreJournal>) => {
    journal = { ...journal!, ...next };
    writeJournal(dataDir, journal);
    options.afterStep?.(journal.state);
  };

  if (journal.state === 'done' || journal.state === 'rolled_back') {
    // The start after the restore (or after its rollback, already reported): clean up.
    const finished = journal;
    rmSync(pre, { recursive: true, force: true });
    rmSync(restoreRoot(dataDir), { recursive: true, force: true });
    return { outcome: 'finalized', journal: finished };
  }

  if (journal.state === 'staged') {
    step({
      state: 'moving_out',
      moved: LIVE_FILES.filter((f) => existsSync(join(dataDir, f))),
    });
  }
  if (journal.state === 'moving_out') {
    mkdirSync(pre, { recursive: true });
    for (const f of journal.moved ?? []) {
      if (existsSync(join(dataDir, f)) && !existsSync(join(pre, f))) {
        move(join(dataDir, f), join(pre, f));
      }
    }
    fsyncPath(pre);
    fsyncPath(dataDir);
    step({ state: 'moving_in' });
  }
  if (journal.state === 'moving_in') {
    for (const f of [...STAGED_FILES, DOCUMENTS_DIR]) {
      if (existsSync(join(staging, f))) move(join(staging, f), join(dataDir, f));
    }
    fsyncPath(dataDir);
    step({ state: 'verifying' });
  }
  if (journal.state === 'verifying') {
    let ok: boolean;
    try {
      ok = STAGED_FILES.every((f) => existsSync(join(dataDir, f))) && (await options.verify());
    } catch {
      ok = false;
    }
    if (ok) {
      rmSync(staging, { recursive: true, force: true });
      step({ state: 'done', finished_at: now().toISOString() });
      return { outcome: 'applied', journal };
    }
    step({ state: 'rolling_back' });
  }
  // rolling_back
  const moved = new Set(journal.moved ?? []);
  for (const f of LIVE_FILES) {
    if (existsSync(join(pre, f))) {
      rmSync(join(dataDir, f), { recursive: true, force: true });
      move(join(pre, f), join(dataDir, f));
    }
  }
  for (const f of LIVE_FILES) {
    if (!moved.has(f)) rmSync(join(dataDir, f), { recursive: true, force: true });
  }
  fsyncPath(dataDir);
  rmSync(staging, { recursive: true, force: true });
  if (existsSync(pre) && readdirSync(pre).length === 0) rmSync(pre, { recursive: true });
  step({ state: 'rolled_back', finished_at: now().toISOString() });
  return { outcome: 'rolled_back', journal };
}
