# Security review and threat model

**Status:** Phase 1 baseline. Re-reviewed at the end of every phase and fully in Phase 9.
**Important:** this document is an engineering analysis, not legal advice. Nothing here establishes compliance with Tunisian law; the questions in §6 must be answered by a qualified Tunisian legal professional and/or the INPDP before real patient data is used.

## 1. Assets

| Asset | Sensitivity |
|---|---|
| Clinical data: medical history, allergies, odontogram, notes, treatment plans, images | Health data — highest |
| Patient identity and contact data, CIN, insurance numbers | Personal data — high |
| Financial records: invoices, payments, balances | High (integrity critical, tax) |
| Credentials, database keys, device keys, backup passphrase | Critical |
| Audit log | High (integrity) |
| Availability of the system during clinic hours | High |

## 2. Actors and trust boundaries

Actors: authorised staff (dentist, assistant, receptionist, administrator); curious or malicious insider; thief of a laptop/PC/backup disk; malware on a workstation; attacker on the clinic LAN/Wi-Fi; compromised software dependency; remote attacker (only if remote sync is enabled).

Boundaries: renderer ↔ main process (IPC); application ↔ disk (encryption); workstation ↔ sync server (TLS + device auth); clinic ↔ internet (none by default); build pipeline ↔ shipped binaries.

## 3. Threat model (STRIDE)

| # | Threat | STRIDE | Mitigation | Status |
|---|---|---|---|---|
| T1 | Stolen PC or disk: attacker reads the database file | I | SQLCipher encryption, random 256-bit key, key wrapped by OS (DPAPI/Keychain); app refuses to run without OS protection, including a store whose key is published in Chromium's source (T41) | **Done (P1; T2.33)** |
| T2 | Attacker copies DB + key file to another machine | I | Key file only decryptable by the same OS user on the same machine | **Done (P1)** |
| T3 | Stolen backup disk | I | Backup file fully encrypted (AES-256-GCM STREAM, per-backup DEK wrapped by the backup master key, BMK wrapped by an Argon2id key from the 125-bit recovery code); database inside is also a SQLCipher snapshot under its own random key; no plaintext SQLite, marker or key on disk (S12) | **Done (P2b)** |
| T4 | Unauthorised staff member views clinical data | I/E | Individual accounts, RBAC enforced in main process (not UI only), least privilege default matrix (Q-L6) | P2 |
| T5 | Unattended unlocked workstation | S/I | Inactivity auto-lock, quick re-auth, session expiry | P2 |
| T6 | Password guessing | S | Argon2id (memory-hard), lockout with backoff, password policy | P2 |
| T7 | XSS / injected content in renderer escalates to OS | E | contextIsolation, sandbox, no nodeIntegration, strict CSP (meta + header), renderer on its own `app://renderer` origin, typed IPC whitelist, sender check (top-level frame of an app window on the trusted origin), strict argument schemas, React escaping | **Done (P1, review 2)** |
| T8 | Renderer navigated to remote content / new windows / external sites | E/I | Navigation, redirects, webviews blocked; `window.open` denied outright (no hand-off to the system browser); every http(s) request from web contents cancelled in the main process; permissions denied | **Done (P1, review)** |
| T9 | SQL injection | T/I | Kysely parameterised queries only; no string-built SQL with user input | **Done (pattern), reviewed per PR** |
| T10 | Silent overwrite of clinical/financial data via sync | T | Conflict policies (append-only/manual-review/field-merge), no LWW for clinical/financial data, enforced by schema and contract tests | Contract done (P1); engine P6 |
| T11 | Tampering with history (edit/delete audit entries or payments) | T/R | Per-device hash-chained audit log; triggers forbid UPDATE/DELETE; modification, middle deletion and splicing detected; truncation of the newest entries detected against external anchors (anchors stored in backups P2 and on the sync server P6); append-only financial tables | **Audit done (P1)**; anchors in backups and verification on request done (P2b, P2c, §4e), which cannot detect an alteration when every local trace is removed consistently (§4e limits); off-computer anchors P6; finance P5 |
| T12 | Repudiation of clinical notes | R | Notes are append-only, attributed to the logged-in user, amendments linked; signing (Q-L7) | P4 |
| T13 | Eavesdropping/MITM on LAN sync | I/T | TLS ≥ 1.2 mandatory (server refuses to start without TLS), certificate pinning at registration, end-to-end payload encryption | Server config P1; rest P6 |
| T14 | Rogue device joins sync | S | Admin-approved device registration, per-device keys, revocation | P6 |
| T15 | Compromised sync server exposes data | I | End-to-end encrypted payloads; server stores ciphertext | P6 |
| T16 | Replay of sync events | T | event_id idempotency; signed requests with nonce/timestamp | Idempotency design P1; P6 |
| T17 | DoS on sync server (large/many requests) | D | Body limit (1 MiB, done), batch limits, rate limits | Partial (P1) |
| T18 | Patient data leaks through logs, crash reports, analytics | I | No telemetry/analytics; logs contain codes not data; server logger redacts bodies and auth headers; audit details hold field names only (tested) | **Done (P1)**, enforced in review |
| T19 | Data sent to third parties (fonts CDN, spellcheck dictionaries, AI services) | I | Fonts bundled; Chromium spellcheck dictionary download disabled (OS checker only on Win/macOS); no external services; no patient data to AI services | **Done (P1)** |
| T20 | Malicious/compromised npm dependency | T/E | Lockfile, `npm ci`, minimal dependencies, Dependabot/audit in CI, review of new deps (ADR rationale required) | Partial; Dependabot P2 |
| T21 | Tampered installer | T | Code signing (Authenticode), macOS notarisation, hardened runtime | P9 |
| T22 | Loss of the database key (OS reinstall) → data unavailable | D | Recovery screen → restore the latest backup with the recovery code on any computer and OS; the restored database gets a new key protected by that computer's OS (S13, S14) | **Done (P2b)**; re-sync P6 |
| T23 | Power cut corrupts the database | D/T | WAL + `synchronous=FULL`; `quick_check` at every start, full `integrity_check` weekly and after an unclean shutdown; failure → recovery screen; backups | **Done (P1, P2b)** |
| T24 | Two app instances write the same DB | T | Single-instance lock | **Done (P1)** |
| T27 | Local attacker abuses debugging entry points of the installed app (ELECTRON_RUN_AS_NODE, NODE_OPTIONS, --inspect, DevTools, modified app.asar) | E/T | Electron fuses disable RunAsNode, NODE_OPTIONS and inspect flags, enforce asar-only loading with integrity validation; DevTools and View menu removed from packaged builds | **Done (P1, review)**; verified at package time, launch tested in CI |
| T28 | Development build on a clinic computer opens the production database | I/T | Unpackaged builds use a separate `(Development)` data directory; `DCM_DATA_DIR` and the development key store are ignored by packaged builds (packaged launch test proves it) | **Done (P1, review)** |
| T29 | Lost key file next to an existing database leads to a silently regenerated key | D | Startup stops with `key_missing_for_existing_database`; recovery via backup | **Done (P1, review)** |
| T30 | A database restored or copied onto a second computer keeps the first computer's device id, so two devices sync under one identity | T | Every restore issues a new device id (HLC kept), deletes sessions and records `restore.completed` with the previous and source device ids as the first entry of the new chain (S13); sync server rejection of a reused id remains P6 | **Done (P2b restore)**; server P6 |
| T31 | A workstation whose clock is far ahead produces timestamps other devices reject (HLC drift limit), blocking its sync | D | Server compares device time at each sync and alerts; local warning; documented recovery | P6 |
| T25 | Sensitive data remains after deletion | I | `secure_delete=ON`; retention module with documented destruction (Q-L2) | Pragma done; module P7 |
| T32 | Renderer or a local HTML file reads local files (key file, database) through `file://` | I | Renderer served from `app://renderer` with a handler confined to the renderer build; `grantFileProtocolExtraPrivileges` fuse disabled; every `file://` request from web contents cancelled; no `file://` URL is trusted for navigation or IPC | **Done (P1, review 2)**; E2E proves the key file cannot be fetched |
| T33 | Database key leaks through error messages, logs or IPC | I | Key validated as 64 hex digits before use; driver errors replaced; no error `cause`; startup failures logged as codes; diagnostic log redacts non-identifiers and key-like values; IPC context carries only the protection mode | **Done (P1, review 2)**, tested |
| T26 | Dev/test environments contain real patient data | I | Synthetic data only; tests create temp DBs; `.gitignore` excludes DBs/keys; development key mode impossible in packaged builds. `npm run demo` (T3.11) gives an invented clinic to try the application with: separate git-ignored folder, numbers that cannot be dialled, no identity documents, refused by a packaged build (`demo-installation.test.ts`) | **Done (P1)** |
| T34 | Tampered or forged backup file (bytes changed, chunks reordered/truncated/appended, header swapped from another backup) | T | Every chunk authenticated with the header hash, its index and a last-chunk flag in the AAD; DEK wrap bound to the header hash; full read-back before a backup is declared successful; refused before any data is touched (S10) | **Done (P2b)** |
| T35 | Restore of an older or truncated history to hide entries (rollback of the audit log) | T/R | Manifest records per-device audit heads; extraction compares them with the snapshot; restore refuses a backup whose valid chain does not match its anchors (`audit_anchor_mismatch`, S16) | **Done (P2b)**; external anchors P6 |
| T36 | Malicious backup file chosen by a user exploits the parser (huge header, decompression-style bombs, path traversal in parts) | T/D | Fixed magic, header ≤ 64 KiB, manifest ≤ 32 MiB (read only after authentication), strict zod schemas, the manifest must be the first part, only `database.sqlite` (fixed file name) and documents (name matched against `documents/<uuid>.dcmdoc`, T3.6) are ever written, in a fresh work folder; the renderer only ever holds an opaque per-window file handle, never a path | **Done (P2b)** |
| T37 | Brute force of the recovery code (restore on another computer, or against a stolen backup) | S/I | 125-bit code + Argon2id (64 MiB, t=3) per guess; in the app, failed attempts throttled with doubling locks (persisted when a database is open, in memory in recovery mode) and audited; offline brute force of 125 bits is infeasible | **Done (P2b)** |
| T38 | Interrupted backup or restore (power cut, crash, killed process) leaves a partial backup reported as good, or no / a mixed database | D/I | Backups written as `.partial` (`wx`, fsync), verified, then renamed; partials cleaned at the next start (S18). Restore staged and verified before the swap; journal (staged → moving_out → moving_in → verifying → done / rolling_back → rolled_back) completes or rolls back at the next start; previous files kept until the start after a successful restore (S17, packaged and E2E checks) | **Done (P2b)** |
| T40 | A first start interrupted before the OS persisted the new key (Windows writes it to `Local State` ~12 s later) leaves a database the next start cannot open, and setup proceeds on it | D | The database exists only as `clinic.db.firstrun` until a new process, with only what is on disk, has decrypted the key and opened it; setup is unreachable before (`first_run_pending`) and blocked with an actionable error after 120 s; an interrupted first start's unreadable key is set aside (never deleted) only while no `clinic.db` exists, so T29 is unchanged (T2.32) | **Done (P2b, T2.32)**; CI green on Windows, macOS and Linux |
| T41 | A modified shortcut, login item or launcher adds Chromium switches to a packaged build: `--use-mock-keychain` (macOS) or `--password-store=kwallet*` (Linux) makes the database key be wrapped by a key published in Chromium's source, so a copy of the files is readable offline; `--remote-debugging-port` lets any local process drive the clinic window and its IPC bridge | I/E/T | Packaged builds accept no command-line argument except the internal first-run key-check flag with a profile the app created (allowlist), plus a denylist checked on Chromium's parsed command line; the check runs before the single-instance lock, any key access, any window and before Electron can start a debugging handler. Independently, OS protection is verified, not trusted by backend name: a probe encrypted by the OS must not decrypt with any published Chromium key nor use the Linux fixed-key format; the same inspection guards key creation, re-wrapping, restoration and reading (§4d) | **Done (T2.33)** |
| T39 | A user without backup permissions runs, deletes or restores backups, or a staged restore is bypassed | E | `admin.backup.run` / `admin.backup.restore` checked in the main process (removal and restore also need re-authentication); setup restore only while no account exists; after staging, every channel except mode/restart/preferences answers `restart_required`; recovery mode serves only its own routes (authorised by the recovery code) and answers `recovery_mode` elsewhere | **Done (P2b)** |

