/**
 * Refuses to package an application whose native modules cannot load on the computer it is
 * built for (T2.31). electron-builder calls it (`afterPack` in electron-builder.yml) for every
 * package, in CI, in the release workflow and on a developer's machine, before the installer
 * is made.
 *
 * npm installs only the Argon2 binary of the machine it runs on, so an Intel package made on an
 * Apple silicon Mac looks complete and fails when it starts. The check reads the header of each
 * binary the application will load: a file with the right name for another processor fails too.
 *
 * To support another target, or after adding a native dependency, complete the tables below.
 */
import { closeSync, existsSync, openSync, readdirSync, readSync } from 'node:fs';
import { join, sep } from 'node:path';

/** Argon2 package suffix per supported target. The Linux package serves the CI tests only. */
const ARGON2_SUFFIX = {
  'win32-x64': 'win32-x64-msvc',
  'darwin-x64': 'darwin-x64',
  'darwin-arm64': 'darwin-arm64',
  'linux-x64': 'linux-x64-gnu',
};

/** Packages known to hold native binaries; any other one must be added to this check. */
const KNOWN_PACKAGE =
  /^node_modules\/(better-sqlite3-multiple-ciphers|@node-rs\/argon2-[a-z0-9-]+)\//;

/** Binaries the application loads on a target, relative to the unpacked archive. */
export function requiredModules(target) {
  const suffix = Object.hasOwn(ARGON2_SUFFIX, target) ? ARGON2_SUFFIX[target] : undefined;
  if (!suffix) return undefined;
  return [
    `node_modules/better-sqlite3-multiple-ciphers/prebuilds/${target}.node`,
    `node_modules/@node-rs/argon2-${suffix}/argon2.${suffix}.node`,
  ];
}

const MACH_CPU = { 0x01000007: 'x64', 0x0100000c: 'arm64' };
const PE_MACHINE = { 0x8664: 'x64', 0xaa64: 'arm64' };
const ELF_MACHINE = { 62: 'x64', 183: 'arm64' };

/**
 * Targets a binary runs on (`darwin-x64`, …) from its Mach-O, PE or ELF header; empty when it is
 * none of these, is cut short, or is for a processor the application does not know.
 */
export function binaryTargets(header) {
  const known = (platform, arch) => (arch ? [`${platform}-${arch}`] : []);
  try {
    const magic = header.readUInt32BE(0);
    // Mach-O, 64-bit, little-endian.
    if (magic === 0xcffaedfe) return known('darwin', MACH_CPU[header.readUInt32LE(4)]);
    // Mach-O universal file: one 20-byte entry per processor.
    if (magic === 0xcafebabe) {
      const targets = [];
      for (let i = 0; i < header.readUInt32BE(4); i++)
        targets.push(...known('darwin', MACH_CPU[header.readUInt32BE(8 + i * 20)]));
      return targets;
    }
    // ELF, 64-bit, little-endian.
    if (magic === 0x7f454c46)
      return header.readUInt16BE(4) === 0x0201
        ? known('linux', ELF_MACHINE[header.readUInt16LE(18)])
        : [];
    // PE: "MZ", then the offset of the "PE\0\0" header.
    if (header.readUInt16BE(0) === 0x4d5a) {
      const offset = header.readUInt32LE(0x3c);
      if (header.readUInt32BE(offset) !== 0x50450000) return [];
      return known('win32', PE_MACHINE[header.readUInt16LE(offset + 4)]);
    }
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
  }
  return [];
}

function readHeader(file) {
  const buffer = Buffer.alloc(4096);
  const fd = openSync(file, 'r');
  try {
    return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0));
  } finally {
    closeSync(fd);
  }
}

/** Reasons why the packaged application in `resourcesDir` cannot run on `target` (none: []). */
export function nativeModuleProblems(resourcesDir, target) {
  const required = requiredModules(target);
  if (!required) return [`${target} is not a supported target`];
  const root = join(resourcesDir, 'app.asar.unpacked');
  if (!existsSync(root)) return [`${root} does not exist`];
  const problems = [];
  for (const module of required) {
    const file = join(root, module);
    if (!existsSync(file)) {
      problems.push(`${module} is missing`);
      continue;
    }
    const targets = binaryTargets(readHeader(file));
    if (!targets.includes(target))
      problems.push(`${module} is for ${targets.join(', ') || 'an unknown platform'}`);
  }
  for (const entry of readdirSync(root, { recursive: true })) {
    const module = entry.split(sep).join('/');
    if (module.endsWith('.node') && !KNOWN_PACKAGE.test(module))
      problems.push(`${module} is not covered by scripts/check-native-modules.mjs`);
  }
  return problems;
}

/** electron-builder hook. An error here stops the build before any installer is written. */
export async function afterPack(context) {
  const { Arch } = await import('electron-builder');
  const target = `${context.electronPlatformName}-${Arch[context.arch]}`;
  const resourcesDir =
    context.electronPlatformName === 'darwin'
      ? join(
          context.appOutDir,
          `${context.packager.appInfo.productFilename}.app`,
          'Contents',
          'Resources',
        )
      : join(context.appOutDir, 'resources');
  const problems = nativeModuleProblems(resourcesDir, target);
  if (problems.length > 0)
    throw new Error(
      `The ${target} package cannot run on that computer:\n- ${problems.join('\n- ')}\n` +
        'Build each package on a machine of its own platform and processor, after `npm ci` ' +
        '(docs/MACOS_INTEL.md).',
    );
  console.log(`  • native modules checked for ${target}`);
}
