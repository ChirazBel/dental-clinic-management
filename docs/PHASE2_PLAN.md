# Phase 2 technical plan — Authentication, user management, clinic setup, backup and restore

Status: **proposed, awaiting review.** No Phase 2 code has been written. Decisions marked
**[confirm]** have a proposed default that implementation would follow unless the reviewer changes it.

Inputs: `ARCHITECTURE.md`, `DATABASE_SCHEMA.md` §3–5, `SECURITY_REVIEW.md` (T3–T6, T11, T22, T30, T32–T33),
`REQUIREMENTS.md` FR-ADM, FR-DOC-4/5, `OPEN_QUESTIONS.md` (Q-L6, Q-B9, Q-B11), `TASKS.md` Phase 2,
and the merged Phase 1 code (`main` at 5e63822).

## 1. Goals and exit criteria

Phase 2 makes the application safe to *operate* (still with synthetic data only):

1. No screen and no data channel is reachable without a logged-in, unlocked session.
2. Every IPC channel declares a permission; the main process enforces it (deny by default).
3. Passwords are stored only as Argon2id hashes; brute force is throttled.
4. First run is a guided setup: language, clinic profile, first administrator, recovery code, backup destination.
5. Language and theme follow the logged-in user.
6. Encrypted backups can be restored on another computer and another operating system without
   the original OS account, OS key store or Chromium `Local State`.
7. Every security property above has an automated test; backup → restore round trip runs in CI
   on Windows, macOS and Linux, **including Windows → macOS and macOS → Windows**.

Non-goals (later phases): patient/clinical/financial screens (Phases 3–5); synchronising users
between computers (Phase 6 — until then each workstation has its own users, see §10); custom
roles and per-user permission overrides (FR-ADM-2, proposed for Phase 7); quick PIN unlock
(pending Q-B9, see §5.5); OS-level scheduled backups when the app is closed.

## 2. Review of the merged Phase 1 implementation (what Phase 2 builds on)

| Area | State on `main` | Phase 2 impact |
|---|---|---|
| IPC | `ipc-dispatch.ts`: registered channels only, sender = top-level frame of an app window on `app://renderer`, zod argument tuples, error codes | Add a mandatory `permission` per route and a session check in the same dispatcher. Routes without a permission declaration fail to register (type error + runtime test) |
| Database | SQLCipher, OS-protected key (async `safeStorage`), forward-only migrations, `0001_foundation` frozen | New migration `0002_security`. No change to 0001 |
| Write path | `recordChange()` (outbox + audit, one transaction), `userId` currently always `null` | Real user ids from the session. Synchronised Phase 2 tables use `recordChange` |
| Audit | Per-device hash chain, anchors, `details` = ids and field names only | New `auth.*`, `user.*`, `backup.*`, `restore.*` actions. Anchors written into every backup manifest (T2.16) |
| Preferences | Workstation `ui.preferences` in `app_setting` | Becomes the *workstation default* (setup and login screens); per-user preferences added |
| Renderer | HashRouter, `PlannedModulePage` for unbuilt modules | Route guard: `setup → login → app`, lock overlay that unmounts data pages |
| Diagnostics | Local log, codes only | New events: `setup_completed`, `backup_created/failed`, `restore_completed/failed`, `integrity_failed` |
| Known follow-ups | T1.28 (one-off Chromium request), T1.29 (empty default dir), T2.16, T2.17, T2.18 | T2.16/T2.17/T2.18 are resolved by the backup design (§6). T1.28/T1.29 stay P2 |

Spikes run for this plan (scratch directory, nothing committed):
- `@node-rs/argon2` 2.2.2 loads and hashes correctly in Node 22 (tests) **and in Electron 45's
  runtime**. Argon2id m=64 MiB, t=3, p=1 takes ≈ 65–75 ms on the CI-class Linux machine; expected
  0.3–0.8 s on an older clinic PC. Node's built-in `crypto.argon2` is not usable (absent in Node 22).
- `VACUUM INTO` on the SQLCipher database writes an **encrypted** copy (same key), never plaintext;
  `PRAGMA rekey` re-encrypts it under a new key and `integrity_check` passes. The online backup API
  refuses encrypted→plain copies. This makes a backup pipeline possible in which **no unencrypted
  database ever touches the disk**.

## 3. Roles and permission model

