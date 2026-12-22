import type { SecurityProbe } from '../services/security-status';
import type { OsProtectionAssessment } from '../security/os-protection';

/** Security probe for route tests: a fixed assessment, no Electron. */
export function testSecurityProbe(
  assessment: OsProtectionAssessment = { usable: true },
  overrides: Partial<Omit<SecurityProbe, 'assessOsProtection'>> = {},
): SecurityProbe & { calls: number } {
  const probe = {
    calls: 0,
    assessOsProtection: () => {
      probe.calls += 1;
      return Promise.resolve(assessment);
    },
    storageBackend: () => null,
    platform: 'win32' as NodeJS.Platform,
    packaged: true,
    databaseFile: '',
    ...overrides,
  };
  return probe;
}
