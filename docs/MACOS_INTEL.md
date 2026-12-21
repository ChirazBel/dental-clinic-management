# macOS on Intel (x64) and Apple silicon (arm64) — T2.31

Status: **open, P0, blocks any release** (it does not affect development, CI, or merging PR 2a:
no installer has been released). Last reviewed 2026-12-21.

## 1. The issue

The release workflow (`.github/workflows/release.yml`) builds both macOS DMGs (`x64` and `arm64`,
`electron-builder.yml` → `mac.target.arch`) in one job on `macos-latest`, which is an **arm64**
runner. Native modules are taken from `node_modules` as installed on that runner
(`npmRebuild: false`):

| Native module | How it ships binaries | x64 DMG built on arm64 |
|---|---|---|
| `better-sqlite3-multiple-ciphers` (encrypted database) | One package containing N-API prebuilds for every platform (`prebuilds/darwin-x64.node`, `darwin-arm64.node`, `win32-x64.node`, …); the loader picks the right one at run time | **Works**: both macOS binaries are in the package |
| `@node-rs/argon2` (password hashing, recovery-code key derivation) | One optional dependency per platform (`@node-rs/argon2-darwin-x64`, `-darwin-arm64`, `-win32-x64-msvc`, …). npm installs **only the one matching the installing machine** | **Broken**: only `argon2-darwin-arm64` is present |

`@node-rs/argon2` is imported when the main process starts, so the Intel build would fail at
startup on every Intel Mac (`startup_failed` in the diagnostic log), before any login is
possible. No data is at risk (the app does not open), but the installer is unusable.

The arm64 DMG and the Windows installer are not affected: they are built on a runner of the same
platform and architecture, and the CI packaged-app test verifies them (§4).

## 2. Proposed solution

**Build and test each architecture on a native runner** (recommended):

1. Split the macOS release job into two matrix entries:
   - `arm64`: `macos-latest` (Apple silicon), `electron-builder --mac --arm64`;
   - `x64`: an Intel runner image (`macos-15-intel` at the time of writing; check the runner
     image list when implementing, as GitHub retires Intel images), `electron-builder --mac --x64`.
   `npm ci` on each runner installs exactly the Argon2 binary for that architecture.
2. Remove `x64, arm64` from the single target in `electron-builder.yml`; pass `--x64`/`--arm64`
   per job instead, so a job can never package an architecture it did not install for.
3. Add a **native-module check** (`scripts/check-native-modules.mjs`, run after packaging in CI and
   in the release workflow) that, for each packaged app:
   - lists every `*.node` file under `Contents/Resources/app.asar.unpacked`;
   - requires the Argon2 binary for the target architecture
     (`@node-rs/argon2-darwin-<arch>/argon2.darwin-<arch>.node`, `…win32-x64-msvc…`);
   - checks the architecture of each binary that the app will load (`lipo -archs` on macOS,
     PE machine field on Windows) matches the target, so a wrong-architecture binary fails the
     build instead of failing on a clinic computer.

Alternative, if no Intel runner is available: keep one arm64 job and install the x64 binary
explicitly before packaging the x64 DMG
(`npm install --no-save --os=darwin --cpu=x64 @node-rs/argon2-darwin-x64@<version from package-lock>`).
This fixes packaging but cannot test the result on Intel hardware, so step 3 and §3.3 become
mandatory. A universal (fat) binary is not recommended: it doubles the download and complicates
the native-module check.

## 3. Test strategy (both architectures)

1. **Static check (every CI run that packages, and every release):** the native-module check of
   §2.3 on the arm64 and x64 apps.
2. **Native launch test per architecture:** `scripts/smoke-packaged.mjs` on the arm64 runner
   (already in CI) and on the Intel runner for the x64 app. Since this verification pass the smoke
   test also waits for the startup **Argon2id known-answer self-test** (`password_hashing_ready`
   in the diagnostic log, with `platform` = `darwin-x64` or `darwin-arm64`). The test vector was
   produced with the production parameters (m = 64 MiB, t = 3, p = 1) and cross-checked
   against the reference implementation (libargon2 via argon2-cffi). So the test proves that
   the binary loads, allocates its memory and computes correct hashes on that CPU, without any
   test-only code in the app.
3. **Rosetta check (only if no Intel runner):** launch the x64 app on the arm64 runner under
   Rosetta 2 (`arch -x86_64`, after `softwareupdate --install-rosetta --agree-to-license`) with the
   same smoke test. This catches missing or wrong-architecture binaries but not Intel-specific
   CPU behaviour.
4. **E2E (Playwright) on both architectures:** run `npm run test:e2e` on the Intel runner as well
   as on `macos-latest`, at least before each release.
5. **Manual acceptance before release:** install the DMG on one real Intel Mac and one Apple
   silicon Mac. Complete setup, log in, lock and unlock, then restart. The clinic's hardware
   inventory (Q-B3) says whether an Intel Mac is in use at all. If none is, the x64 DMG can
   be dropped instead (T1.21).

T2.31 is done when 1, 2 (both architectures) and 5 pass on the release commit.