## 4. Controls implemented in Phase 1 (verifiable)

- Encryption at rest and wrong-key rejection: `apps/desktop/src/main/db/connection.test.ts`.
- OS-protected key, refusal without OS protection, no downgrade to dev key: `security/keystore.test.ts`; packaged build refusal verified manually on Linux without keyring.
- Tamper-evident audit log: `services/audit.test.ts`.
- Transactional outbox atomicity, append-only enforcement, no values in audit: `services/change-recorder.test.ts`.
- IPC input validation: `services/preferences.test.ts`; trusted-origin and sender checks: `security/navigation.test.ts`; unauthorised senders, unknown channels, extra arguments, error redaction: `ipc-dispatch.test.ts`.
- `app://` handler confinement: `security/app-protocol.test.ts`; renderer cannot fetch the key file or traverse out of its directory: `e2e/app.spec.ts`.
- Key validation and no key in errors: `db/connection.test.ts`, `security/keystore.test.ts`, `services/system-status.test.ts`; diagnostic log redaction: `diagnostics.test.ts`.
- Async safeStorage migration: legacy key file, OS re-encryption, failed re-encryption, unreadable ciphertext (`security/keystore.test.ts`); real legacy key file on Windows/macOS (`e2e/app.spec.ts`).
- Renderer isolation (no `require`/`process`, only the bridge): `e2e/app.spec.ts`.
- Sync server TLS requirement and body limit: `apps/sync-server/src/app.test.ts`.

## 4b. Controls implemented in Phase 2 PR 2a (verifiable)

- Passwords: Argon2id (m=64 MiB, t=3, p=1), NFC normalisation, 12-character policy accepting Arabic/accented text, common-password list, username/clinic-name and repetition checks: `security/passwords.test.ts`. No plaintext password in tables, outbox or audit; no hash in audit: `services/accounts.test.ts` (S1).
- Same answer for unknown user, wrong password and disabled user, with a full hash computed in every case; lockout after 5 failures with doubling delays (1, 2, 4 … 30 min) persisted per username, administrator unlock: `services/accounts.test.ts`, `ipc-routes.test.ts` (S2, S3).
- Permission enforcement in the main process on every call, deny by default; every channel's access pinned and every channel × principal outcome checked against the approved matrix, including locked sessions, multi-role owner and assistant options: `ipc-authorization.test.ts` (S4). Mutation-checked: removing the permission check makes it fail.
- Role/disable changes take effect on the next call; last-administrator and self-demotion invariants; assistant options limited to the allow-list; receptionist never holds `clinical.*`: `services/accounts.test.ts`, `ipc-routes.test.ts`, `@dcm/shared` permissions tests (S5, S5b).
- Setup channels refuse once any account exists; concurrent first-administrator creation yields exactly one: `ipc-routes.test.ts` (S6).
- Idle lock (5 min), OS lock screen and sleep, 12-hour maximum; locked sessions refuse data channels and the lock screen renders nothing of the previous page; re-authentication for role changes, password resets, assistant options and recovery-code rotation: `ipc-routes.test.ts`, `App.test.tsx`, `e2e/app.spec.ts` (S7, S8).
- Refused permission checks are audited (`auth.denied`, ids and codes only); recovery code never stored, logged or audited; password and recovery code absent from the diagnostic log and the database file bytes: `ipc-routes.test.ts`, `services/recovery.test.ts`, `e2e/app.spec.ts` (S9 partial).
- Recovery code: 125 bits, per-group check characters, forgiving input (Arabic-Indic digits, O/0, I/L/1); AES-256-GCM key wrap bound to the key id; administrator reset throttled: `security/recovery-code.test.ts`, `services/recovery.test.ts`.

## 4c. Controls implemented in Phase 2 PR 2b (verifiable)

