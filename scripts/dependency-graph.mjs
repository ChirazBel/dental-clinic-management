/**
 * The installed dependency graph, read from package-lock.json (lockfile v3), for the npm audit
 * gate (T2.13, review findings H3 and M2).
 *
 * npm's own production/development split (`npm audit --omit=dev`) says nothing about what an
 * Electron application ships: Vite bundles React, the router and the icons into the renderer
 * although they are development dependencies, and Electron itself is the runtime. This module
 * resolves package locations the way Node does, so the gate can tell:
 *
 * - which installed packages are shipped (`shippedLocations`): the closure of every workspace's
 *   `dependencies` and of the bundled packages listed in .github/shipped-packages.json, plus the
 *   runtime packages themselves (Electron: the binary ships, its install-time downloader does
 *   not);
 * - through which direct dependencies an installed package is reached (`dependencyRoots`), as
 *   `<workspace>:<dependency>` (`.` is the repository root), so that an accepted advisory reached
 *   through a new path fails.
 */

const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies'];

/** The directory a location's own `node_modules` hangs from, one level up. */
function parentOf(location) {
  const i = location.lastIndexOf('/node_modules/');
  if (i >= 0) return location.slice(0, i);
  return ''; // node_modules/x, or a workspace such as apps/desktop: next is the root.
}

export function createGraph(lockfile) {
  const packages = lockfile?.packages;
  if (!packages || typeof packages !== 'object' || !packages['']) {
    throw new Error('unreadable package-lock.json (lockfile v2 or v3 expected)');
  }
  const follow = (location) => {
    const entry = packages[location];
    return entry?.link && typeof entry.resolved === 'string' ? entry.resolved : location;
  };

  /** Where `name`, required from `from`, is installed (Node's lookup), or null. */
  function resolve(from, name) {
    let dir = from;
    for (;;) {
      const candidate = `${dir ? `${dir}/` : ''}node_modules/${name}`;
      if (packages[candidate]) return follow(candidate);
      if (dir === '') return null;
      dir = parentOf(dir);
    }
  }

  function closure(starts) {
    const seen = new Set();
    const queue = [...starts];
    while (queue.length > 0) {
      const location = queue.pop();
      if (location === null || seen.has(location)) continue;
      seen.add(location);
      const entry = packages[location] ?? {};
      for (const field of DEPENDENCY_FIELDS) {
        for (const name of Object.keys(entry[field] ?? {})) {
          const target = resolve(location, name);
          if (target !== null) queue.push(target);
        }
      }
    }
    return seen;
  }

  const workspaces = Object.keys(packages).filter(
    (location) => location === '' || !location.includes('node_modules/'),
  );

  /** Locations whose code ends up in the application. */
  function shippedLocations({ bundled = [], runtime = [] }) {
    const starts = [];
    for (const workspace of workspaces) {
      if (workspace === '') continue;
      for (const name of Object.keys(packages[workspace]?.dependencies ?? {})) {
        starts.push(resolve(workspace, name));
      }
    }
    for (const spec of bundled) starts.push(resolveSpec(spec));
    const shipped = closure(starts);
    for (const spec of runtime) {
      const location = resolveSpec(spec);
      if (location !== null) shipped.add(location);
    }
    return shipped;
  }

  /** `name` (from the desktop application) or `workspace:name`. */
  function resolveSpec(spec) {
    const i = spec.indexOf(':');
    return i < 0 ? resolve('apps/desktop', spec) : resolve(spec.slice(0, i), spec.slice(i + 1));
  }

  /** For each installed location, the direct dependencies it is reached through. */
  function dependencyRoots() {
    const roots = new Map();
    for (const workspace of workspaces) {
      const entry = packages[workspace] ?? {};
      for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
        for (const name of Object.keys(entry[field] ?? {})) {
          const root = `${workspace === '' ? '.' : workspace}:${name}`;
          for (const location of closure([resolve(workspace, name)])) {
            if (!roots.has(location)) roots.set(location, new Set());
            roots.get(location).add(root);
          }
        }
      }
    }
    return roots;
  }

  return { resolve, closure, shippedLocations, dependencyRoots, workspaces };
}

/** Package name of an installed location (`node_modules/@scope/name` → `@scope/name`). */
export function packageNameOf(location) {
  const i = location.lastIndexOf('node_modules/');
  return i < 0 ? location : location.slice(i + 'node_modules/'.length);
}