### 3.1 Principles
- **Deny by default.** A permission is either granted by one of the user's roles or refused.
- **Enforced in the main process only.** The renderer hides what the user cannot use, but hiding is
  cosmetic; tests call IPC directly.
- **Medical secrecy first.** The administrator role manages the system, not patients: it has no
  access to clinical data by default. A clinic owner who is also the dentist holds both roles.
- One user may hold several roles; effective permissions are the union.
- Roles and their permissions are defined **in code** (`@dcm/shared/src/auth/permissions.ts`),
  versioned and reviewed like any other code, identical on every computer. Only the user→role
  assignment is data. Custom roles and per-user overrides are deferred (§1).

### 3.2 Permission catalogue

Defined now for every module so the matrix is reviewed once and tested exhaustively; channels of
later phases must reference these codes.

| Code | Meaning |
|---|---|
| `patient.admin.read` / `patient.admin.write` | Identity, contact, insurance, file number |
| `clinical.read` / `clinical.write` | Medical history, allergies, odontogram, notes, plans, procedures, clinical documents |
| `appointment.read` / `appointment.write` | Calendar, waiting list |
| `finance.invoice.read` / `finance.invoice.issue` | Invoices and credit notes |
| `finance.payment.record` / `finance.payment.reverse` | Payments and reversals |
| `finance.cash.close` | Daily cash closing |
| `finance.reports` | Revenue and outstanding reports |
| `inventory.read` / `inventory.write` | Stock |
| `admin.users` | Create/disable users, assign roles, reset passwords |
| `admin.settings` | Clinic profile, security settings, backup destinations |
| `admin.audit` | Audit log viewer and chain verification |
| `admin.backup.run` | Run and verify backups |
| `admin.backup.restore` | Restore (destructive) |
| `admin.recovery` | View recovery status, rotate the recovery code |
| *(implicit for every logged-in user)* | Own profile, own password, own preferences, lock, logout |

### 3.3 Default matrix **[confirm — Q-L6 legal confirmation still required before real data]**

| Permission | Dentist | Receptionist | Administrator |
|---|:-:|:-:|:-:|
| patient.admin.read / write | ✓ / ✓ | ✓ / ✓ | — |
| clinical.read / write | ✓ / ✓ | — | — |
| appointment.read / write | ✓ / ✓ | ✓ / ✓ | — |
| finance.invoice.read / issue | ✓ / ✓ | ✓ / ✓ | — |
| finance.payment.record | ✓ | ✓ | — |
| finance.payment.reverse | ✓ | — | — |
| finance.cash.close | ✓ | ✓ | — |
| finance.reports | ✓ | — | — |
| inventory.read / write | ✓ / ✓ | ✓ / ✓ | — |
| admin.users / settings / audit | — | — | ✓ |
| admin.backup.run | — | — | ✓ |
| admin.backup.restore | — | — | ✓ |
| admin.recovery | — | — | ✓ |

Points for the reviewer: (a) receptionists issue invoices, whose lines name procedures (minimal
clinical information) — acceptable? (b) the administrator sees no patient data at all; reports
for a non-dentist office manager would need `finance.reports` — grant it? (c) an "assistant" role
(chairside, clinical read) is listed in REQUIREMENTS §2 but not requested now — add later?

### 3.4 Enforcement
```ts
route({ channel: 'users:create', permission: 'admin.users', reauth: true,
        args: z.tuple([CreateUserInput]), run: (ctx, input) => ... })
```
- Dispatcher order: registered channel → trusted sender (Phase 1) → **session state**
  (`setup` / `anonymous` / `active` / `locked`) → **permission** → **recent re-authentication** for
  sensitive routes → argument schema → handler. Each refusal is a stable code
  (`not_authenticated`, `session_locked`, `forbidden`, `reauth_required`) and is audited
  (`auth.denied`, with channel and permission, never arguments).
- The handler receives `ctx.user` (id, roles, permissions) from the main process. The renderer
  never sends a user id, role or token: **there is no session token in the renderer to steal**.
  The session is bound to the window's `webContents` in the main process.
- Permissions are re-read from the database on every call (a few rows; cached per call), so
  disabling a user or removing a role takes effect on the next call, not the next login.
- Public routes (no session needed) are an explicit, short, reviewed list: app info, workstation
  language, setup routes (only while setup is incomplete), login, restore-from-backup (only from the
  first-run and recovery screens).

