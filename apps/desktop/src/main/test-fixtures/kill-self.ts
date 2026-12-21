/**
 * Crash simulation shared by the kill fixtures. Writes `killing <stage>` synchronously (fd 1,
 * so it is not lost in a pipe buffer on any OS), then kills the process without any cleanup:
 * SIGKILL on POSIX; on Windows Node maps it to TerminateProcess (no signal, exit code 1).
 */
import { writeSync } from 'node:fs';
import type { SpawnSyncReturns } from 'node:child_process';

export function killSelf(stage: string): never {
  writeSync(1, `killing ${stage}\n`);
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
}

/**
 * True if the child killed itself at `stage`: the marker was written, nothing ran after it, and
 * the process ended by SIGKILL (POSIX) or with a non-zero exit code (Windows).
 */
export function killedAt(child: SpawnSyncReturns<string>, stage: string): boolean {
  const ended =
    process.platform === 'win32'
      ? child.signal === null && child.status !== null && child.status !== 0
      : child.signal === 'SIGKILL';
  return (
    ended && child.stdout.includes(`killing ${stage}\n`) && !child.stdout.includes('completed')
  );
}
