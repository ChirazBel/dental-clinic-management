import { readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  advisoriesOf,
  ALLOWLIST_PATH,
  allowlistProblems,
  declaredShippedNames,
  evaluateAudit as evaluate,
  LOCKFILE_PATH,
  MAX_ACCEPTANCE_DAYS,
  SHIPPED_PATH,
} from './audit-gate.mjs';

/**
 * A small installed tree: the desktop app ships kysely (dependency), React (bundled, with its own
 * dependency) and Electron (runtime: its install-time downloader does not ship), and builds with
 * electron-builder, which brings tar.
 */
const LOCKFILE = {
  lockfileVersion: 3,
  packages: {
    '': { name: 'root', workspaces: ['apps/*'], devDependencies: { vitest: '1' } },
    'apps/desktop': {
      name: '@dcm/desktop',
      dependencies: { kysely: '1' },
      devDependencies: { electron: '1', 'electron-builder': '1', react: '1', 'test-tool': '1' },
    },
    'node_modules/@dcm/desktop': { link: true, resolved: 'apps/desktop' },
    'node_modules/kysely': {},
    'node_modules/react': { dependencies: { 'loose-envify': '1' } },
    'node_modules/loose-envify': {},
    'node_modules/electron': { dependencies: { '@electron/get': '1' } },
    'node_modules/@electron/get': {},
    'node_modules/electron-builder': { dependencies: { 'app-builder-lib': '1' } },
    'node_modules/app-builder-lib': { dependencies: { tar: '1' } },
    'node_modules/tar': {},
    'node_modules/test-tool': {},
    'node_modules/vitest': {},
  },
};
const SHIPPED = { runtime: ['electron'], bundled: ['react'] };
const evaluateAudit = (input) => evaluate({ lockfile: LOCKFILE, shipped: SHIPPED, ...input });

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
  dependencyRoots: ['apps/desktop:electron-builder'],
  reviewed: '2026-12-22',
  expires: '2027-03-31',
  ...overrides,
});
const tarVulnerability = (via = [advisory(TAR_A)]) => ({
  severity: 'high',
  via,
  nodes: ['node_modules/tar'],
});
const full = report({
  tar: tarVulnerability(),
  'app-builder-lib': { severity: 'high', via: ['tar'], nodes: ['node_modules/app-builder-lib'] },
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
      full: report({ tar: tarVulnerability([advisory(TAR_A), advisory(TAR_B)]) }),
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

  it('accepts an acceptance on its expiry day and refuses it the day after', () => {
    const on = (today) =>
      evaluateAudit({ production: report(), full, allowlist: { entries: [entry()] }, today });
    expect(on('2027-03-31').ok).toBe(true);
    expect(on('2027-04-01').ok).toBe(false);
  });

  // --- Review findings H3 and M2 ---------------------------------------------------------------

  it('fails on an advisory in Electron, the runtime, even if it is allow-listed (H3)', () => {
    const electron = {
      severity: 'high',
      via: [advisory('GHSA-2222-3333-4444')],
      nodes: ['node_modules/electron'],
    };
    const d = evaluateAudit({
      production: report(), // npm calls Electron a development dependency
      full: report({ ...full.vulnerabilities, electron }),
      allowlist: {
        entries: [
          entry(),
          entry({
            package: 'electron',
            advisories: ['GHSA-2222-3333-4444'],
            dependencyRoots: ['apps/desktop:electron'],
          }),
        ],
      },
      today: '2026-12-22',
    });
    expect(d.ok).toBe(false);
    expect(d.failures).toEqual(
      expect.arrayContaining([
        expect.stringContaining('ships with the application and cannot be accepted'),
        expect.stringMatching(/^shipped package electron \(node_modules\/electron\)/),
      ]),
    );
  });

  it('fails on an advisory in a bundled library or anything it depends on (H3)', () => {
    for (const [name, location] of [
      ['react', 'node_modules/react'],
      ['loose-envify', 'node_modules/loose-envify'],
    ]) {
      const d = evaluateAudit({
        production: report(),
        full: report({
          [name]: {
            severity: 'low',
            via: [advisory('GHSA-2222-3333-5555', 'low')],
            nodes: [location],
          },
        }),
        allowlist: {
          entries: [
            entry({
              package: name,
              advisories: ['GHSA-2222-3333-5555'],
              dependencyRoots: ['apps/desktop:react'],
            }),
          ],
        },
        today: '2026-12-22',
      });
      expect(d.ok).toBe(false);
      expect(d.failures.join('\n')).toContain(`shipped package ${name} (${location})`);
    }
  });

  it('does not treat what Electron needs only to install itself as shipped', () => {
    const d = evaluateAudit({
      production: report(),
      full: report({
        '@electron/get': {
          severity: 'moderate',
          via: [advisory('GHSA-2222-3333-6666', 'moderate')],
          nodes: ['node_modules/@electron/get'],
        },
      }),
      allowlist: {
        entries: [
          entry({
            package: '@electron/get',
            advisories: ['GHSA-2222-3333-6666'],
            dependencyRoots: ['apps/desktop:electron'],
          }),
        ],
      },
      today: '2026-12-22',
    });
    expect(d).toMatchObject({ ok: true, accepted: 1 });
  });

  it('fails when an accepted advisory is reached through a new dependency (M2)', () => {
    const lockfile = structuredClone(LOCKFILE);
    lockfile.packages['node_modules/test-tool'] = { dependencies: { tar: '1' } };
    const d = evaluate({
      lockfile,
      shipped: SHIPPED,
      production: report(),
      full,
      allowlist: { entries: [entry()] },
      today: '2026-12-22',
    });
    expect(d.ok).toBe(false);
    expect(d.failures).toEqual([
      expect.stringContaining(
        'tar GHSA-25mm-r35j-6hgm is now also reached through apps/desktop:test-tool',
      ),
    ]);
  });

  it('requires the reviewed dependency paths, and fails closed without the graph (M2)', () => {
    expect(allowlistProblems({ entries: [entry({ dependencyRoots: [] })] })).toEqual([
      expect.stringContaining('dependencyRoots'),
    ]);
    expect(
      allowlistProblems({ entries: [entry({ dependencyRoots: ['electron-builder'] })] }),
    ).toEqual([expect.stringContaining('dependencyRoots')]);
    const d = evaluateAudit({
      production: report(),
      full: report({ tar: { severity: 'high', via: [advisory(TAR_A)] } }), // no `nodes`
      allowlist: { entries: [entry()] },
      today: '2026-12-22',
    });
    expect(d.failures).toEqual([expect.stringContaining('no installed location')]);
    expect(() =>
      evaluate({
        production: report(),
        full,
        allowlist: { entries: [] },
        today: '2026-12-22',
        lockfile: {},
        shipped: SHIPPED,
      }),
    ).toThrow('package-lock.json');
    expect(() =>
      evaluate({
        production: report(),
        full,
        allowlist: { entries: [] },
        today: '2026-12-22',
        lockfile: LOCKFILE,
        shipped: {},
      }),
    ).toThrow('shipped-packages.json');
  });

  // --- The checked-in policy ---------------------------------------------------------------------

  const repoLockfile = JSON.parse(readFileSync(LOCKFILE_PATH, 'utf8'));
  const repoShipped = JSON.parse(readFileSync(SHIPPED_PATH, 'utf8'));

  it('keeps the checked-in allow-list well formed, for build tools only', () => {
    const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'));
    expect(allowlistProblems(allowlist, declaredShippedNames(repoLockfile, repoShipped))).toEqual(
      [],
    );
    for (const e of allowlist.entries) {
      expect(e.introducedBy).toMatch(/electron-builder/);
      expect(e.dependencyRoots).toEqual(['apps/desktop:electron-builder']);
    }
  });

  it('declares every package the application code imports as shipped (H3)', () => {
    const root = join(LOCKFILE_PATH, '..');
    const sources = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
          if (name !== 'test-fixtures') walk(path);
        } else if (/\.(ts|tsx|mts|css)$/.test(name) && !/\.test\.|^test-/.test(name)) {
          sources.push(path);
        }
      }
    };
    walk(join(root, 'apps', 'desktop', 'src'));
    for (const pkg of readdirSync(join(root, 'packages'))) walk(join(root, 'packages', pkg, 'src'));
    expect(sources.length).toBeGreaterThan(50);

    const declared = declaredShippedNames(repoLockfile, repoShipped);
    const builtins = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
    const IMPORT =
      /(?:^|[\s;])(?:import|export)\s+(?!type\b)[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|[\s;])import\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|@import\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/gm;
    const missing = new Set();
    for (const file of sources) {
      for (const m of readFileSync(file, 'utf8').matchAll(IMPORT)) {
        const spec = m.slice(1).find(Boolean);
        if (!spec || spec.startsWith('.') || spec.startsWith('/') || builtins.has(spec)) continue;
        const name = spec.startsWith('@')
          ? spec.split('/').slice(0, 2).join('/')
          : spec.split('/')[0];
        if (name.startsWith('@dcm/') || builtins.has(name)) continue;
        if (!declared.has(name)) missing.add(`${name} (${relative(root, file)})`);
      }
    }
    expect([...missing]).toEqual([]);
  });
});