## 4. Database design — migration `0002_security`

⇄ = synchronised (sync columns from DATABASE_SCHEMA §1, written through `recordChange`). Local tables
are never synchronised. All timestamps UTC ISO.

| Table | ⇄ / policy | Columns (essential) | Notes |
|---|---|---|---|
| `clinic` | local singleton | `singleton=1, clinic_id (UUIDv7), created_at, setup_completed_at` | `clinic_id` identifies the clinic in backups and, later, sync registration |
| `clinic_profile` | ⇄ field-merge | `id, name_fr, name_ar, address_fr, address_ar, city, phone, email, tax_id, cnam_convention_number` | Validated with zod; Arabic/Latin fields both optional except one name |
| `user_account` | ⇄ manual-review | `id, username UNIQUE, display_name, status (active/disabled), must_change_password, password_changed_at` | `username`: NFKC, lower-case, `[a-z0-9._-]{3,32}` (Latin only, avoids look-alike characters); `display_name` any script |
| `user_credential` | ⇄ manual-review | `user_id PK, password_hash (PHC string), updated_at` | Separate table: user listing queries never select hashes. Hash never leaves the main process (output schemas are strict) |
| `user_role` | ⇄ manual-review | `user_id, role_code CHECK IN ('dentist','receptionist','administrator'), granted_by, granted_at, deleted_at` | Composite key `(user_id, role_code)` |
| `user_preference` | ⇄ field-merge | `user_id PK, language, theme, updated_at` | New entity in `ENTITY_REGISTRY` (`dataClass: 'preference'`) |
| `login_throttle` | local | `username_key PK, failed_count, last_failed_at, locked_until` | Keyed by normalised username, also for unknown usernames |
| `auth_session` | local | `id, user_id, started_at, last_activity_at, locked_at, ended_at, end_reason` | History only; the live session lives in main-process memory |
| `recovery_key` | local | `key_id PK, kdf JSON (argon2id params, salt), wrapped_bmk (nonce, ciphertext, tag), bmk (raw 32 bytes), created_at, retired_at` | See §6.2. `bmk` is protected by the database encryption. One active row |
| `backup_destination` | local | `id, path, label, schedule (daily time / manual), keep_daily, keep_weekly, keep_monthly, enabled` | |
| `backup_record` | local | `id, destination_id, file_name, created_at, size, sha256, schema_version, status (created/verified/failed), verified_at, error_code` | Feeds the dashboard status (FR-DOC-5) |

`app_setting` gains `security.idle_lock_minutes` (default 5, range 1–30) and
`security.max_session_hours` (default 12) **[confirm]**.

Sync note: until Phase 6 these tables live on one computer only. The sync contract changes now
(new `user_preference` entity, `security` data class policies) so Phase 6 needs no schema rewrite.

## 5. Authentication

### 5.1 Password hashing
- **Argon2id** via `@node-rs/argon2` (N-API prebuilt binaries for Windows x64, macOS x64/arm64,
  Linux; no compiler on build machines; loads in Node and Electron — verified). New dependency,
  ADR entry required. Fallback if it ever fails on a platform: Node's built-in `scrypt`
  (N=2^17, r=8, p=1), same PHC-style storage.
- Parameters: m = 64 MiB, t = 3, p = 1, 16-byte random salt, 32-byte output; stored as a PHC string,
  so parameters can be raised later and old hashes are upgraded transparently at the next login.
  Calibration test asserts 150 ms ≤ hash time ≤ 1.5 s on CI runners.
- Passwords are normalised to Unicode NFC before hashing (an Arabic or accented password typed on
  macOS and on Windows must match).
- Hashing runs on the libuv thread pool (non-blocking). Unknown usernames still trigger a full
  verification against a fixed dummy hash, so response time does not reveal whether a user exists.

### 5.2 Password policy (NIST SP 800-63B style) **[confirm]**
Minimum 12 characters, maximum 128, any characters (spaces, Arabic allowed); rejected if it equals
or contains the username or clinic name, or appears in a bundled list of common passwords (local
file, no network). No forced composition rules or periodic expiry. Temporary passwords set by an
administrator force a change at next login. Strength hint shown in all three languages.

