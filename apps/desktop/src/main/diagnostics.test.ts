import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDiagnosticLog, errorCode, formatDiagnosticLine, MAX_LOG_BYTES } from './diagnostics';
import { useTempDir } from './test-utils';

const at = new Date('2026-12-21T09:00:00.000Z');

describe('diagnostic log', () => {
  const tempDir = useTempDir();

  it('writes one JSON line per lifecycle event', () => {
    const file = join(tempDir(), 'logs', 'diagnostics.log');
    const log = createDiagnosticLog(file, { now: () => at });
    log.record('app_started', { version: '0.1.0', platform: 'win32' });
    log.record('renderer_ready');
    const lines = readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as object);
    expect(lines).toEqual([
      { t: at.toISOString(), event: 'app_started', version: '0.1.0', platform: 'win32' },
      { t: at.toISOString(), event: 'renderer_ready' },
    ]);
  });

  it('replaces any value that is not a short identifier, so data and keys cannot be logged', () => {
    const key = 'ab'.repeat(32);
    const line = formatDiagnosticLine(
      'ipc_failed',
      {
        channel: 'preferences:set',
        code: 'Patient Ben Salah, 12 rue de Carthage',
        schemaVersion: key,
        version: 'C:\\Users\\clinic\\secret',
        platform: 'ab'.repeat(16),
      },
      at,
    );
    expect(JSON.parse(line)).toEqual({
      t: at.toISOString(),
      event: 'ipc_failed',
      channel: 'preferences:set',
      code: 'redacted',
      schemaVersion: 'redacted',
      version: 'redacted',
      platform: 'redacted',
    });
    expect(line).not.toContain(key);
  });

  it('rotates the file when it grows past the size limit', () => {
    const file = join(tempDir(), 'diagnostics.log');
    writeFileSync(file, 'x'.repeat(MAX_LOG_BYTES + 1));
    createDiagnosticLog(file, { now: () => at }).record('app_started');
    expect(readFileSync(`${file}.1`, 'utf8')).toHaveLength(MAX_LOG_BYTES + 1);
    expect(readFileSync(file, 'utf8')).toContain('"app_started"');
  });

  it('never throws, even when the log cannot be written', () => {
    const blocker = join(tempDir(), 'not-a-dir');
    writeFileSync(blocker, '');
    const log = createDiagnosticLog(join(blocker, 'logs', 'diagnostics.log'));
    expect(() => log.record('startup_failed', { code: 'x' })).not.toThrow();
  });

  it('extracts codes, never messages, from errors', () => {
    expect(errorCode(Object.assign(new Error('secret value'), { code: 'invalid_key' }))).toBe(
      'invalid_key',
    );
    expect(errorCode(new TypeError('secret value'))).toBe('TypeError');
    expect(errorCode('secret value')).toBe('unknown');
  });
});