- Backup container v1 (`backup/format.ts`): AES-256-GCM in a STREAM construction (1 MiB chunks; nonce = 8-byte random prefix ‖ 32-bit index; AAD = SHA-256 of the canonical header (all fields except the wrapped DEK) ‖ 64-bit index ‖ last flag). Per-backup random DEK wrapped by the BMK (AAD `dcm-dek-v1:` ‖ header hash), so any header change makes the DEK unrecoverable; BMK wrapped in the header by the recovery-code KEK. Bit flips in header, wrap, any chunk or tag, truncation, appended data, swapped chunks and a header from another backup are all refused (`format.test.ts`, S10). Wrong recovery code yields nothing (S11).
- No plaintext on disk (S12): the snapshot is `VACUUM INTO` an encrypted file then re-keyed to a fresh random snapshot key (SK) that exists only in the encrypted manifest; every temporary and staged file is checked for the SQLite header and a synthetic marker (`backup-service.test.ts`, `restore-service.test.ts`, cross-OS script, E2E).
- Verify before success: each backup is fully read back, authenticated, extracted and opened with SK, `integrity_check`ed and compared (schema, table counts, audit heads) before the `.partial` is renamed and the record marked `verified`; a failed verification never produces a `.dcmbackup` (`backup-verify-failure.test.ts`, S18 crash tests).
- Key separation: the source computer's database key never leaves it; a restored database is re-keyed to a new random key protected by the target OS (safeStorage). The BMK, DEK, SK, KEK and recovery code never cross IPC, logs, diagnostics or audit details (`ipc-backup-routes.test.ts` scans every response; E2E scans the diagnostic log and the backup bytes).
- Restore safety: newer schemas refused before any key is asked (S15); older schemas migrated in staging (failure → `migration_failed`, nothing swapped); audit anchors (S16); new device id (T30); crash safety by journal with SIGKILL at every step (`restore-crash.test.ts`, S17).
- Startup integrity: `quick_check` every start, full check weekly and after an unclean shutdown (`running.marker`); recovery screen for unreadable keys/databases, integrity or migration failures and corrupt journals (`startup-checks.test.ts`, E2E, packaged-app test on Windows/macOS).
- Authorization: 16 new channels pinned in the authorization matrix (`ipc-authorization.test.ts`); the receptionist is refused with `auth.denied` audit entries (`ipc-backup-routes.test.ts`) and through the bridge in E2E.
- First start (T2.32, owner's Option 2): setup becomes available only once the database key is saved by the OS and verified by a separate process that sees only what is on disk (the app's own executable, no window, no lock, a temporary profile holding a copy of `Local State`; it prints nothing and returns an exit code). `clinic.db` exists only after that verification, so an existing database always has a verified key and the Phase 1 refusal to create a key next to a database (T29) is untouched. Without OS protection nothing is created and no window opens (unchanged fatal error). Tests: `first-run.test.ts`, `first-run-crash.test.ts` (SIGKILL at each stage, simulated lazy key persistence), E2E and the packaged-app test on Windows and macOS.
- Recovery-mode authorisation decision: with no readable database there are no accounts, so the recovery screen's restore is authorised by the recovery code alone (throttled in memory). Whoever has the computer and the code can already restore the backup anywhere; the current files are kept aside, never deleted, by the restore.

## 4d. Launch policy and real OS key protection (T2.33)

Reproduced on the packaged Linux build of PR 2b (`afb0819`), with a real GNOME keyring:
`--password-store=kwallet6` passed the `basic_text` check, the app completed its first start, and
the key file was a `v10` blob that Chromium's published "peanuts" key decrypts; the recovered key
opened `clinic.db`. `--remote-debugging-port=9333` served `app://renderer/index.html` over CDP and
gave a client the whole `window.dcm` bridge. A GNOME session whose keyring is not unlocked does the
same as the kwallet switch without any attacker: Electron reports `gnome_libsecret` while
encrypting with the published key. On macOS, `--use-mock-keychain` makes Chromium's Keychain
provider use a fake keychain whose password is the constant `mock_password` (source; the
macOS E2E test checks that the app now refuses it on the real binary). Windows DPAPI reads no
switch in the code reviewed.

**Launch policy** (`security/launch-guard.ts`, first statement of the main process):

