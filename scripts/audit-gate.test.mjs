import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  advisoriesOf,
  ALLOWLIST_PATH,
  allowlistProblems,
  evaluateAudit,
  MAX_ACCEPTANCE_DAYS,
} from './audit-gate.mjs';

const advisory = (id, severity = 'high') => ({
  source: 1,
  name: 'pkg',
  title: `advisory ${id}`,
  url: `https://github.com/advisories/${id}`,
  severity,
  range: '<9',
});
const report = (vulnerabilities = {}) => ({ auditReportVersion: 2, vulnerabilities });
const TAR_A = 'GHSA-25mm-r35j-6hgm';
const TAR_B = 'GHSA-mhqm-9wj8-w7r4';
const entry = (overrides = {}) => ({
  package: 'tar',
  advisories: [TAR_A],
  introducedBy: 'electron-builder > app-builder-lib',
  reason: 'packaging only',
  mitigation: 'only trusted archives',
  reviewed: '2026-12-22',
  expires: '2027-03-31',
  ...overrides,
});
const full = report({
  tar: { severity: 'high', via: [advisory(TAR_A)] },
  'app-builder-lib': { severity: 'high', via: ['tar'] },
});

describe('npm audit gate', () => {
  it('passes when every development advisory is reviewed and current', () => {
    const d = evaluateAudit({
      production: report(),
      full,
      allowlist: { entries: [entry()] },
      today: '2026-12-22',
    });
    expect(d).toMatchObject({ ok: true, failures: [], warnings: [], accepted: 1 });
  });

  it('fails on any production advisory, even if it is allow-listed', () => {
    const production = report({ tar: { severity: 'low', via: [advisory(TAR_A, 'low')] } });
    const d = evaluateAudit({
      production,
      full,
      allowlist: { entries: [entry()] },
      today: '2026-12-22',
    });
    expect(d.ok).toBe(false);
    expect(d.failures.join('\n')).toMatch(/production dependency tar/);
  });

  it('fails on a new advisory in an allow-listed package', () => {
    const d = evaluateAudit({
      production: report(),
      full: report({ tar: { severity: 'high', via: [advisory(TAR_A), advisory(TAR_B)] } }),
      allowlist: { entries: [entry()] },
      today: '2026-12-22',
    });
    expect(d.ok).toBe(false);
    expect(d.failures).toEqual([expect.stringContaining(`unreviewed advisory in tar: ${TAR_B}`)]);
  });

  it('fails once an acceptance has expired', () => {
    const d = evaluateAudit({
      production: report(),
      full,
      allowlist: { entries: [entry()] },
      today: '2027-04-01',
    });
    expect(d.ok).toBe(false);
    expect(d.failures.join('\n')).toMatch(/expired on 2027-03-31/);
  });

  it('only warns about an entry that is no longer needed', () => {
    const d = evaluateAudit({
      production: report(),
      full: report(),
      allowlist: { entries: [entry()] },
      today: '2026-12-22',
    });
    expect(d.ok).toBe(true);
    expect(d.warnings).toEqual([expect.stringContaining('no longer reported')]);
  });

  it('rejects malformed or open-ended acceptances', () => {
    expect(allowlistProblems({ entries: [entry({ advisories: [] })] })).toEqual([
      expect.stringContaining('no advisories listed'),
    ]);
    expect(allowlistProblems({ entries: [entry({ mitigation: '' })] })).toEqual([
      expect.stringContaining('missing mitigation'),
    ]);
    expect(allowlistProblems({ entries: [entry({ expires: '2028-12-22' })] })).toEqual([
      expect.stringContaining(`more than ${MAX_ACCEPTANCE_DAYS} days`),
    ]);
    expect(allowlistProblems({ entries: [entry({ advisories: ['CVE-2026-1'] })] })).toEqual([
      expect.stringContaining('invalid id'),
    ]);
    expect(allowlistProblems({})).toEqual(['allow-list has no entries array']);
    const d = evaluateAudit({
      production: report(),
      full,
      allowlist: { entries: [entry({ reason: '' })] },
      today: '2026-12-22',
    });
    expect(d.ok).toBe(false);
  });

  it('fails closed on an unreadable report', () => {
    expect(() => advisoriesOf({ error: { code: 'ENOTFOUND' } })).toThrow('unreadable');
    expect(() => advisoriesOf(null)).toThrow('unreadable');
    expect(() =>
      evaluateAudit({
        production: { error: {} },
        full,
        allowlist: { entries: [] },
        today: '2026-12-22',
      }),
    ).toThrow();
  });

  it('keeps the checked-in allow-list well formed and development-only by policy', () => {
    const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'));
    expect(allowlistProblems(allowlist)).toEqual([]);
    for (const e of allowlist.entries) expect(e.introducedBy).toMatch(/electron-builder/);
  });
});
