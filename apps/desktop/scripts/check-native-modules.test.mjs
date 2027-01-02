import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  afterPack,
  binaryTargets,
  nativeModuleProblems,
  requiredModules,
} from './check-native-modules.mjs';

const TARGETS = ['win32-x64', 'darwin-x64', 'darwin-arm64', 'linux-x64'];
const MACH = { x64: 0x01000007, arm64: 0x0100000c };

/** The first bytes of a binary for a target. */
function header(target) {
  const [platform, arch] = target.split('-');
  const bytes = Buffer.alloc(256);
  if (platform === 'darwin') {
    bytes.writeUInt32BE(0xcffaedfe, 0);
    bytes.writeUInt32LE(MACH[arch], 4);
  } else if (platform === 'win32') {
    bytes.write('MZ', 0);
    bytes.writeUInt32LE(0x80, 0x3c);
    bytes.write('PE\0\0', 0x80);
    bytes.writeUInt16LE(arch === 'x64' ? 0x8664 : 0xaa64, 0x84);
  } else {
    bytes.writeUInt32BE(0x7f454c46, 0);
    bytes.writeUInt16BE(0x0201, 4);
    bytes.writeUInt16LE(arch === 'x64' ? 62 : 183, 18);
  }
  return bytes;
}

function universal(...cpus) {
  const bytes = Buffer.alloc(256);
  bytes.writeUInt32BE(0xcafebabe, 0);
  bytes.writeUInt32BE(cpus.length, 4);
  cpus.forEach((cpu, i) => bytes.writeUInt32BE(cpu, 8 + i * 20));
  return bytes;
}

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'dcm-native-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function put(resources, module, bytes) {
  const file = join(resources, 'app.asar.unpacked', module);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

/** A package as electron-builder leaves it: every database binary, one Argon2 binary. */
function packaged(installedFor, resources = dir) {
  for (const target of TARGETS) put(resources, requiredModules(target)[0], header(target));
  put(resources, requiredModules(installedFor)[1], header(installedFor));
}

describe('binaryTargets', () => {
  it.each([...TARGETS, 'win32-arm64', 'linux-arm64'])('recognises %s', (target) => {
    expect(binaryTargets(header(target))).toEqual([target]);
  });

  it('lists every processor of a universal macOS binary', () => {
    expect(binaryTargets(universal(MACH.x64, MACH.arm64))).toEqual(['darwin-x64', 'darwin-arm64']);
  });

  it('recognises nothing in other, unknown or cut files', () => {
    expect(binaryTargets(Buffer.alloc(0))).toEqual([]);
    expect(binaryTargets(Buffer.from('not a binary at all'))).toEqual([]);
    for (const target of TARGETS) expect(binaryTargets(header(target).subarray(0, 5))).toEqual([]);
    expect(binaryTargets(universal(7))).toEqual([]);
    // 32-bit ELF, and a DOS program without a PE header.
    const elf32 = header('linux-x64');
    elf32[4] = 1;
    expect(binaryTargets(elf32)).toEqual([]);
    const dos = header('win32-x64');
    dos.fill(0, 0x80);
    expect(binaryTargets(dos)).toEqual([]);
  });

  it('reads the real database binaries', () => {
    const entry = fileURLToPath(import.meta.resolve('better-sqlite3-multiple-ciphers'));
    const prebuilds = join(dirname(entry), '..', 'prebuilds');
    for (const target of TARGETS)
      expect(binaryTargets(readFileSync(join(prebuilds, `${target}.node`)))).toEqual([target]);
  });
});

describe('nativeModuleProblems', () => {
  it.each(TARGETS)('accepts a %s package built on its own platform', (target) => {
    packaged(target);
    expect(nativeModuleProblems(dir, target)).toEqual([]);
  });

  it('refuses the Intel package made on an Apple silicon Mac (T2.31)', () => {
    packaged('darwin-arm64');
    expect(nativeModuleProblems(dir, 'darwin-x64')).toEqual([
      'node_modules/@node-rs/argon2-darwin-x64/argon2.darwin-x64.node is missing',
    ]);
  });

  it('refuses a binary for another processor under the right name', () => {
    packaged('darwin-x64');
    put(dir, requiredModules('darwin-x64')[1], header('darwin-arm64'));
    put(dir, requiredModules('darwin-x64')[0], Buffer.alloc(0));
    expect(nativeModuleProblems(dir, 'darwin-x64')).toEqual([
      'node_modules/better-sqlite3-multiple-ciphers/prebuilds/darwin-x64.node is for an unknown platform',
      'node_modules/@node-rs/argon2-darwin-x64/argon2.darwin-x64.node is for darwin-arm64',
    ]);
  });

  it('refuses a native module it does not know', () => {
    packaged('win32-x64');
    put(dir, 'node_modules/new-driver/build/driver.node', header('win32-x64'));
    expect(nativeModuleProblems(dir, 'win32-x64')).toEqual([
      'node_modules/new-driver/build/driver.node is not covered by scripts/check-native-modules.mjs',
    ]);
  });

  it('refuses an unsupported target and a package without unpacked modules', () => {
    expect(nativeModuleProblems(dir, 'darwin-universal')).toEqual([
      'darwin-universal is not a supported target',
    ]);
    expect(nativeModuleProblems(dir, 'constructor')).toHaveLength(1);
    expect(nativeModuleProblems(dir, 'win32-x64')[0]).toMatch(/does not exist$/);
  });
});

describe('afterPack', () => {
  // electron-builder's numbers for x64 and arm64.
  const context = (electronPlatformName, arch) => ({
    electronPlatformName,
    arch,
    appOutDir: dir,
    packager: { appInfo: { productFilename: 'Some App' } },
  });

  it('finds the modules inside a macOS bundle and stops the build on a problem', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    packaged('darwin-arm64', join(dir, 'Some App.app', 'Contents', 'Resources'));
    await expect(afterPack(context('darwin', 3))).resolves.toBeUndefined();
    await expect(afterPack(context('darwin', 1))).rejects.toThrow(/argon2-darwin-x64.* is missing/);
  });

  it('finds the modules of a Windows package', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    packaged('win32-x64', join(dir, 'resources'));
    await expect(afterPack(context('win32', 1))).resolves.toBeUndefined();
  });

  it('is run by every build, and no build packages two processors at once', () => {
    const config = readFileSync(join(import.meta.dirname, '../electron-builder.yml'), 'utf8');
    expect(config).toMatch(/^afterPack: \.\/scripts\/check-native-modules\.mjs$/m);
    expect(config).not.toMatch(/arch: \[[^\]]*,/);
  });
});