| Launch | Arguments the app receives | Result |
|---|---|---|
| Start-menu or desktop shortcut created by the NSIS installer, Explorer double-click | none | starts |
| NSIS finish page "Run Dental Clinic Manager" after a normal (re)install | none | starts |
| NSIS finish page after an *update* run (installer itself started with `--updated`, the electron-updater flow) | `--updated` | refused: no auto-updater ships; revisit if one is added |
| macOS Finder, Dock, Launchpad, `open -a` (LaunchServices) | none (macOS 12+, Electron 45's minimum, passes no `-psn_*`) | starts |
| `app.relaunch()` (restart after a restore) | the current arguments, i.e. none | starts |
| First-run key check (T2.32), spawned by the app | exactly `--dcm-first-run-key-check=<tmpdir>/dcm-key-check-*` (a directory the app created directly under the temporary directory) | key-check mode only (no window, no lock, exit code) |
| File association, protocol handler, login item, jump list | none registered | n/a |
| Anything else: any switch (`--`, `-`, or `/` on Windows), any positional argument, the internal flag with another value or with company | — | refused (`unexpected_argument` / `invalid_key_check_argument`) |

A second layer refuses denylisted switches found on Chromium's own parsed command line
(`remote-debugging-*`, `inspect*`, `use-mock-keychain`, `password-store`, `enable/disable-features`,
`user-data-dir`, proxy and host-rule switches, sandbox and web-security switches, …). Electron adds
`allow-file-access-from-files` to every launch itself, so it is not on the list. A refusal records
`launch_rejected` with a code (no argument value), shows a trilingual error and exits with code 3
before Electron reaches `PreMainMessageLoopRun`, where it would start a debugging handler.
Development and test builds are not restricted (Playwright and electron-vite add switches; they
never use the production data directory).

**Real OS protection** (`security/os-protection.ts`): instead of trusting the backend name, the app
encrypts a random probe, decrypts it back and refuses the protection (`os_protection_rejected` with
`public_key`, `weak_format`, `basic_text_backend`, `encryption_unavailable` or `roundtrip_failed`)
if the ciphertext decrypts with any key derived from a password published in Chromium's source
(`peanuts`, the empty password, `mock_password`; 1 and 1003 PBKDF2 iterations) or, on Linux, uses
the `v10` fixed-key format. Every key ciphertext written (first start, re-wrap, restore) is
inspected again before it reaches disk; a key file found wrapped by a published key is never used
(`weak_key_protection` → recovery: restoring a backup creates a new key). Reading an existing key
through a refused store stops startup (no recovery screen, so no restore can write a key there).
The first-run key check no longer passes any key-store switch to its process.

Tests: `launch-guard.test.ts`, `os-protection.test.ts` (Chromium-format ciphertexts with the real
published keys, GNOME locked keyring, kwallet fallback, mock keychain), `keystore.test.ts`
(creation, re-wrap, restore, read), E2E (mock keychain and basic store refused on the real binary),
and the packaged launch-guard test on Windows (incl. `.lnk` shortcuts opened by the shell), macOS
(incl. LaunchServices) and Linux (incl. unlocked and locked GNOME keyrings): every hostile launch
is refused with no key, no database and the debugging port never open.

Not covered: someone who can already run code as the clinic's OS user, or as an administrator,
can attack the running application in other ways (input capture, memory reads, replacing the
installation). This control stops a launch change from silently and persistently weakening
encryption at rest or exposing the window.

## 4e. Controls implemented in Phase 2 PR 2c (verifiable)

- **Audit verification on request** (`backup/audit-integrity.ts`, channel `audit:verify`, permission `admin.audit`). It never runs while a backup is being written, and no backup starts while it reads (shared lock in `BackupService.whileNoBackupRuns`; either side answers `busy`). Order of checks: (1) every backup record's anchors parse; (2) every `backup.created` entry has its backup record and, since PR 2c, the SHA-256 digest of that record's anchors (`anchors_sha256`, written in the same transaction), and every verified record has its `backup.created` entry; (3) in **each active destination, for each source computer**, the newest 3 regular files named like a backup that belong to this clinic (a record names them, or their header names this clinic and one of its computers on a current timeline) are authenticated and their manifest decrypted with the BMK (`readBackupManifest`, manifest only); the anchors inside must equal the record's, and an authenticated file of this clinic with no record is reported. Files of another clinic, of a timeline abandoned by a restore, unreadable files of no known origin, and anything that is not a regular file (a pipe, a device, a link) are counted as ignored and **take no place among the 3**; (3d) the newest 3 verified backups recorded for each connected destination must still be there; (4) every chain is re-hashed in batches of 2 000 entries and each anchor must be found **at its position** (`entries`); (5) the result is `broken` (one problem code, first affected entry's sequence and date), else `attention` when a file of this clinic among those read is damaged or unauthenticated (`damaged_files`) or a recent recorded backup is missing from a connected folder (`missing_files`), else `intact` (confirmed by at least one authenticated file), else `intact_unconfirmed` (no backup yet, or no file readable). **A damaged, unauthenticated or missing file never yields `intact`.** The result also gives the newest backup recorded in the log and, separately, the newest one confirmed by reading its file, and the number of backup folders out of reach.
- **Tests** (`audit-integrity.test.ts`, 29): a modified entry, a deleted entry, entries swapped in order, a cut-off log with its records deleted, a removed `backup.created` entry, a deleted record, a record and entry removed with the chain rebuilt, rewritten anchors, unreadable anchors; damaged newest file, unreadable header, an older file renamed to the newest name, a deleted file in a connected folder, a truncation hidden by damaging the newest file (all `attention`, never `intact`); two destinations with three newer backups on disk A and a disagreeing genuine backup on reconnected disk B (`broken`); three foreign and three junk files newer than the genuine one; a FIFO and a link to `/dev/zero` named like backups (ignored, no hang); a disk unplugged; the documented limit below. Before/after: the two-destination test and the 8 new damaged/missing/FIFO tests fail against the reviewed head `7355d27` (the FIFO test hangs until its 60 s timeout) and pass after the fix.
- **Recording**: only explicit verifications are recorded (`audit.verified`: result, problem or attention code, counts of entries, devices, anchors, confirmed, damaged and missing files, unreachable folders); listing, filtering and opening the page are not (owner's decision 3). Refusals of the audit and security channels are recorded as `auth.denied`.
- **Nothing sensitive leaves the main process**: audit entries cross IPC reduced to an allow-list of detail fields by kind (code, id, count, flag, time, field names; `shared/audit-actions.ts`); anything else, malformed JSON included, is counted as withheld, never shown. Since the review, the entry's own columns are checked too: an action that is not `group.verb`, an entity type that is not a name, or an entity id that is not a UUID is withheld (`audit-review.ts`, L4). No hash, anchor, digest, key, code or file path is returned: tests scan every response for 64-hex strings and for the recovery code (`ipc-admin-routes.test.ts`), and the E2E test scans the real `audit.verify()` and `security.status()` responses for 64-hex strings, the recovery code and each of its groups.
- **Read-only security page** (`security:status`, `admin.settings`, no argument, no write channel): values come from the constants the code enforces (`passwords.ts`, `accounts.ts`, `session-manager.ts`), a fresh `assessOsProtection` probe on each request (never with the development key), `app.isPackaged` for the launch guard, the recovery-key rows (dates and state only) and the last `audit.verified` entry, shown as a past recorded result. **Encryption at rest is read from the files** (`db/encryption-at-rest.ts`, M1): `clinic.db` must not start with SQLite's plaintext header, the WAL must hold no plaintext copy of page 1, and a read-only connection without the key must be refused (`SQLITE_NOTADB`). `PRAGMA cipher` is still shown but is not evidence: it reports the connection's setting, and a plaintext database reports a cipher too (tested). A plaintext database, a plaintext WAL, a file readable without the key or a file that cannot be checked is shown as **not encrypted on disk**, never as protected (`encryption-at-rest.test.ts`, `ipc-admin-routes.test.ts`, `admin-2c-ui.test.tsx`, E2E on the real database).
- **Renderer**: zod runs jitless, so validation never needs `eval` and the CSP stays unchanged; validation messages are translated keys with numeric parameters and never echo what was typed. Error notifications are never pushed out by later ones; confirmations pause while pointed at or focused (L2).
- **Dependency policy** (T2.13): see §4f H3/M2 and §5.

**What the verification establishes, and what it cannot (documented to the user on the page and in the guides).**
- It establishes that the log, the backup records and the newest backup files that could be read agree, and it reports any file of this clinic that is damaged, unauthenticated or missing instead of ignoring it.
- Entries written after the newest backup that was read can only be checked for internal consistency until the next backup.
- Only destinations connected now are read; a disk kept unplugged is checked when it is connected, and that is when it can show an alteration made while it was away.
- It cannot detect an alteration when every trace on the computer and its connected disks is removed consistently. Nothing needs to be forged for that: deleting the newest backup files together with their backup records and their `backup.created` entries, and the newest log entries, leaves nothing on the computer that disagrees (test "documented limit": the result is then `intact`, confirmed by the remaining older file, and the newest backup recorded is that older one). Whoever controls the clinic's OS account can do this, and more (open the database with the OS-protected key, read the backup master key and write consistent forged backups). What defeats it is an anchor kept off the computer: a backup disk that was unplugged during the attack (its genuine file then disagrees, or appears as an unrecorded backup) and, from Phase 6, the anchors held by the sync server (T6.10). The guides therefore keep the rule of one rotated, disconnected backup disk.
- No control in the application protects against an attacker who controls the operating system while the application runs (input capture, memory reads, a replaced installation); see §4d.

## 4f. Pre-merge security review of PR 2c (head `7355d27`) and its fixes

Recommendation at review: READY AFTER FIXES. Each finding, its fix and its regression test:

| Finding | Fix (code location) | Regression test |
|---|---|---|
| H1 Only the newest 3 files across all destinations were read; foreign or junk files took those places, hiding a disagreeing genuine backup on another disk | Files grouped per destination and per source computer; only this clinic's files take a place; foreign, abandoned-timeline and non-regular files counted as ignored (`backup/audit-integrity.ts`, step 3) | `audit-integrity.test.ts`: two destinations, three newer backups on disk A, disagreeing genuine backup on reconnected disk B → `broken` (failed on `7355d27` with `intact`); three foreign and three junk newer files → confirmed by the genuine one |
| H2 A damaged, unauthenticated or missing newest file still gave `intact`; tail truncation with the newest file damaged or deleted was reported intact | New status `attention` (`damaged_files`, `missing_files`), recorded backups checked for presence in connected folders, newest recorded and newest confirmed backups returned separately (`audit-integrity.ts`, `shared/ipc.ts`); page, toast and guides reworded ("No alteration found: the log matches the backups that were read") | `audit-integrity.test.ts`: damaged newest, unreadable header, renamed older file, deleted file, truncation + damaged newest, newest recorded vs confirmed, documented limit; `admin-2c-ui.test.tsx` attention rendering; all failed on `7355d27` |
| H3 The gate used `npm audit --omit=dev` as "shipped", but Electron, React and the other bundled libraries are development dependencies | Shipped set computed from `package-lock.json`: every workspace's dependencies and `.github/shipped-packages.json` (runtime Electron; bundled React, router, i18next binding, icons, Radix slot, CVA, clsx, tailwind-merge, Tailwind, fonts) with their dependency closure (`scripts/dependency-graph.mjs`); any advisory there fails even if allow-listed, and an allow-list entry naming a shipped package is rejected (`scripts/audit-gate.mjs`) | `audit-gate.test.mjs`: Electron advisory with an allow-list entry fails; bundled library and its dependency fail; Electron's install-time downloader is not counted as shipped; every bare import in `apps/desktop/src` and `packages/*/src` (CSS `@import` included) must be declared shipped |
| M1 `PRAGMA cipher` reports the connection setting; a plaintext database reports one too | File header, WAL page-1 frames and a keyless read checked on disk (`db/encryption-at-rest.ts`, `services/security-status.ts`); page shows "Not encrypted on disk" otherwise | `encryption-at-rest.test.ts` (encrypted with WAL, plaintext with `cipher='sqlcipher'` set, encrypted file with a plaintext WAL, empty and missing files); `ipc-admin-routes.test.ts`; `admin-2c-ui.test.tsx`; E2E |
| M2 Allow-list matched package and advisory only, not the path | `dependencyRoots` per entry (`apps/desktop:electron-builder` for all four); the gate fails if a vulnerable node is reached through any other direct dependency, or if npm gives no location | `audit-gate.test.mjs`: new path through another tool fails; missing roots and missing `nodes` fail |
| M3 Verification not locked against backups | Shared lock; `busy` either way, scheduled backup postponed (`backup/backup-service.ts`, `ipc-routes.ts`) | `ipc-admin-routes.test.ts`: verify during a backup, two verifies at once, backup and scheduled backup during a verify |
| L1 A FIFO or link named like a backup could block the verification | Only regular files read (`readdir` with file types) | `audit-integrity.test.ts` FIFO + link to `/dev/zero` (hung 60 s on `7355d27`) |
| L2 Errors could be pushed out by later toasts; no pause | Limit applies to confirmations only; identical errors not repeated; pause on hover and focus (`components/ui/toast.tsx`) | `admin-2c-ui.test.tsx` two toast tests |
| L3 English "Protection effective" | "Protection in effect" | `admin-2c-ui.test.tsx` |
| L4 Action, entity type and entity id relayed unchecked | Shape checks, withheld otherwise (`services/audit-review.ts`) | `audit-review.test.ts` |
| L5 Last verification could read as a current state | Labelled "Latest recorded result" with "not a current state" | `admin-2c-ui.test.tsx`, E2E |

**Verification of the fixes** (code at `5b010f4`: fixes `396f8a6` plus `5b010f4`, which only raises the timeouts of CPU-bound tests after three Windows timeouts in run 51173618111; no assertion changed). CI run 51174847625 attempt 5, 17/17 jobs green. Attempts 1 to 4 had macOS jobs cancelled after 15 min in the queue without a runner (no step ran); every job that ran passed.

| Job | Result |
|---|---|
| Unit and integration | macOS 492/492, Ubuntu 492/492, Windows 490 + 2 skipped (POSIX-only by design: the FIFO/link test and the read-only-folder backup test) |
| Electron end-to-end | 12 passed + 1 skipped on Windows, macOS and Ubuntu (by design: Windows skips the refusal of Playwright's fallback key stores, which DPAPI ignores; macOS and Ubuntu skip the legacy key-file test, which needs a real OS key store under Playwright) |
| Package and launch | Windows and macOS: OS-protected key, encrypted database, Argon2id known-answer test, first start killed during key verification recovers; Windows also unclean-shutdown full integrity check and damaged-database recovery screen; all 12 hostile launches refused on macOS, all 13 on Windows; Linux: refuses to run without OS key protection, launch guard with no keyring, unlocked and locked GNOME keyrings |
| Cross-OS backup | Created and verified on Windows, macOS and Ubuntu; each OS restored all three (9 restores) |
| Dependency audit | "no advisory in shipped code; 26 reviewed build-tool advisories accepted, through their reviewed paths, until their expiry" |
| Lint, format, typecheck | passed |

Not fixed here, tracked: real macOS Keychain on the security page in E2E (the packaged app refuses the debugging protocol by design, T2.33, and unpackaged macOS E2E must use the development keystore because Playwright adds the mock keychain), T2.35; per-field value enums for detail codes, T2.36.

## 4g. Controls implemented in Phase 3: patient register (verifiable)

| Control | Evidence |
|---|---|
| Reading needs `patient.admin.read`, writing `patient.admin.write`, checked on every call; an administrator without a clinic role has neither | `ipc-authorization.test.ts` (generated matrix) |
| Patient rows and the search index (names, phones, ID numbers) exist only inside the encrypted database and encrypted backups | E2E scans `clinic.db` and its WAL for the patient's name, phone and normalised name |
| The audit log records which fields changed, never their values; search text is not logged and not put in the page address | `services/patients.test.ts`, `patients-ui.test.tsx` |
| Search text cannot carry FTS5 operators: only letters and digits reach the expression, which is a bound parameter | `packages/shared/src/patients/text.test.ts` |
| Input is bounded and re-validated in the main process; control and bidi-override characters are removed (a name cannot be displayed as another) | `services/patients.test.ts` |
| A concurrent edit is refused (`stale_version`), not overwritten | `services/patients.test.ts` |
| Administrative notes are visible to reception: the form states that no medical information belongs there | `patients.notesHint` in the three catalogues |
| Every patient screen shows "Test version: do not enter any real patient data" until the go-live gate (§6) is passed. This is a notice, not a technical block | `patients-ui.test.tsx`, E2E |

Known limits: viewing a patient file is not audited (only changes are); whether consultation must be traced is part of Q-L6.

## 4h. Controls implemented in Phase 3: medical history and allergies (verifiable)

| Control | Evidence |
|---|---|
| Reading needs `clinical.history.read`, writing `clinical.history.write`. Reception and administrators have neither; an assistant writes only if the clinic switched the option on | `ipc-authorization.test.ts`; E2E calls the bridge as a receptionist and is refused |
| The patient register sends no clinical data: medical records have their own channels, and the interface does not call them for other roles | `medical-ui.test.tsx` |
| Nothing is overwritten or deleted: versions are only added, allergies are ended with a reason | `services/medical.test.ts` |
| A version based on an outdated one is refused (`stale_version`) | `services/medical.test.ts` |
| A missing answer or a loading failure is never shown as "no allergies" | `services/medical.test.ts`, `medical-ui.test.tsx` |
| The audit log holds field names only: no condition, substance, severity or reason | `services/medical.test.ts` |
| Clinical text is encrypted at rest | E2E scans `clinic.db` and its WAL |

Known limits: as for the register, viewing is not audited (Q-L6). HIV status is a question of its own since 2026-12-27, at the clinic's request, with the same access as the rest of the questionnaire: whether that is lawful, and whether access must be narrower, is Q-L10 (before real data). The allergy banner is an aid: it does not check prescriptions against allergies.

## 4i. Controls implemented in Phase 3: appointments (verifiable)

| Control | Evidence |
|---|---|
| Reading needs `appointment.read`, writing `appointment.write`: dentists and reception write, assistants read, administrators without a clinic role have neither | `ipc-authorization.test.ts` (generated matrix), `appointments-ui.test.tsx` |
| The calendar sends no clinical data: name, file number, birth date and phone, which the same roles already read in the register | `AppointmentView`, `shared/appointments.ts` |
| The list of dentists gives an id and a display name only, never a username or a role | `services/appointments.test.ts` |
| Reasons for cancelling are fixed codes; the note is visible to reception and the form says that no medical information belongs there | `shared/appointments.ts`, `appointments.notesHint` in the three catalogues |
| Nothing is deleted; an outdated change is refused; an occupied time is never booked silently | `services/appointments.test.ts` |
| A slip of the mouse changes nothing: a dragged appointment is saved only after a confirmation that shows both times, through the same checks as the form. It is not offered to assistants or once the patient has arrived | `appointments-ui.test.tsx`; E2E |
| Appointment types are changed with `admin.settings` only, and their list holds no patient data. An appointment refuses a type that does not exist or was removed; the audit log holds no type name | `ipc-authorization.test.ts`, `services/appointment-types.test.ts` |
| One call reads at most 42 days of the calendar, or the appointments of one patient (T3.8, same permission as the calendar) | `services/appointments.test.ts`, `ipc-authorization.test.ts` |
| The audit log holds field names only; notes are encrypted at rest | `services/appointments.test.ts`; E2E scans `clinic.db` and its WAL |
| A calendar that could not be loaded shows an error, never free time | `appointments-ui.test.tsx` |

Known limits: that a person has an appointment with a dentist is itself sensitive (professional secrecy, Q-L6). The name of its type, which the clinic chooses, may reveal a treatment to reception and assistants; the clinic accepted this on 2026-12-27 (Q-B19), legal confirmation is Q-L6. Viewing is not audited. Two computers working offline can book the same time; this is flagged only once synchronisation exists (FR-APT-8, T6.4).

## 4j. Controls implemented in Phase 3: patient documents (verifiable)

| Control | Evidence |
|---|---|
| Reading needs `clinical.documents.read`, writing `clinical.documents.write`: dentists and assistants have both, reception and administrators neither. The interface does not call these channels for other roles | `ipc-authorization.test.ts` (generated matrix), `documents-ui.test.tsx` |
| Encrypted at rest with a random key per file (AES-256-GCM, document id authenticated). The key is only in the encrypted database: not in a log, the audit, a synchronisation event or an answer to the interface | `services/documents.test.ts`; E2E scans the files on disk |
| A damaged, truncated or exchanged file is refused, never shown | `services/documents.test.ts` |
| The user picks the file in a native dialog; the interface gets a random handle, valid once, for its own window, and not usable as a backup file. No path ever comes from the interface | `ipc-routes.test.ts` |
| The type is decided from the first bytes. Only JPEG, PNG, WebP and PDF; no SVG or HTML. 25 MiB at most, checked before reading | `services/documents.test.ts`; E2E tries an SVG named `.png` |
| PDFs are drawn on a canvas by PDF.js in the sandboxed renderer. The Content-Security-Policy is unchanged (no plugin, frame, `eval` or WebAssembly). Scripts, forms, links and attachments of a file are never run or offered. Fonts and decoders come with the application | `PdfPages.tsx`; E2E draws a text PDF and a fax-compressed scan under the production policy and checks that no network request was made |
| Nothing is changed or deleted: corrections and withdrawals are new records, database triggers refuse the rest, an outdated correction is refused | `services/documents.test.ts` |
| A backup holds every document, checked against the database when it is read back. Missing or damaged ones are left out and reported on the page, in the history, the audit and the dashboard. A restore swaps documents and database together, or puts both back | `backup/documents-backup.test.ts`, `backup/restore-crash.test.ts` (process killed at each step), cross-OS CI job |
| The audit log holds field names only: no title, category or file name | `services/documents.test.ts` |

Known limits: the original file the user picked stays where it was, unencrypted (the form says so). A document on screen is in the renderer's memory until the page is left or the session locked. Viewing is not audited (Q-L6). PDF.js is a large parser of untrusted files: it is treated as shipped code by the dependency audit (`shipped-packages.json`), and runs without Node.js, file or network access. Consent for attaching images is an open legal question (Q-L4).

## 4k. Controls implemented in Phase 3: opening hours and closed days (verifiable)

| Control | Evidence |
|---|---|
| Changing them needs `admin.settings` (administrators); every logged-in user can read them, since they are not personal data | `ipc-authorization.test.ts` (generated matrix), `opening-ui.test.tsx` |
| An administrator without a clinic role learns only how many appointments are booked on a closed day: no patient, dentist or time | `PlannedClosureView`, `services/opening.test.ts` |
| Closing a day never moves or cancels an appointment, and an appointment while the clinic is closed is never saved silently | `services/opening.test.ts` |
| An outdated change is refused; a removed closure stays in the database, marked as deleted | `services/opening.test.ts` |
| The audit log holds field names only, not the name given to a closure or a period | `services/opening.test.ts` |
| The hours of a period (T3.18) follow the same rules: changed with `admin.settings`, no appointment moved, and the administrator learns only how many fall outside | `ipc-authorization.test.ts`, `services/opening.test.ts` |
| Public holidays are computed on the computer: no network request | `packages/shared/src/calendar/holidays.ts` |

## 4l. Controls implemented in Phase 3: waiting list (verifiable)

| Control | Evidence |
|---|---|
| Same rights as the calendar: `appointment.read` to see it, `appointment.write` to change it. An administrator without a clinic role sees nothing, an assistant only reads | `ipc-authorization.test.ts` (generated matrix), `waiting-ui.test.tsx` |
| The note is administrative, and the form says that reception reads it: no medical information | `waiting.ts` (shared), form hint |
| Nothing is booked or sent by itself: a free time is only proposed, and the booking makes the checks of any appointment | `services/waiting.test.ts` |
| The appointment and the end of the wait are saved together or not at all; a request already booked or removed is refused | `services/waiting.test.ts` |
| An outdated change is refused; a removed request stays in the database | `services/waiting.test.ts` |
| The audit log holds field names only | `services/waiting.test.ts` |

## 4m. Controls implemented in Phase 3: documents next to automatic backups (verifiable)

| Control | Evidence |
|---|---|
| The folder `dcm-documents` holds only files encrypted with their own keys, which are inside the encrypted backups. A name is the digest of the encrypted file: no patient, title or document id | `backup/documents-backup.test.ts`; E2E |
| Whoever can write to the folder cannot make the application accept another document: size and SHA-256 come from the authenticated manifest, which must match the database in the same backup. A changed, exchanged or truncated file counts as missing | `backup/documents-backup.test.ts` (one changed byte, exchanged files, forged manifests) |
| Every automatic backup reads all its documents back, and replaces the missing or damaged ones, before it is reported as verified | `backup/documents-backup.test.ts` |
| No document is ever deleted from the folder, in particular not when old backups are removed | `backup/documents-backup.test.ts` |
| A restore that would lose documents is refused, with nothing changed, until the user accepts it; the number is then in the audit log. Documents still on the computer are used first, because a restore removes them | `backup/documents-backup.test.ts`, `backup-ui.test.tsx`; E2E |
| A power cut leaves either a complete document or a partial file, removed at the next start | `backup/backup-crash.test.ts` (process killed while copying) |
| A backup that does not fit is refused before anything is written | `backup/documents-backup.test.ts` |
| An older version of the application refuses these backups instead of restoring them without documents | header `format` 2, `backup/format.test.ts` |

Known limits: a damaged document in the folder affects every automatic backup of that folder until the next one repairs it; manual backups, and a second backup folder, are independent of it. If the computer has also lost the document, it stays lost there. The folder shows how many documents there are, their sizes and when they were copied, where a complete backup shows only a total. Removing a document for legal reasons (Q-L2) will also have to cover this folder.

## 4n. Controls implemented in Phase 3: reminder list (verifiable)

| Control | Evidence |
|---|---|
| Same rights as the calendar: `appointment.read` to see it, `appointment.write` to record a call or confirm. An administrator without a clinic role sees nothing, an assistant only reads | `ipc-authorization.test.ts` (generated matrix), `reminders-ui.test.tsx` |
| It adds only what a caller needs: the other phone number, and the name and number of the person responsible. The roles that read it can already read these on the patient file | `shared/reminders.ts`, `permissions.test.ts` |
| Nothing is sent and no number leaves the computer. SMS waits for a legal answer (Q-B8) | No network code; every E2E launch fails on any network activity |
| A result is one of two codes, never free text, and the audit log holds field names only | `services/reminders.test.ts` |
| Calls are append-only, enforced by the database. A call about an appointment that changed meanwhile is refused | `services/reminders.test.ts` |

## 4o. Controls implemented in Phase 3: merging files (verifiable)

A wrong merge shows one person the allergies and treatments of another, so it must be deliberate, visible and reversible.

| Control | Evidence |
|---|---|
| Permission `patient.merge`, dentists only: it joins two clinical records, which reception cannot read. It is not in the matrix the clinic approved on 2026-12-21, so the narrowest choice was taken until the clinic answers (Q-B20) | `permissions.test.ts`, `ipc-authorization.test.ts` (generated matrix) |
| Append-only data stays untouched: one column of the duplicate changes, and clearing it gives both files back | `patient-merge.test.ts` (rows compared before and after; separation) |
| Every allergy of both files is in the banner at once. "None known" cannot be saved while the other file has one | `patient-merge.test.ts`, E2E |
| The latest medical answers never hide those of the other file: both stay in view until the questionnaire is saved again | `patient-merge.test.ts`, `merge-ui.test.tsx`, E2E |
| Both files are checked against the versions the user compared; a merged file refuses every read and write of its own | `patient-merge.test.ts` |
| Audited as changes of the patient, with the user and the field name, no value | `patient-merge.test.ts` |

## 4p. Controls implemented in Phase 4: dental chart (verifiable)

| Control | Evidence |
|---|---|
| `clinical.chart.read` to see it, `clinical.chart.write` to record or close, as in the approved matrix. Reception and administrators get nothing, an assistant writes only if the clinic allows it | `ipc-authorization.test.ts` (generated matrix), `chart-ui.test.tsx`, E2E "a receptionist cannot reach administration" |
| Nothing is overwritten: the database refuses to change what was found, to delete it, or to reopen it | `services/chart.test.ts` |
| A finding that contradicts a current one is refused unless that one is closed with it, in one transaction. The form names what will be closed before saving | `shared/chart.test.ts`, `services/chart.test.ts`, `chart-ui.test.tsx`, E2E |
| A finding can only be replaced by one of the same tooth and patient, in the version the user saw | `services/chart.test.ts` |
| Findings on teeth that are not displayed are announced, and a failure to load is never shown as an empty chart | `chart-ui.test.tsx` |
| The allergy banner stays above the chart (FR-PAT-4) | `chart-ui.test.tsx`, E2E |
| The audit log holds field names only | `services/chart.test.ts` |

## 4q. Controls implemented in Phase 4: clinical notes (verifiable)

| Control | Evidence |
|---|---|
| `clinical.notes.read` to see them, `clinical.notes.write` to write, as in the approved matrix. Reception and administrators get nothing, an assistant writes only if the clinic allows it | `ipc-authorization.test.ts` (generated matrix), `notes-ui.test.tsx`, E2E "a receptionist cannot reach administration" |
| Append-only, enforced by the database. Corrections and withdrawals are new records with their own author and date, taken from the session and never from the renderer (T12) | `services/notes.test.ts` |
| A note can only be attached to a visit of the same patient | `services/notes.test.ts` |
| A withdrawn note is hidden but stays readable, and says why it was withdrawn | `services/notes.test.ts`, `notes-ui.test.tsx`, E2E |
| Control characters and bidirectional overrides are removed, and the text is shown as text, never as HTML | `shared/notes.test.ts`, `Notes.tsx` |
| The text is encrypted at rest and never written to the audit log | `services/notes.test.ts`; E2E scans `clinic.db` and its WAL |

Unsaved text is kept as a draft since T4.9 (§4v). Known limit: whether an attributed note is legally sufficient without a signature is for counsel (Q-L7).

## 4r. Controls implemented in Phase 4: procedures of the clinic (verifiable)

| Control | Evidence |
|---|---|
| Only `admin.settings` can change procedures and fees. Dentists read them to write a plan (`clinical.plan.write`, §4s), and whoever may record treatments reads them too (`clinical.chart.write`, §4t) | `ipc-authorization.test.ts` (generated matrix), `procedures-ui.test.tsx`, E2E "a receptionist cannot reach administration" |
| Fees are whole millimes from the form to the database, which refuses fractions, negative amounts and amounts above 100 000 dinars | `shared/procedures.test.ts`, `services/procedures.test.ts` |
| Two people cannot overwrite each other: a change based on an old version is refused | `services/procedures.test.ts` |
| Changes are audited by field name; no name, code or fee is written to the audit log | `services/procedures.test.ts` |

The list holds no patient data.

## 4s. Controls implemented in Phase 4: treatment plans (verifiable)

| Control | Evidence |
|---|---|
| `clinical.plan.read` to see them (dentists, assistants) and `clinical.plan.write` to write them (dentists only), as in the approved matrix. Reception and administrators get nothing | `ipc-authorization.test.ts` (generated matrix), `plans-ui.test.tsx`, E2E "a receptionist cannot reach administration" |
| An accepted plan cannot be changed. The date and the total are computed in the main process, never sent by the renderer, and written once, enforced by the database | `services/plans.test.ts` |
| Two people cannot overwrite each other, and nobody can accept a plan that changed since it was shown | `services/plans.test.ts` |
| An item keeps the procedure and names it was added with; the renderer cannot replace them, nor use items or options of another plan or patient | `services/plans.test.ts` |
| Fees are whole millimes from the form to the database | `shared/plans.test.ts`, `services/plans.test.ts` |
| Plans of merged files are read together and go back with their own file | `services/plans.test.ts` |
| No title, name or fee is written to the audit log | `services/plans.test.ts` |

Known limits: the acceptance is what the dentist records, not a signature of the patient (Q-L11). A plan that was typed but not saved is lost when the session locks, as in every form except notes and examinations (§4v).

## 4t. Controls implemented in Phase 4: treatments done (verifiable)

| Control | Evidence |
|---|---|
| `clinical.chart.read` to see them and `clinical.chart.write` to record, as in the approved matrix. Reception and administrators get nothing, an assistant records only if the clinic allows it | `ipc-authorization.test.ts` (generated matrix), `treatments-ui.test.tsx`, E2E "a receptionist cannot reach administration" |
| Append-only, enforced by the database. A withdrawal is a new record with its own author, date and reason | `services/treatments.test.ts` |
| Who recorded it comes from the session, never from the renderer, and is shown beside the dentist who did it, who must have an active dentist account | `services/treatments.test.ts` |
| Only an open item of an accepted plan of the same patient can be carried out, once, and with its own procedure | `services/treatments.test.ts` |
| Treatments of merged files are read together and go back with their own file | `services/treatments.test.ts` |
| No name, fee or reason is written to the audit log | `services/treatments.test.ts` |

Known limit: an assistant can record a treatment under the name of a dentist without that dentist confirming it. The record says who wrote it; whether a confirmation is needed belongs to Q-L7.

## 4a. Approved role and permission matrix (Phase 2)

Four roles: dentist, dental assistant, receptionist, administrator. The authoritative matrix, with
the dental assistant's configurable clinical options, is [PHASE2_PLAN.md §3.4](PHASE2_PLAN.md);
the code (`@dcm/shared` permissions) and the generated matrix test must match it. Summary:
receptionists have no access to medical history, allergies, odontograms, clinical notes, plans or
clinical documents; administrators have no access to patient or clinical data; finance reports,
user administration and backups are never granted to the dental assistant. Approved by the clinic
owner on 2026-12-21; legal confirmation (Q-L6) is still required before real data.

## 4u. Controls implemented in Phase 4: clinical examinations (verifiable)

| Control | Evidence |
|---|---|
| `clinical.notes.read` to see them and `clinical.notes.write` to record, correct or cancel, as in the approved matrix. Reception and administrators get nothing, an assistant writes only if the clinic allows it | `ipc-authorization.test.ts` (generated matrix), `exams-ui.test.tsx`, E2E "a receptionist cannot reach administration" |
| Append-only, enforced by the database. Corrections and withdrawals are new records with their own author and date | `services/exams.test.ts` |
| A correction names the version it was made from, so nobody corrects a text they have not seen. Two corrections made on two offline computers are both kept | `services/exams.test.ts` |
| Who recorded it comes from the session, never from the renderer, and is shown beside the dentist who examined | `services/exams.test.ts` |
| Examinations of merged files are read together and go back with their own file, corrections included | `services/exams.test.ts` |
| No text is written to the audit log, and none is on the disk in clear | `services/exams.test.ts`, E2E "writes clinical notes and examinations" |

Known limit: an assistant can record an examination under the name of a dentist who does not confirm it (Q-L7).

## 4v. Controls implemented in Phase 4: drafts of notes and examinations (verifiable)

| Control | Evidence |
|---|---|
| Nothing of a draft stays behind the lock screen: the page is removed, and the main process refuses to list, save or erase drafts while the session is locked | `ipc-routes.test.ts` "keeps a draft through a lock", E2E "keeps a note through a lock" |
| A draft belongs to its author. The user comes from the session, never from the renderer, and no function reads or erases the draft of someone else | `services/drafts.test.ts` |
| Same permission as writing notes (`clinical.notes.write`): reception, administrators and assistants without the option are refused | `ipc-authorization.test.ts` (generated matrix), E2E "a receptionist cannot reach administration" |
| Stored only in the encrypted database, never in a file, in browser storage or in a log. Not synchronised | `services/drafts.test.ts`, E2E (no clear text in the database files) |
| Erased in the same transaction that saves the record, so a saved note leaves no draft and a refused one loses no text | `ipc-routes.test.ts` |
| Input is bounded and checked with zod | `services/drafts.test.ts` |

Known limits: a draft is clinical text outside the record. It is not audited, and it is in the encrypted backups made while it existed. It stays until its author saves or cancels it; a limit in time and the drafts of closed accounts belong to the retention rules (T7.2, Q-L2). Up to a second of typing can be lost when the operating system locks.

## 5. Known gaps (tracked in TASKS.md)

Authentication and permissions exist since PR 2a and encrypted backups since PR 2b, but real patient data stays disabled until the security and Tunisian legal reviews (Q-L6). A backup protects the clinic only if a destination is configured and kept outside the computer; the dashboard shows every user when backups are missing or old. Installers unsigned. Sync not implemented. Advisories in electron-builder 26's packaging chain (`tar`, `minimatch`, `semver`; 36 advisories, of which eleven in `tar`, low and moderate, were published and reviewed on 2026-12-30: ten need a crafted archive, not reachable because packaging only unpacks tools whose checksum it has verified; one concerns creating archives, which this project's targets do not do): build machines only. They are not shipped, which the gate checks against `package-lock.json` and the declared shipped packages, not against npm's development flag (§4f H3), and each is reached only through `apps/desktop:electron-builder` (checked, §4f M2). No non-breaking upgrade exists: 26.18.1 is the newest 26.x and 27 is alpha; the `tar` and `minimatch` fixes are new majors (tar 8, minimatch 11) outside the ranges electron-builder 26 accepts, and the `semver` fix (7.8.6) is a minor release excluded by app-builder-lib's `~7.7.3` pin. Each advisory is accepted with its mitigation until 2027-03-31 in `.github/audit-allowlist.json`, enforced by CI (T2.13), and re-reviewed before release (T9.1).

Additional findings of the Phase 1 pre-merge review that remain open:

- Resolved in review 2: the keystore uses the asynchronous `safeStorage` API (T1.25); the renderer is served from `app://` and the `grantFileProtocolExtraPrivileges` fuse is disabled (T1.22); the stdout test marker is replaced by the diagnostic log (T1.24).
- Resolved in PR 2a: IPC is now authorised per session and per permission (T1.26, T2.5).
- Resolved in the PR 2a verification pass (was: password hashes in the sync outbox). Exposure was limited to the workstation: every `user_credential` create/update wrote the Argon2id PHC string into the `sync_outbox` payload, inside the encrypted database. Nothing was ever transmitted, because the sync client does not exist yet. The risk was that the hash would leave the workstation as soon as Phase 6 sent outbox events. A hash is offline-crackable by whoever obtains it (sync server, backup of the server, network observer without end-to-end encryption), and Argon2id only slows that down. Now `user_credential` is a **local-only** entity (`LOCAL_ONLY_ENTITIES` in `@dcm/shared`): its changes are versioned and audited (field names only) but never written to the outbox. The sync contract (`SyncEventSchema`) rejects any event for a local-only entity, and any payload carrying secret material, whatever the entity: fields such as `password_hash`, `password`, `recovery_code`, `wrapped_key`, `*_secret`, and any `$argon2`/scrypt/bcrypt hash string anywhere in the payload. Tests pin the list, check every credential operation, and were mutation-checked. Removing the guard makes them fail, and even with the list emptied the contract still refuses the event. Synchronising accounts between workstations requires an explicitly reviewed end-to-end encrypted design first (T6.12); until then each workstation has its own credentials.
- Resolved in the PR 2a verification pass (was: recovery-code confirmation across a restart). Before the fix, issuing a code retired the previous one at once. A restart, crash or closed window between issuing and confirming a rotation therefore left the clinic with the old code (the one written down) invalid, and a new code that was never confirmed and possibly never recorded. In addition, confirming a superseded code reported success without updating any row. Now a new code stays **pending**, and the previously confirmed code stays valid, until the new one is confirmed. The confirmation then retires the old key and activates the new one in one transaction. Only the latest issued code can be confirmed, and issuing again abandons an earlier pending code. Unconfirmed codes cannot reset a password. Partial unique indexes allow at most one confirmed and one pending key. The expected confirmation is still kept in memory only, so after a restart the administrator issues a new code: during setup the wizard resumes at that step, and setup cannot complete without a confirmed code.
- Resolved in T2.31 (was: the Intel macOS package, built on an Apple silicon runner, lacked its `@node-rs/argon2` binary and would fail at startup). Each package is now built on its own processor, packaging stops if a native module is missing or is for another processor, and the packaged-app CI test runs on Windows x64, macOS arm64 and macOS x64, including the Argon2id known-answer test and the real Keychain ([MACOS_INTEL.md](MACOS_INTEL.md)).
- Resolved in PR 2c (was: audit log labels for `auth.*` and `recovery.*` not translated): every fixed action, entity, detail field and problem code has fr/ar/en labels, enforced by tests that scan the main-process sources for actions (T2.10).
- Resolved in PR 2b (was: Chromium's `Local State` holds the DPAPI-wrapped safeStorage key on Windows). Backups never contain the database key or `Local State`: they are opened with the recovery code, and a restore creates a new database key protected by the target computer's OS. Verified by S13 (unit), the cross-OS CI round trip (S14) and the E2E restore on Windows and macOS with the real OS protection (T2.18).
- Found by the PR 2b packaged-app test: an unsigned macOS build, whose signature the fuse step invalidates, is refused silent access to its own Keychain item at the next launch (`errSecAuthFailed`). The app then opens the recovery screen without deleting anything (the designed behaviour), but such a build is unusable without a Keychain prompt on every start. CI ad-hoc signs the test build; releases need Developer ID signing applied after the fuses and notarisation (T9.2).
- Found by the PR 2b packaged-app test (Windows): Electron's safeStorage key is DPAPI-wrapped in Chromium's `Local State`, written about 12 s after it is created at the first launch (measured on CI). A crash in that window makes the database key file unreadable at the next start; the app opens the recovery screen and deletes nothing. Real data exists only after setup (minutes later), so no data is lost, but a new installation would be stuck on the recovery screen without a backup. Resolved by T2.32 (owner's Option 2, 2026-12-21): the first-run wizard and `clinic.db` wait until a new process has read the key back from what is on disk; an interrupted first start is completed at the next start (an unreadable key with no database is set aside, not deleted). Setup can no longer run on a database whose key is not persisted.
- Found while implementing T2.32: Playwright's Electron loader starts the app with Chromium's `--use-mock-keychain` (and `--password-store=basic`), so the macOS E2E tests ran with a mock keychain, not the real Keychain as earlier documents said (T1.14 corrected). The real Keychain is exercised by the packaged-app test on macOS. Resolved by T2.33 (§4d, T41): a packaged build honoured such switches (reproduced on Linux); it now refuses any command-line argument, and the app refuses any OS store whose key is published, so the macOS E2E tests use the explicit development keystore and one E2E test checks the refusal.
- Lost documents (T3.16). Bringing a document back from a backup accepts only bytes whose size and SHA-256 are those recorded in this computer's database, so a writable backup folder cannot be used to plant a file, and the document still has to decrypt with the key in the database. Nothing else of a backup is used. One document: `clinical.documents.write`, from the configured folders only. All documents, or a chosen file: `admin.backup.run`, with the file chosen in a native dialog. No password is asked again, unlike a restore, because nothing intact is replaced. The audit entry holds counts and the document id.
- Resolved by T3.12 (was: `VACUUM INTO` froze the window during a snapshot). Snapshots are made and checked in worker threads of the main process. The database key is passed to the thread in memory: it does not reach another process, a file, a log or an error, and the thread ends with its task. The snapshot connection is read-only. Workers answer with a result or a code, never a driver message. Since T3.14 the restored database is also prepared there, with its snapshot key and its new database key passed the same way. The key file is still written by the main thread, because the protection of the operating system is only available there.
- Open after PR 2b: restores keep the previous files in `pre-restore-<id>/` until the next successful start; that copy is as protected as the live database (same encryption, same OS account). Backup files written to a destination after a restore are not recorded in the restored history. A backup interrupted by quitting leaves a `.partial` that is removed at the next start. Ransomware: keep one backup disk disconnected and rotated (Q-B11).
- Resolved in the PR 2a verification pass (was: requests to `redirector.gvt1.com`). A Chromium network log identified the request as `https://redirector.gvt1.com/edgedl/chrome/dict/en-us-10-2.bdic`: Chromium's built-in Hunspell spell checker downloading a dictionary for the system language. That checker is used where the operating system's checker is not (Linux), and it downloads even when `webPreferences.spellcheck` is false. No application data was involved; the request revealed only the language and the use of Chromium. The built-in checker and its languages are now switched off where the OS checker is not used. Windows and macOS keep spell checking through the OS, which downloads nothing. Every E2E launch, on all three CI platforms, now records a Chromium network log and fails on any host resolution or outgoing connection. The test was mutation-checked: without the fix it fails, naming `redirector.gvt1.com` (T1.28). Its first CI run then found a second source on Windows: Chromium's proxy auto-discovery (WPAD) resolving `wpad` on the local network, which a machine on the clinic network could answer with a proxy configuration. Chromium now always connects directly (`--no-proxy-server`); the app's web contents load only `app://` resources.
- Audit anchors are stored in every backup manifest and verified on restore since PR 2b (T2.16), and checked on request against backup records and files since PR 2c (§4e, with its limits); anchors outside the clinic's own media arrive with the sync server (T6.10).

## 6. Tunisian legal framework — questions for counsel

Engineering understanding (to be confirmed, not relied upon):

- **Organic Law No. 2004-63 of 27 July 2004** on the protection of personal data governs this processing. The supervisory authority is the **INPDP** (Instance Nationale de Protection des Données Personnelles). Implementing decrees (2007) set the declaration/authorisation procedures.
- Health data is treated as a sensitive category with stricter conditions; processing by health professionals bound by professional secrecy has specific provisions, and an INPDP authorisation may be required.
- Transfers of personal data abroad are restricted and require INPDP authorisation — so foreign cloud hosting must not be assumed lawful.
- The law imposes security obligations on the controller, data-subject rights (access, rectification, opposition), and limits on retention.
- Tunisia has acceded to Council of Europe Convention 108 and its additional protocol. GDPR is **not** the applicable standard and GDPR alignment does not establish Tunisian compliance.
- Professional secrecy and medical-record rules from the dentists' code of ethics and the penal code also apply.
- A new data protection law has been drafted to replace Law 2004-63; its status must be checked.

Questions requiring answers (also in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md)): Q-L1 (declaration/authorisation), Q-L2 (retention), Q-L3 (remote sync/hosting/transfer), Q-L4 (consent and information notice), Q-L5 (data-subject rights procedures), Q-L6 (staff access vs. medical secrecy), Q-L7 (legal validity of electronic records/signatures), Q-L8 (new law), Q-L9 (breach notification), Q-L10 (HIV status).

**Go-live gate:** real patient data may be entered only after (1) Q-L1, Q-L2, Q-L4, Q-L6 are answered and formalities completed; (2) Phase 2 authentication and backups are complete; (3) the Phase 9 security review is signed off.