### 5.3 Throttling and lockout
After 5 consecutive failures for a username: locked for 1 min, then doubling up to 30 min
(per username, per workstation, persisted in `login_throttle` so restarting the app does not reset
it). Administrators can unlock. A successful login resets the counter. Same generic error for
wrong user, wrong password and disabled account (`invalid_credentials`); lockout is reported as
`locked_until` without confirming the account exists. All attempts audited (`auth.login_failed`
stores the user id if the username exists, never the typed username or password).

### 5.4 Sessions, inactivity lock and re-authentication
- One session per application window, held in main-process memory; `auth_session` keeps history.
- **Idle lock** uses `powerMonitor.getSystemIdleTime()` (OS-level idle time — cannot be faked by
  the renderer), checked every 15 s; also locks immediately on the OS `lock-screen` and `suspend`
  events. Default 5 min.
- **Locked state:** every data channel returns `session_locked`; the renderer navigates to the
  lock screen, which unmounts all pages (no patient data left in the DOM) and shows only the user's
  display name. Unlock requires the same user's password; "switch user" ends the session.
- **Maximum session age** 12 h → full logout.
- **Re-authentication ("sudo")**: restore, recovery-code rotation, role changes and resetting another
  user's password require the current user's password within the last 5 minutes.
- Disabling a user or removing their last role ends their session at the next call.

### 5.5 Quick unlock PIN (Q-B9) — designed, not built until Q-B9 is answered
Optional 6-digit PIN per user, Argon2id-hashed, valid only to unlock the *same* user's locked
session on the *same* workstation, 3 attempts then full password required. Never valid for login.

### 5.6 Account invariants (tested)
- At least one active administrator always exists: disabling, demoting or deleting the last one is
  refused (`last_administrator`).
- Users cannot remove their own administrator role or disable themselves.
- Accounts are never deleted (audit trail references them); they are disabled.

## 6. Backup and restore architecture

### 6.1 Requirements addressed
Works on Windows and macOS; restorable on a **different computer, a different OS account and a
different operating system**; never depends on DPAPI, the Keychain or Chromium's `Local State`;
no cloud; no plaintext on disk; tamper-evident; verified after writing; crash-safe restore.

### 6.2 Key hierarchy
```
Recovery code (shown once at setup, printed, kept by the clinic owner)
   │ Argon2id (m=64 MiB, t=3, salt per key)  → KEK
   ▼
Backup master key BMK (random 256-bit)  ── stored (a) wrapped by KEK in recovery_key and in every backup header
   │                                       (b) raw inside the encrypted database, so scheduled backups need no input
   │ AES-256-GCM wrap
   ▼
Per-backup data key DEK (random 256-bit) → encrypts the backup stream
Snapshot key SK (random 256-bit)         → the SQLCipher key of the database snapshot inside the backup
```
- **Recovery code:** 125 random bits as 25 Crockford base32 characters in 5 groups
  (`K7Q2M-9XH4T-…`), plus a check character per group to catch typos. Latin letters and digits only,
  so it can be typed on any keyboard. It is the only thing needed, with the backup file, to restore
  anywhere.
- The OS-protected database key (Phase 1) is **not** in the backup and is not needed for restore:
  the restored database is re-keyed with a new OS-protected key on the target computer. This
  resolves T2.18 (`Local State` dependency) by design.
- Rotating the recovery code re-wraps the same BMK; older backups still need the **old** code.
  The UI says so and offers to create a new backup immediately.
- **Document storage change (affects Phase 3 docs):** patient documents will be encrypted with a
  random document key stored *inside* the database, not derived from the OS-bound database key as
  DATABASE_SCHEMA §3 currently says, so documents remain readable after a restore.

### 6.3 Backup file format v1 (`*.dcmbackup`)
```
"DCMBKP" 0x00 0x01                 magic + format version
u32 header_length, header (canonical JSON, authenticated):
  backup_id, clinic_id, source_device_id, created_at, app_version, schema_version,
  key_id, kdf {alg, m, t, p, salt}, wrapped_bmk {nonce, ct, tag},
  wrapped_dek {nonce, ct, tag}  (AAD = SHA-256(header without wrapped_dek)), chunk_size
body: sequence of chunks, each AES-256-GCM(DEK, nonce = prefix ‖ counter,
      AAD = header hash ‖ counter ‖ is_last)
```
- Chunked authenticated encryption (STREAM construction): any modified, reordered, removed,
  appended or truncated chunk fails authentication; memory use is constant (1 MiB chunks).
