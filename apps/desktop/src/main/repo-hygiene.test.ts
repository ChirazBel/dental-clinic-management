import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guards against databases, key files or exported data being committed. Clinic data must
 * never enter the repository, even by accident.
 */
const repoRoot = join(import.meta.dirname, '../../../..');

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
}

describe('repository hygiene', () => {
  it('tracks no database, key or backup files', () => {
    const forbidden =
      /\.(db|db-wal|db-shm|sqlite3?|key|pem|p12|pfx|bak|dcmbackup)$|(^|\/)keystore[^/]*\.json$|(^|\/)\.env(\.|$)/i;
    expect(trackedFiles().filter((f) => forbidden.test(f))).toEqual([]);
  });

  it('ignores local data files so they cannot be added by mistake', () => {
    const gitignore = readFileSync(join(repoRoot, '.gitignore'), 'utf8');
    for (const pattern of ['*.db', '*.db-wal', '*.sqlite', '*.key', 'keystore*.json', '.env']) {
      expect(gitignore).toContain(pattern);
    }
  });

  it('tracks no SQLite file under any name (checks file contents)', () => {
    const offenders = trackedFiles().filter((f) => {
      try {
        return readFileSync(join(repoRoot, f))
          .subarray(0, 16)
          .toString('latin1')
          .startsWith('SQLite format 3');
      } catch {
        return false;
      }
    });
    expect(offenders).toEqual([]);
  });
});
