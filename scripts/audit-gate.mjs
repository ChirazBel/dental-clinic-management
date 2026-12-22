#!/usr/bin/env node
/**
 * npm audit gate for CI (T2.13; review findings H3 and M2).
 *
 * - Shipped code: any advisory, of any severity, fails and can never be allow-listed. Shipped
 *   means what npm calls production (`npm audit --omit=dev`) and also what the application
 *   bundles or runs although npm lists it as a development dependency (Electron, React, ...):
 *   every workspace's dependencies and the packages of .github/shipped-packages.json, with
 *   everything they depend on, resolved in package-lock.json (scripts/dependency-graph.mjs).
 * - Build and development tools: an advisory fails unless .github/audit-allowlist.json names that
 *   exact advisory for that package, with a reason, a mitigation, a review date, an expiry that
 *   has not passed, and the direct dependencies it is reached through (`dependencyRoots`, e.g.
 *   `apps/desktop:electron-builder`): reached through any other one, it fails again for review.
 *   An expired or malformed entry fails.
 * - An entry whose advisory is no longer reported is only a warning, so that a dependency update
 *   that fixes it is never blocked; remove the entry in the same change.
 *
 * Fails closed: if npm audit cannot run or its output cannot be read, the gate fails.
 * Usage: node scripts/audit-gate.mjs
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGraph } from './dependency-graph.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ALLOWLIST_PATH = join(ROOT, '.github', 'audit-allowlist.json');
export const SHIPPED_PATH = join(ROOT, '.github', 'shipped-packages.json');
export const LOCKFILE_PATH = join(ROOT, 'package-lock.json');
/** An acceptance must be reviewed again at least this often. */
export const MAX_ACCEPTANCE_DAYS = 183;

const GHSA = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROOT_SPEC = /^[^:\s]+:[^:\s]+$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The advisories an `npm audit --json` report lists, as {package, id, severity, title}. Entries
 * that are only affected through another package ("via" strings) carry no advisory of their own.
 */
export function advisoriesOf(report) {
  if (!report || typeof report !== 'object' || report.error || !report.vulnerabilities) {
    throw new Error('unreadable npm audit report');
  }
  const found = [];
  for (const [name, vulnerability] of Object.entries(report.vulnerabilities)) {
    for (const via of vulnerability.via ?? []) {
      if (typeof via !== 'object' || via === null) continue;
      const id = typeof via.url === 'string' ? via.url.split('/').pop() : null;
      found.push({
        package: name,
        id: id && GHSA.test(id) ? id : `source-${via.source}`,
        severity: via.severity ?? vulnerability.severity,
        title: via.title ?? '',
      });
    }
  }
  return found;
}

/**
 * Problems in the allow-list itself; an empty array when it is well formed. `shippedNames`: the
 * packages declared as shipped (shipped-packages.json and workspace dependencies), which can
 * never be listed.
 */
export function allowlistProblems(allowlist, shippedNames = new Set()) {
  const problems = [];
  if (!allowlist || !Array.isArray(allowlist.entries)) return ['allow-list has no entries array'];
  const seen = new Set();
  for (const [i, entry] of allowlist.entries.entries()) {
    const where = `entry ${i + 1} (${entry?.package ?? '?'})`;
    for (const field of ['package', 'introducedBy', 'reason', 'mitigation']) {
      if (typeof entry?.[field] !== 'string' || entry[field].trim().length < 3) {
        problems.push(`${where}: missing ${field}`);
      }
    }
    if (typeof entry?.package === 'string' && shippedNames.has(entry.package)) {
      problems.push(`${where}: ${entry.package} ships with the application and cannot be accepted`);
    }
    if (
      !Array.isArray(entry?.dependencyRoots) ||
      entry.dependencyRoots.length === 0 ||
      !entry.dependencyRoots.every((r) => typeof r === 'string' && ROOT_SPEC.test(r))
    ) {
      problems.push(
        `${where}: dependencyRoots must list the <workspace>:<dependency> it comes from`,
      );
    }
    if (!Array.isArray(entry?.advisories) || entry.advisories.length === 0) {
      problems.push(`${where}: no advisories listed (a package cannot be accepted as a whole)`);
    } else {
      for (const id of entry.advisories) {
        if (typeof id !== 'string' || !GHSA.test(id)) problems.push(`${where}: invalid id ${id}`);
        const key = `${entry.package}:${id}`;
        if (seen.has(key)) problems.push(`${where}: ${id} listed twice`);
        seen.add(key);
      }
    }
    const reviewed = DATE.test(entry?.reviewed ?? '') ? Date.parse(entry.reviewed) : NaN;
    const expires = DATE.test(entry?.expires ?? '') ? Date.parse(entry.expires) : NaN;
    if (Number.isNaN(reviewed)) problems.push(`${where}: invalid reviewed date`);
    if (Number.isNaN(expires)) problems.push(`${where}: invalid expires date`);
    if (!Number.isNaN(reviewed) && !Number.isNaN(expires)) {
      if (expires <= reviewed) problems.push(`${where}: expires before it was reviewed`);
      if (expires - reviewed > MAX_ACCEPTANCE_DAYS * DAY_MS) {
        problems.push(`${where}: accepted for more than ${MAX_ACCEPTANCE_DAYS} days`);
      }
    }
  }
  return problems;
}