- Plaintext of the stream is a simple container: `manifest.json` first (parts with name, size,
  SHA-256; table row counts; **audit anchors per device** (T2.16); snapshot key SK), then
  `database.sqlite` (the snapshot, itself SQLCipher-encrypted with SK), then `documents/…`
  (from Phase 3).
- No new dependency: Node `crypto` (AES-256-GCM, HKDF, randomBytes) + `@node-rs/argon2`.

### 6.4 Creating a backup
1. `VACUUM INTO` a temporary file in the data directory → consistent snapshot, already encrypted
   (verified by spike); WAL lets the clinic keep working meanwhile.
2. `PRAGMA rekey` the snapshot to a fresh SK; run `integrity_check` on it.
3. Stream header + encrypted chunks to `<destination>/<name>.dcmbackup.partial`, `fsync`.
4. **Verify by reading back** from the destination: authenticate every chunk, check manifest hashes.
5. Rename to `.dcmbackup`; record in `backup_record`; delete the temporary snapshot; prune old
   generations (default keep 7 daily, 4 weekly, 12 monthly **[confirm, Q-B11]**).
- File name: `clinic-<clinicShortId>-<UTC timestamp>-<deviceShortId>.dcmbackup` (no patient data).
- Destinations: any folder the administrator chooses (external USB disk, network share). A backup
  file on a network share is fine; the *live* database is never placed there.
- Schedule: daily at a configured time while the app runs, and on quit if the last successful
  backup is older than 24 h (with a "skip" button). Missing/failed backups appear on the dashboard
  and in the notification area (FR-DOC-5). **Limitation:** no backup runs while the app is closed.

### 6.5 Restoring
Entry points: first-run screen ("Restore from a backup"), the recovery screen shown when the local
database cannot be opened (§8), and Administration → Backups (requires `admin.backup.restore` and
re-authentication).
1. Read and authenticate the header; unwrap BMK with the recovery code (or with the local BMK if
   the key id matches, when restoring inside the same installation).
2. Stream-decrypt into a temporary directory next to the data directory; check every part's
   SHA-256 against the manifest.
3. Open the snapshot with SK, `PRAGMA rekey` to this computer's database key (creating a new
   OS-protected key on a fresh computer), `integrity_check`, apply forward migrations if the backup
   is older; **refuse** if it was made by a newer schema (`backup_from_newer_version`).
4. Verify the audit chains against the manifest anchors; mismatch → restore blocked with
   `audit_anchor_mismatch` (tampered backup).
5. **New device identity** (T2.17): the restored database gets a new `device_id`; the old one is
   recorded in the audit (`restore.completed`, `previous_device_id`) and treated as retired.
6. Atomic swap with a journal file: `clinic.db` → `clinic.db.pre-restore-<ts>` (kept, encrypted,
   until the next successful start), new database → `clinic.db`. If the app is killed at any point,
   startup reads the journal and either completes or rolls back the swap. Then the app restarts to
   the login screen. Users and passwords are those contained in the backup.
- A backup from another clinic (`clinic_id` differs) requires explicit confirmation.

## 7. First-run clinic setup

Shown only while `clinic.setup_completed_at` is null. Setup channels refuse to run once an
administrator exists (prevents re-running setup to take over an installed clinic). Progress is
saved after each step; closing the app resumes where it stopped.

| Step | Content | Validation / security |
|---|---|---|
| 0. Language | Français / العربية / English (sets the workstation default and RTL immediately) | — |
| 1. Start | **Set up a new clinic** · **Restore from a backup** (→ §6.5). Joining an existing clinic over the network is Phase 6 and is not shown | — |
| 2. Clinic profile | Name (fr and/or ar), address, city, phone, e-mail, matricule fiscal, CNAM convention number (optional) | zod; all in all three languages |
| 3. First administrator | Display name, username, password + confirmation; checkbox "I am also the dentist" (adds the dentist role) | Policy §5.2; Argon2id |
| 4. Recovery code | Generated and displayed once; print (local print dialog) or copy by hand; confirm by typing 2 random groups; explicit acknowledgement that losing it and the computer means losing the data | Code never stored in plaintext; never logged |
| 5. Backup destination | Choose a folder (recommended: external disk), run the first backup and verify it; may be skipped (dashboard then warns) | Write-test of the folder |
| 6. Done | → login screen | `setup.completed` audited |

