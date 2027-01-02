# macOS on Intel (x64) and Apple silicon (arm64) — T2.31

Status: **fixed**. Each package is built, checked and launched on a machine of its own processor.
One manual step remains before the first release: installing the signed DMG on real Macs (§3,
tracked in T9.3).

## 1. The issue

The release workflow built both macOS installers in one job on `macos-latest`, which is an
**arm64** runner. Native modules are taken from `node_modules` as installed on that runner
(`npmRebuild: false`):

| Native module | How it ships binaries | x64 package built on arm64 |
|---|---|---|
| `better-sqlite3-multiple-ciphers` (encrypted database) | One package with binaries for every platform (`prebuilds/darwin-x64.node`, `darwin-arm64.node`, `win32-x64.node`, …); the right one is chosen at run time | Worked |
| `@node-rs/argon2` (password hashing, recovery-code key derivation) | One optional dependency per platform (`@node-rs/argon2-darwin-x64`, `-darwin-arm64`, `-win32-x64-msvc`, …). npm installs **only the one matching the installing machine** | **Broken**: only `argon2-darwin-arm64` was present |

`@node-rs/argon2` is imported when the main process starts, so the Intel build would have failed
at startup on every Intel Mac, before any login. No installer had been released.

## 2. What was done

1. **One release job per processor** (`.github/workflows/release.yml`): `macos-latest` for arm64
   and `macos-26-intel` for x64, each with its own `npm ci`. `electron-builder.yml` no longer
   lists two processors for macOS; the job passes `--arm64` or `--x64`.
2. **Native-module check** (`apps/desktop/scripts/check-native-modules.mjs`), called by
   electron-builder after it has assembled the application and before it writes an installer. It
   therefore covers CI, releases and local builds. It stops the build when:
   - the database or Argon2 binary for the target is missing;
   - one of them is for another platform or processor (read from the file's own header);
   - the application contains a native module the check does not know;
   - the target is not one the application supports.
3. **CI launches the Intel package** (`ci.yml`, "Package and launch (macos-26-intel)") with the
   same tests as the other systems.
4. The installers are named after their processor: `…-x64.dmg` and `…-arm64.dmg`.

A universal (two-processor) package was rejected: it doubles the download and needs both sets of
native modules on one machine.

## 3. Tests

| Test | Apple silicon | Intel |
|---|---|---|
| Native-module check | every CI run, every release | every CI run, every release |
| Packaged app launched: Keychain, encrypted database, Argon2id known-answer test, backup worker, restart, recovery screen (`smoke-packaged.mjs`) | every CI run, every release | every CI run, every release |
| Hostile command lines refused (`smoke-launch-guard.mjs`) | every CI run | every CI run |
| Unit and end-to-end tests | every CI run, every release | every release |
| Install the signed DMG on a real Mac: setup, login, lock and unlock, restart | before the first release (T9.3) | before the first release (T9.3) |

The Argon2id test vector was produced with the production parameters (m = 64 MiB, t = 3, p = 1)
and cross-checked against the reference implementation, so it proves that the binary computes
correct hashes on that processor.

If the clinic's computers (Q-B3) include no Intel Mac, the x64 package and its jobs can be dropped.

## 4. When GitHub retires its Intel runners

GitHub removes its Intel macOS images over time. When `macos-26-intel` goes, first check the
[list of images](https://github.com/actions/runner-images) for a newer Intel label. If there is none:

- use a self-hosted Intel Mac; or
- build the x64 package on an Apple silicon runner after
  `npm install --no-save --os=darwin --cpu=x64 @node-rs/argon2-darwin-x64@<version in package-lock.json>`,
  and launch it there under Rosetta 2. The native-module check still applies, but nothing then
  tests the package on an Intel processor; or
- stop supporting Intel Macs (a decision for the clinic).