/** Names declared as shipped: shipped-packages.json and every workspace's dependencies. */
export function declaredShippedNames(lockfile, shipped) {
  const names = new Set([...(shipped?.runtime ?? []), ...(shipped?.bundled ?? [])]);
  for (const [location, entry] of Object.entries(lockfile?.packages ?? {})) {
    if (location === '' || location.includes('node_modules/')) continue;
    for (const name of Object.keys(entry?.dependencies ?? {})) names.add(name);
  }
  return names;
}

/**
 * The gate's decision from the production report (`npm audit --omit=dev --json`), the full
 * report (`npm audit --json`), the allow-list, package-lock.json and the shipped-package list, on
 * `today` (YYYY-MM-DD).
 */
export function evaluateAudit({ production, full, allowlist, today, lockfile, shipped }) {
  const failures = [];
  const warnings = [];
  if (!shipped || !Array.isArray(shipped.runtime) || !Array.isArray(shipped.bundled)) {
    throw new Error('unreadable shipped-packages.json');
  }
  const graph = createGraph(lockfile);
  const shippedLocations = graph.shippedLocations(shipped);
  const roots = graph.dependencyRoots();

  for (const a of advisoriesOf(production)) {
    failures.push(`production dependency ${a.package}: ${a.id} (${a.severity}) ${a.title}`);
  }

  const shippedNames = declaredShippedNames(lockfile, shipped);
  failures.push(...allowlistProblems(allowlist, shippedNames).map((p) => `allow-list: ${p}`));
  const entries = Array.isArray(allowlist?.entries) ? allowlist.entries : [];
  const productionPackages = new Set(Object.keys(production.vulnerabilities));

  const reported = advisoriesOf(full);
  const used = new Set();
  for (const a of reported) {
    if (productionPackages.has(a.package)) continue; // already a failure above
    const nodes = full.vulnerabilities[a.package]?.nodes;
    if (!Array.isArray(nodes) || nodes.length === 0) {
      failures.push(`${a.package} ${a.id}: npm reported no installed location, cannot be checked`);
      continue;
    }
    const shippedNodes = nodes.filter((n) => shippedLocations.has(n));
    if (shippedNodes.length > 0) {
      failures.push(
        `shipped package ${a.package} (${shippedNodes.join(', ')}): ${a.id} (${a.severity}) ` +
          `${a.title} — code that ships with the application cannot be allow-listed`,
      );
      continue;
    }
    const entry = entries.find(
      (e) => e.package === a.package && Array.isArray(e.advisories) && e.advisories.includes(a.id),
    );
    if (!entry) {
      failures.push(`unreviewed advisory in ${a.package}: ${a.id} (${a.severity}) ${a.title}`);
      continue;
    }
    used.add(`${a.package}:${a.id}`);
    const allowed = new Set(Array.isArray(entry.dependencyRoots) ? entry.dependencyRoots : []);
    const through = new Set(nodes.flatMap((n) => [...(roots.get(n) ?? ['<not in lockfile>'])]));
    const unexpected = [...through].filter((r) => !allowed.has(r)).sort();
    if (unexpected.length > 0) {
      failures.push(
        `${a.package} ${a.id} is now also reached through ${unexpected.join(', ')}: ` +
          'that path was not reviewed',
      );
    }
    if (typeof entry.expires === 'string' && entry.expires < today) {
      failures.push(`acceptance of ${a.package} ${a.id} expired on ${entry.expires}: review again`);
    }
  }

  for (const entry of entries) {
    for (const id of Array.isArray(entry.advisories) ? entry.advisories : []) {
      if (!used.has(`${entry.package}:${id}`)) {
        warnings.push(
          `${entry.package} ${id} is no longer reported: remove it from the allow-list`,
        );
      }
    }
  }
  return { ok: failures.length === 0, failures, warnings, accepted: used.size };
}

function runAudit(args) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm, ['audit', '--json', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
  });
  // npm audit exits non-zero when it finds advisories: the JSON body decides, not the code.
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`npm audit ${args.join(' ')} produced no readable report`);
  }
}

function main() {
  const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8'));
  const today = new Date().toISOString().slice(0, 10);
  const decision = evaluateAudit({
    production: runAudit(['--omit=dev']),
    full: runAudit([]),
    allowlist,
    today,
    lockfile: JSON.parse(readFileSync(LOCKFILE_PATH, 'utf8')),
    shipped: JSON.parse(readFileSync(SHIPPED_PATH, 'utf8')),
  });
  for (const w of decision.warnings) console.warn(`warning: ${w}`);
  if (!decision.ok) {
    for (const f of decision.failures) console.error(`error: ${f}`);
    console.error('npm audit gate failed. See .github/audit-allowlist.json for the policy.');
    process.exit(1);
  }
  console.log(
    `npm audit gate passed: no advisory in shipped code; ${decision.accepted} reviewed ` +
      'build-tool advisories accepted, through their reviewed paths, until their expiry.',
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    main();
  } catch (error) {
    console.error(`npm audit gate failed: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