## 8. Startup integrity and recovery screen (T2.11)
`PRAGMA quick_check` at every start; full `integrity_check` weekly and after an unclean shutdown.
If the database cannot be opened (wrong key, key file missing, corruption, failed migration) the
app shows a **recovery screen** instead of the generic error dialog: explanation in fr/ar/en, the
error code, "Restore from a backup", and where the diagnostic log is. No login is possible there,
and nothing but restore is offered.

## 9. Per-user language and theme
- Workstation default (existing `app_setting.ui.preferences`): used by setup, login and recovery
  screens; changed in setup step 0 or by an administrator.
- After login the user's `user_preference` applies immediately (language, direction, theme); the
  existing live-switch mechanism is reused. Changing language/theme in Settings updates only the
  current user. On logout the workstation default is restored; the lock screen keeps the user's
  language.
- Users without a preference row inherit the workstation default.
- E2E: two users, one French light, one Arabic dark; log in/out in turn; `dir`, `lang` and theme
  follow the user; the sidebar sits on the right in Arabic.

## 10. Offline and multi-computer behaviour
Everything in this phase works without any network. Until Phase 6, each workstation has its own
users, roles and recovery code; setting up a second computer creates a separate dataset
(documented; the UI says so). Usernames are unique per workstation; cross-device username
collisions will surface as manual-review conflicts in Phase 6.

## 11. IPC contract additions (all zod-validated, strict output schemas)
`setup:status/saveProfile/createAdministrator/generateRecoveryCode/confirmRecoveryCode/complete`,
`auth:login/logout/lock/unlock/changePassword/reauthenticate/session`,
`users:list/create/update/disable/enable/resetPassword/setRoles/unlock`,
`preferences:getMine/setMine/getWorkstation/setWorkstation`, `clinic:get/update`,
`backup:status/listDestinations/saveDestination/chooseFolder/runNow/list/verify`,
`restore:inspect/start`, `recovery:status/rotate/resetAdministratorPassword`, `audit:list/verify`.
Output schemas never contain password hashes, the BMK, SK, DEK or recovery code (tested by
scanning every response schema for those field names, and every response in E2E).

## 12. Security tests

| # | Test | Level |
|---|---|---|
| S1 | The raw decrypted database contains no plaintext password (search for the typed password bytes); hash is PHC Argon2id with configured parameters | unit |
| S2 | Wrong user / wrong password / disabled user give the same error; unknown user still runs a full hash (timing within tolerance) | unit |
| S3 | Lockout after 5 failures, doubling backoff, persists across restart, admin unlock, reset on success | unit |
| S4 | **Authorization matrix:** for every registered channel × {no session, locked, each role, multi-role} the result is exactly the matrix outcome; a channel without permission cannot be registered | unit (generated) + E2E sample |
| S5 | Role removal / user disable takes effect on the next call; last-administrator and self-demotion invariants | unit |
| S6 | Setup channels refuse after setup; concurrent "create first admin" calls create exactly one | unit |
| S7 | Idle lock with a fake idle clock, OS lock-screen event, max session age; locked session refuses every data channel; lock screen leaves no page content in the DOM | unit + E2E |
| S8 | Re-authentication required for sensitive routes; expires after 5 min | unit |
| S9 | No response, log line, diagnostic event or audit `details` contains a password, hash, key or recovery code | unit + E2E scan |
| S10 | Backup tamper suite: flip a byte in header / any chunk / tag; truncate; append; swap two chunks; replace header from another backup → restore refused | unit |
| S11 | Wrong recovery code refused (no partial output); recovery code typo detected by check characters | unit |
| S12 | No plaintext on disk: backup file and every temporary file during backup and restore contain no SQLite header and no marker value | unit |
| S13 | Round trip: database with synthetic marker data → backup → restore into a fresh data directory with a **different OS key** → identical table contents, valid audit chains, new device id | unit + E2E |
| S14 | **Cross-OS CI:** Windows job creates a backup (artifact) → macOS and Linux jobs restore it; and macOS → Windows | CI |
| S15 | Restore from a newer schema refused; older schema migrated | unit |
| S16 | Audit anchor mismatch (truncated chain in a forged backup) blocks restore | unit |
| S17 | Interrupted restore: child process killed at each step of the swap → next start completes or rolls back, never a missing or mixed database | integration (crash fixture, as Phase 1) |
| S18 | Interrupted backup leaves only a `.partial` file, cleaned next run; failed verification never produces a `.dcmbackup` | integration |
| S19 | Per-user language/theme switch on login/logout, RTL layout | E2E |
| S20 | Full first-run wizard in French and in Arabic, then login, lock, unlock | E2E (all OSes) |

