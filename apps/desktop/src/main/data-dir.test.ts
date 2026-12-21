import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDataDir } from './data-dir';

const base = { appDataDir: join('/', 'appdata'), appName: 'Dental Clinic Manager' };

describe('resolveDataDir', () => {
  it('uses the production directory only for packaged builds', () => {
    expect(resolveDataDir({ ...base, isPackaged: true, override: undefined })).toBe(
      join('/', 'appdata', 'Dental Clinic Manager'),
    );
  });

  it('ignores DCM_DATA_DIR in packaged builds', () => {
    expect(resolveDataDir({ ...base, isPackaged: true, override: '/tmp/elsewhere' })).toBe(
      join('/', 'appdata', 'Dental Clinic Manager'),
    );
  });

  it('never lets a development build open the production directory', () => {
    const dev = resolveDataDir({ ...base, isPackaged: false, override: undefined });
    expect(dev).toBe(join('/', 'appdata', 'Dental Clinic Manager (Development)'));
    expect(dev).not.toBe(resolveDataDir({ ...base, isPackaged: true, override: undefined }));
  });

  it('lets development and test runs isolate their data explicitly', () => {
    expect(resolveDataDir({ ...base, isPackaged: false, override: '/tmp/e2e' })).toBe('/tmp/e2e');
  });
});