## 13. Recovery scenarios (documented in the user guide, each with a test where automatable)

| Situation | Procedure | Test |
|---|---|---|
| A user forgot their password | Administrator resets it (temporary password, change forced) | S5 |
| An administrator forgot their password, another admin exists | The other administrator resets it | S5 |
| All administrators forgot their passwords | Login screen → "Forgot administrator password" → recovery code → set a new password for one administrator (audited) | unit |
| Recovery code lost, an admin can still log in | Rotate the code; make a new backup immediately (old backups still need the old code) | unit |
| Recovery code lost **and** no admin can log in | Not recoverable by design — stated clearly at setup | — |
| Computer stolen | Database unreadable without the OS account; restore last backup on a new computer; change all passwords | S13 |
| Disk failure / new computer / Windows reinstalled (OS key lost) | Install app → "Restore from a backup" → recovery code | S13, S14 |
| Moving from Windows to macOS (or back) | Same as above | S14 |
| Database corrupted or key file lost | Recovery screen → restore | §8, S13 |
| Power cut during backup | Partial file ignored, next backup proceeds | S18 |
| Power cut during restore | Journal completes or rolls back at next start | S17 |
| Backup disk damaged | Verification failure is reported; older generations and other destinations remain | S10, S18 |
| Ransomware on the workstation | Keep one backup disk disconnected and rotated (Q-B11) | process |

## 14. Work breakdown (proposed pull requests)

**PR 2a — Accounts, authorization, setup (P0)**
T2.1 migration `0002_security` · T2.2 Argon2id + policy + throttling · T2.5 permission catalogue,
matrix, dispatcher enforcement, matrix tests · T2.6 matrix documented · T2.4 login, sessions, idle
lock, re-auth, lock screen · T2.3 setup wizard (steps 0–4, 6) incl. recovery code and BMK · T2.8
per-user preferences · T2.9 users administration screen · i18n fr/ar/en for all of it.

**PR 2b — Backup, restore, recovery (P0)**
T2.7 backup format, writer, verifier, scheduler, destinations, retention, dashboard status ·
restore pipeline with journal and new device id (T2.17) · anchors in manifests (T2.16) · T2.11
integrity check and recovery screen · administrator recovery via code · setup step 5 · cross-OS CI
round-trip job.

**PR 2c — Administration completeness (P1/P2)**
T2.10 audit log viewer with chain verification · clinic profile editing · security settings ·
T2.12 shared form/toast components · T2.13 Dependabot and `npm audit` job · documentation
(user guide fr, admin recovery guide).

Each PR: tests on all three OSes, docs updated (ARCHITECTURE ADR for `@node-rs/argon2`, SECURITY_REVIEW
threats T3–T6 updated, DATABASE_SCHEMA, USER_GUIDE), TASKS/ROADMAP/CHANGELOG.

## 15. Dependencies
| Package | Why | Alternatives considered |
|---|---|---|
| `@node-rs/argon2` | Memory-hard password hashing and recovery-code KDF; N-API prebuilds (no toolchain), works in Node 22 and Electron 45 (spike) | `argon2` (node-gyp build), Node `crypto.argon2` (absent in Node 22), `scrypt` (kept as fallback) |

No other new runtime dependency is planned (crypto from Node; container format self-written and
fully tested; common-password list bundled as a data file).

## 16. Decisions requested from the reviewer
1. Default permission matrix §3.3 and points (a)–(c); Q-L6 remains open for legal confirmation.
2. Password policy §5.2 (12 characters minimum, no composition rules).
3. Idle lock 5 min, maximum session 12 h.
4. Recovery code held by the clinic owner; no recovery without it if every administrator is locked out.
5. Backup retention 7 daily / 4 weekly / 12 monthly; backups only while the app runs.
6. PIN quick unlock deferred until Q-B9 is answered.
7. Splitting Phase 2 into the three pull requests of §14.
