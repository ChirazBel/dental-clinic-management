# Phase 2 technical plan — Authentication, user management, clinic setup, backup and restore

Status: **approved by the clinic owner on 2026-12-21, with the modifications recorded in §16.**
Implementation proceeds in three pull requests (§14), starting with PR 2a.

**Real patient data stays disabled** until the security review and the Tunisian legal requirements
(SECURITY_REVIEW.md §6, OPEN_QUESTIONS.md Q-L1, Q-L2, Q-L4, Q-L6) have been reviewed. Phase 2 is built
and tested with synthetic data only.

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
- **Administration is separate from clinical care.** The administrator role manages the system,
  not patients: it has no access to patient or clinical data. A clinic owner who is also a dentist
  holds both roles; effective permissions are the union of a user's roles.
- **Medical secrecy.** Only clinical roles (dentist, dental assistant) can reach medical history,
  allergies, odontograms, clinical notes, treatment plans and clinical documents.
- Roles and their base permissions are defined **in code** (`@dcm/shared/src/auth/permissions.ts`),
  versioned and reviewed, identical on every computer. Data holds only (a) which roles a user has and
  (b) the clinic's choice of optional clinical permissions for the dental assistant (§3.4).
- Fully offline: authentication and authorisation need no server, network or cloud service.

### 3.2 Roles
| Code | Role (fr / ar / en) | Purpose |
|---|---|---|
| `dentist` | Médecin dentiste / طبيب أسنان / Dentist | Clinical care, treatment, finance oversight |
| `assistant` | Assistant(e) dentaire / مساعد(ة) طبيب الأسنان / Dental assistant | Assists with treatment; clinical access configurable by the clinic |
| `receptionist` | Réceptionniste / موظف(ة) الاستقبال / Receptionist | Patient registration, contact details, appointments, invoices, payments |
| `administrator` | Administrateur / مسؤول النظام / Administrator | Users, settings, audit, backups, recovery — no patient data |

### 3.3 Permission catalogue
Defined now for every module so the matrix is reviewed once and tested exhaustively; channels of
later phases must use these codes. Clinical access is split so that each exclusion can be tested.

| Code | Covers |
|---|---|
| `patient.admin.read` / `.write` | Identity, contact details, insurance, file number (registration) |
| `patient.merge` | Merging two files of one patient, and separating them (added in Phase 3, T3.10) |
| `clinical.history.read` / `.write` | Medical history questionnaire **and allergies** |
| `clinical.chart.read` / `.write` | Odontogram, tooth conditions, procedures performed |
| `clinical.notes.read` / `.write` | Clinical examinations and notes (append-only) |
| `clinical.plan.read` / `.write` | Treatment plans and estimates |
| `clinical.documents.read` / `.write` | Clinical documents and images (X-rays, photos) |
| `appointment.read` / `.write` | Calendar, waiting list |
| `finance.invoice.read` / `.issue` | Invoices and credit notes |
| `finance.payment.record` | Recording payments |
| `finance.payment.reverse` | Reversing a payment |
| `finance.cash.close` | Daily cash closing |
| `finance.reports` | Revenue and outstanding-balance reports |
| `inventory.read` / `.write` | Stock |
| `admin.users` | Create/disable users, assign roles, reset passwords, unlock accounts |
| `admin.settings` | Clinic profile, security settings, assistant clinical access, backup destinations |
| `admin.audit` | Audit log viewer and chain verification |
| `admin.backup.run` | Run, verify and configure backups |
| `admin.backup.restore` | Restore (destructive) |
| `admin.recovery` | Recovery-code status and rotation |
| *(implicit for every logged-in user)* | Own profile, own password, own preferences, lock, logout, dashboard status cards |

### 3.4 Permission matrix (approved; Q-L6 legal confirmation still required before real data)

✓ = granted by default · ○ = off by default, can be enabled by an administrator for the dental
assistant role (`admin.settings`) · — = never granted to this role.

| Permission | Dentist | Dental assistant | Receptionist | Administrator |
|---|:-:|:-:|:-:|:-:|
| patient.admin.read | ✓ | ✓ | ✓ | — |
| patient.admin.write | ✓ | — | ✓ | — |
| patient.merge (Phase 3, Q-B20) | ✓ | — | — | — |
| clinical.history.read (incl. allergies) | ✓ | ✓ | — | — |
| clinical.history.write | ✓ | ○ | — | — |
| clinical.chart.read | ✓ | ✓ | — | — |
| clinical.chart.write | ✓ | ○ | — | — |
| clinical.notes.read | ✓ | ✓ | — | — |
| clinical.notes.write | ✓ | ○ | — | — |
| clinical.plan.read | ✓ | ✓ | — | — |
| clinical.plan.write | ✓ | — | — | — |
| clinical.documents.read | ✓ | ✓ | — | — |
| clinical.documents.write | ✓ | ✓ | — | — |
| appointment.read | ✓ | ✓ | ✓ | — |
| appointment.write | ✓ | — | ✓ | — |
| finance.invoice.read / issue | ✓ / ✓ | — | ✓ / ✓ | — |
| finance.payment.record | ✓ | — | ✓ | — |
| finance.payment.reverse | ✓ | — | — | — |
| finance.cash.close | ✓ | — | — | — |
| finance.reports | ✓ | — | — | — |
| inventory.read / write | ✓ / ✓ | ✓ / ✓ | — | — |
| admin.users / settings / audit | — | — | — | ✓ |
| admin.backup.run / restore | — | — | — | ✓ |
| admin.recovery | — | — | — | ✓ |

Notes:
- **Dental assistant:** by default reads what is needed at the chair (medical history and allergies,
  odontogram, notes, treatment plan) and can add clinical images. Writing history, charting or
  notes can be enabled per clinic (○). The setting can only toggle these three `clinical.*.write`
  permissions: finance, administration and backup permissions can never be given to the assistant
  role (enforced in code and tested). Changes are audited and take effect on the next call.
- **Receptionist:** registration, contact details, appointments, invoices and payment recording only.
  No medical history, allergies, odontograms, clinical notes, plans or clinical documents. Invoice
  lines name the billed procedure (needed for the invoice) but give no access to the clinical record.
  Reversing payments, cash closing and stock are not granted by default (not part of the approved
  receptionist scope).
- **Administrator:** no patient or clinical data at all. The dashboard's backup and recovery status
  cards are visible to every logged-in user (they contain no patient data); actions on them require
  the administrator permissions.

### 3.5 Enforcement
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
- Effective permissions are recomputed on every call (base matrix + assistant settings + current
  roles), so disabling a user, removing a role or changing assistant access applies to the next call.
- Public routes (no session needed) are an explicit, short, reviewed list: app info, workstation
  language, setup routes (only while setup is incomplete), login, administrator recovery with the
  recovery code, restore-from-backup (only from the first-run and recovery screens).

## 4. Database design — migration `0002_security`

⇄ = synchronised (sync columns from DATABASE_SCHEMA §1, written through `recordChange`). Local tables
are never synchronised. All timestamps UTC ISO.

| Table | ⇄ / policy | Columns (essential) | Notes |
|---|---|---|---|
| `clinic` | local singleton | `singleton=1, clinic_id (UUIDv7), created_at, setup_completed_at` | `clinic_id` identifies the clinic in backups and, later, sync registration |
| `clinic_profile` | ⇄ field-merge | `id, name_fr, name_ar, address_fr, address_ar, city, phone, email, tax_id, cnam_convention_number` | Validated with zod; Arabic/Latin fields both optional except one name |
| `user_account` | ⇄ manual-review | `id, username UNIQUE, display_name, status (active/disabled), must_change_password, password_changed_at` | `username`: NFKC, lower-case, `[a-z0-9._-]{3,32}` (Latin only, avoids look-alike characters); `display_name` any script |
| `user_credential` | ⇄ manual-review | `user_id PK, password_hash (PHC string), updated_at` | Separate table: user listing queries never select hashes. Hash never leaves the main process (output schemas are strict) |
| `user_role` | ⇄ manual-review | `user_id, role_code CHECK IN ('dentist','assistant','receptionist','administrator'), granted_by, granted_at, deleted_at` | Composite key `(user_id, role_code)` |
| `user_preference` | ⇄ field-merge | `user_id PK, language, theme, updated_at` | New entity in `ENTITY_REGISTRY` (`dataClass: 'preference'`) |
| `role_option` | ⇄ field-merge | `role_code, permission, enabled, updated_by, updated_at` | Optional permissions per role; only the allow-listed pairs of §3.4 (assistant × three `clinical.*.write`) are accepted |
| `login_throttle` | local | `username_key PK, failed_count, last_failed_at, locked_until` | Keyed by normalised username, also for unknown usernames |
| `auth_session` | local | `id, user_id, started_at, last_activity_at, locked_at, ended_at, end_reason` | History only; the live session lives in main-process memory |
| `recovery_key` | local | `key_id PK, kdf JSON (argon2id params, salt), wrapped_bmk (nonce, ciphertext, tag), bmk (raw 32 bytes), created_at, acknowledged_at, retired_at` | See §6.2. `bmk` is protected by the database encryption. One confirmed and at most one pending row: a new code replaces the old one only once confirmed (verification pass, 2026-12-21) |
| `backup_destination` | local | `id, path, label, schedule (daily time / manual), keep_daily, keep_weekly, keep_monthly, enabled` | |
| `backup_record` | local | `id, destination_id, file_name, created_at, size, sha256, schema_version, status (created/verified/failed), verified_at, error_code` | Feeds the dashboard status (FR-DOC-5) |

`app_setting` gains `security.idle_lock_minutes` (default 5, range 1–30) and
`security.max_session_hours` (default 12) .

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
  Hashing takes about 65–75 ms on a CI-class machine (measured). No timing assertion is used in
  tests (a lower bound would be flaky across runners); the parameters themselves are asserted.
- Passwords are normalised to Unicode NFC before hashing (an Arabic or accented password typed on
  macOS and on Windows must match).
- Hashing runs on the libuv thread pool (non-blocking). Unknown usernames still trigger a full
  verification against a fixed dummy hash, so response time does not reveal whether a user exists.

### 5.2 Password policy (NIST SP 800-63B style) 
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
- **Custody of the recovery code (approved requirement):** the clinic owner must keep the recovery
  code **securely outside the computer** — printed and stored in a safe, or in another protected place
  away from the workstation and away from the backup disks. It must never be saved in a file on the
  computer, in an e-mail or in a photo on a phone that is not protected. Setup, the recovery screen,
  the user guide and the dashboard repeat this. **If the recovery code is lost and nobody can log in
  as an administrator any more, the data cannot be recovered by anyone — not by the clinic, not by
  the developers.** This is the deliberate consequence of encryption without a back door, and it is
  stated in all three languages before setup can finish.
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

> Since T3.15, automatic backups keep the documents next to the file (format 2): see
> [DATABASE_SCHEMA.md §5](DATABASE_SCHEMA.md) and ADR-24.

### 6.4 Creating a backup
1. `VACUUM INTO` a temporary file in the data directory → consistent snapshot, already encrypted
   (verified by spike); WAL lets the clinic keep working meanwhile.
2. `PRAGMA rekey` the snapshot to a fresh SK; run `integrity_check` on it.
3. Stream header + encrypted chunks to `<destination>/<name>.dcmbackup.partial`, `fsync`.
4. **Verify by reading back** from the destination: authenticate every chunk, check manifest hashes.
5. Rename to `.dcmbackup`; record in `backup_record`; delete the temporary snapshot; prune old
   generations (default keep 7 daily, 4 weekly, 12 monthly (approved)).
- File name: `clinic-<clinicShortId>-<UTC timestamp>-<deviceShortId>.dcmbackup` (no patient data).
- Destinations: any folder the administrator chooses (external USB disk, network share). A backup
  file on a network share is fine; the *live* database is never placed there.
- **Manual backups at any time:** "Back up now" (administrator) runs the same pipeline immediately,
  to any configured destination; manual backups are kept outside the automatic rotation.
- Schedule: daily at a configured time while the app runs, and on quit if the last successful
  backup is older than 24 h (with a "skip" button). Missing/failed backups appear on the dashboard
  (§9a) and in the notification area (FR-DOC-5). **Limitation:** no backup runs while the app is closed.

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
| 3. First administrator | Display name, username, password + confirmation; checkbox "I am also the dentist" (adds the dentist role; the two roles stay separate) | Policy §5.2; Argon2id |
| 4. Recovery code | Generated and displayed once; print (local print dialog) or copy by hand; confirm by typing 2 random groups. The screen states that the code must be kept **securely outside the computer** (safe, sealed envelope), never in a file, e-mail or unprotected phone photo, and that **if the code is lost and no administrator can log in, nobody can recover the data**; the owner must tick an acknowledgement before continuing | Code never stored in plaintext; never logged; acknowledgement audited |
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

## 9a. Dashboard: data protection status (approved requirement)
A prominent **"Data protection"** card at the top of the dashboard, visible to every logged-in user
(no patient data in it), in fr/ar/en, with colour *and* icon *and* text (not colour alone):

| Indicator | Green | Amber | Red |
|---|---|---|---|
| Backup | Last verified backup < 26 h ago | 26–72 h, or last attempt failed but an older verified backup exists | No verified backup, or none for > 72 h, or no destination configured |
| Recovery code | Configured and acknowledged at setup | Rotated without a backup made since (older backups need the old code) | Not configured (only possible for a setup interrupted before step 4) |

Shows the date of the last verified backup and its destination label. Administrators get "Back up now"
and "Open backup settings"; other users get "Tell your administrator". PR 2a ships the card with the
recovery-code indicator and a red "no backup yet" backup indicator whose action opens the backup
settings page as a `PlannedModulePage` until PR 2b (no non-functional buttons).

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
| S4 | **Authorization matrix:** for every registered channel × {no session, locked, each of the 4 roles, multi-role, assistant with and without options} the result is exactly the matrix outcome; a channel without permission cannot be registered | unit (generated) + E2E sample |
| S5 | Role removal / user disable takes effect on the next call; last-administrator and self-demotion invariants | unit |
| S5b | Assistant options can enable only the three allow-listed `clinical.*.write` permissions; attempts to enable finance/admin/backup permissions are refused; receptionist never reaches any `clinical.*` channel | unit |
| S21 | Dashboard data-protection card: correct state for each threshold; visible to all roles; actions only for administrators | component + E2E |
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

## 14. Work breakdown (approved: three pull requests)

**PR 2a — Authentication, permissions and clinic setup** (branch `claude/phase2a-auth-setup`)
Migration `0002_security` · Argon2id + password policy + throttling · permission catalogue, 4 roles,
matrix, assistant options, dispatcher enforcement, generated matrix tests · login, sessions, idle
lock, maximum session, re-authentication, lock screen · first-run setup wizard (steps 0–4, 6) with
recovery code and backup master key · administrator recovery with the recovery code · per-user
language/theme · users administration screen (create, roles, disable, reset password, unlock) and
assistant clinical-access setting · dashboard data-protection card (recovery indicator; backup
indicator red until 2b) · all strings fr/ar/en · E2E of the wizard, login, lock, roles.

**PR 2b — Encrypted backup, restore and recovery**
Backup format, writer, verifier, manual "Back up now", schedule, destinations, retention (7/4/12) ·
restore pipeline with journal and new device id (T2.17) · audit anchors in manifests (T2.16) ·
startup integrity check and recovery screen (T2.11) · setup step 5 · full dashboard backup indicator
· cross-OS CI round trip (Windows ↔ macOS, plus Linux).

**PR 2c — Administration and documentation**
Audit log viewer with chain verification · clinic profile editing · security settings · shared
form/toast components · Dependabot and `npm audit` job · user guide (fr) and administrator recovery
guide (fr/ar/en), including recovery-code custody.

Each PR: tests on all three OSes, docs updated (ARCHITECTURE ADR for `@node-rs/argon2`, SECURITY_REVIEW,
DATABASE_SCHEMA, USER_GUIDE), TASKS/ROADMAP/CHANGELOG. No PR is merged by the engineering team.

## 15. Dependencies
| Package | Why | Alternatives considered |
|---|---|---|
| `@node-rs/argon2` | Memory-hard password hashing and recovery-code KDF; N-API prebuilds (no toolchain), works in Node 22 and Electron 45 (spike) | `argon2` (node-gyp build), Node `crypto.argon2` (absent in Node 22), `scrypt` (kept as fallback) |

No other new runtime dependency is planned (crypto from Node; container format self-written and
fully tested; common-password list bundled as a data file).

## 16. Decisions (approved by the clinic owner, 2026-12-21)
1. Password policy: 12-character minimum, Arabic and accented characters supported (NFC). §5.2
2. Sessions: 5-minute inactivity lock, 12-hour maximum session. §5.4
3. Recovery code architecture approved; the owner keeps the code securely **outside the computer**;
   loss of the code *and* of every administrator account is documented as unrecoverable. §6.2, §13
4. Backups: retention 7 daily / 4 weekly / 12 monthly; manual backups at any time. §6.4
5. Quick PIN unlock: deferred. §5.5
6. Three pull requests 2a / 2b / 2c. §14
7. **Dental assistant role added now**, with configurable clinical access and no default access to
   financial reports, user administration or backups. §3.2, §3.4
8. **Receptionist** limited to patient registration, contact details, appointments, invoices and
   payment recording; no clinical notes, medical history, allergies or odontograms. §3.4
9. Administrator permissions kept separate from clinical permissions; an owner-dentist holds both
   roles. §3.1
10. Authentication and basic clinic operations fully offline. §3.1, §10
11. Complete fr / ar (RTL) / en translations throughout Phase 2 (catalogue parity test enforced in CI).
12. Prominent dashboard backup and recovery status indicator. §9a
13. Restore across Windows and macOS with automated cross-platform tests. §6, S14
14. Real patient data stays disabled until security and Tunisian legal review. Status line above.

## 17. PR 2b implementation plan (2026-12-21, from `main` at `bdb955c`)

Sections 6, 7 (step 5), 8, 9a, 12 and 13 stay the specification. This section records how PR 2b
implements them on top of the merged PR 2a, and the decisions taken where the plan was silent.

### 17.1 Starting point
Already in `main` from PR 2a, reused unchanged:
- **Recovery code and BMK:** `recovery_key` (two-phase rotation), Argon2id KEK, AES-256-GCM wrap
  with AAD `dcm-bmk-v1:<keyId>`; the BMK is kept across rotations.
- **Permissions and UI hooks:** `admin.backup.run` and `admin.backup.restore` (administrator only),
  enforced by the dispatcher; the hidden `/backups` route; the dashboard card with its backup
  indicator stubbed red.
- **Audit and device identity:** `verifyAuditChain(db, anchors)` (anchor parameter unused until
  now); per-device audit chains; `local_device`.
- **Database layer:** forward-only migrations; the keystore (OS-protected key file); the diagnostic
  log; the IPC dispatcher with sender checks.

Nothing of PR 2a is rewritten. The changes to merged code are:
- **Additions:** `openDatabase` sets `temp_store = MEMORY`; the keystore exports a function to
  create an OS-protected key file for a new key.
- **Startup:** `index.ts` gains the restore journal, the integrity check and recovery mode.
- **Setup wizard:** gains "Restore from a backup" and step 5.
- **Data-protection status:** returns real backup data.

Spike results (SQLite3MultipleCiphers 2.x via `better-sqlite3-multiple-ciphers`):
- `VACUUM INTO` writes a snapshot encrypted with the source key, in rollback-journal mode;
- `PRAGMA rekey` works on it, and afterwards the old key is refused;
- SQLite temp files are **not** encrypted, so every connection now keeps temp data in memory.

### 17.2 Modules (all Electron-free and tested with Node; Electron glue stays in `index.ts`/`ipc.ts`)
| Module | Responsibility |
|---|---|
| `backup/format.ts` | Container v1 (§6.3): header, STREAM chunks, part framing, writer and authenticating reader |
| `backup/snapshot.ts` | `VACUUM INTO` → rekey to SK → `integrity_check`, table counts, audit heads |
| `backup/backup-service.ts` | Destinations, run (snapshot → `.partial` → fsync → read-back verify → rename), records, retention, schedule, cleanup of interrupted runs |
| `backup/retention.ts` | Pure 7/4/12 selection in Africa/Tunis calendar days, ISO weeks and months |
| `backup/restore.ts` | Inspect, unlock (local BMK or recovery code), decrypt, verify, migrate, anchor check, new device identity, staging |
| `backup/restore-journal.ts` | Journal and crash-safe swap of `clinic.db` + `keystore.json`, roll forward or back at startup |
| `startup/integrity.ts` | `quick_check` every start; full `integrity_check` weekly and after an unclean shutdown (marker file) |
| `startup/recovery-mode.ts` | Route table of the recovery screen (no database open) |

### 17.3 Decisions taken here
1. **Two files are swapped together.** The restored database is re-keyed to a **new** random key,
   protected by the OS of the target computer. The journal therefore covers `clinic.db` (and its
   `-wal`/`-shm`) together with `keystore.json`. The swap runs at the **next start, before the
   database is opened**, never under an open connection.
   - Restore stages the new files in `<data>/restore/<id>/`, writes the journal (state `ready`)
     and asks for a restart.
   - Until the restart, every IPC call except the restart is refused with `restart_required`, so
     no work is entered into a database about to be replaced.
2. **Steps of the swap.** The journal steps are idempotent:
   `ready → old moved to <data>/pre-restore-<ts>/ → new moved in → verified (open + quick_check) → done`.
   - A crash at any step resumes from the journal: it completes, or rolls back if the new
     database does not open.
   - The previous database and key are kept, still encrypted, until the next successful start
     after a completed restore.
3. **Destinations are chosen only through the native folder dialog** in the main process. The
   renderer never sends a path.
   - A destination must be an existing, writable directory (write test) outside the data
     directory.
   - Network folders are allowed for backup *files* only.
   - Restore files are chosen the same way; the renderer receives an opaque handle.
4. **Re-authentication** (password within 5 minutes) is required for restore and for removing a
   destination. Adding a destination and "Back up now" need `admin.backup.run` only: a backup is
   encrypted and useless without the BMK or the recovery code.
5. **What a backup requires.** A backup needs a **confirmed** recovery code; otherwise it is
   refused with `recovery_not_configured`.
   - The header carries the active key's id, KDF parameters and wrapped BMK.
   - Restoring on the same installation uses the local BMK when the key id is known (including
     retired keys). Anywhere else, the recovery code is required, and attempts are throttled.
6. **Audit anchors.** The manifest records each device's chain head (hash and entry count) and
   whether the chains were valid at backup time.
   - Restore requires the restored heads to equal the anchors (`audit_anchor_mismatch` otherwise),
     and a chain that was valid at backup time to still be valid.
   - A backup of an already-broken chain stays restorable: data is not held hostage. The audit
     records it, and the restore screen says so.
7. **New device identity** at restore (T2.17).
   - `local_device.device_id` is regenerated. The previous id and the source device are
     recorded in `restore.completed`, the first entry of the new device's chain.
   - The HLC keeps its last timestamp, so it stays monotonic.
8. **Recovery mode** (T2.11) is entered when the key file is missing or unreadable, the database
   cannot be decrypted, `quick_check`/`integrity_check` fails, or a migration fails. It offers only
   restore (with the recovery code), the error code and the diagnostic-log location.
   - The missing OS protection on Linux (`os_protection_unavailable`) keeps the existing
     error dialog.
   - Recovery mode itself is recorded in the diagnostic log. The restore is recorded in the
     restored database's audit log (`restore.completed`, `entry_point = recovery_screen`).
9. **Schedule.** A daily time (default 13:00 Africa/Tunis) is checked every minute while the app
   runs, and a missed run is caught up at start.
   - On quit, if the last verified backup is older than 24 h, a native dialog offers "Back up now"
     or "Skip".
   - Retention applies to scheduled backups only, per destination. Only files this application
     recorded are ever deleted.
10. **Restart.** Restore returns `restartRequired`. The renderer shows a blocking "Restart now"
    screen (`app:restart` relaunches). Closing the app instead is equivalent: the journal is applied
    at the next start. This keeps E2E free of test-only code.
11. **Snapshots on the main thread.** `VACUUM INTO` blocks the main process for the duration of the
    snapshot. This is acceptable for Phase 2 database sizes (documents arrive in Phase 3 and will
    stream from a worker); measured in tests and documented. *Superseded by T3.12 (2026-12-26):
    snapshots are made and checked in worker threads.*

### 17.4 Data (migration `0003_backup`, local tables, never synchronised)
- `backup_destination` (`id`, `label`, `path`, `created_at`, `removed_at`)
- `backup_record` (`id` = backup id, `destination_id`, `file_name`, `kind` scheduled/manual,
  `started_at`, `completed_at`, `status` verified/failed/pruned/missing, `size`, `sha256`,
  `error_code`, `schema_version`, `key_id`, `anchors` JSON)
- `app_setting` keys `backup.schedule` and `integrity.last_full_check_at`

### 17.5 IPC (zod-validated; responses never contain BMK, SK, DEK, keys, codes or paths of restore files)
`data-protection:status` (now real) · `backup:list-destinations` · `backup:add-destination` ·
`backup:remove-destination` (reauth) · `backup:run-now` · `backup:history` · `backup:verify` ·
`backup:get-schedule` · `backup:set-schedule` · `restore:choose-file` · `restore:inspect` ·
`restore:start` (admin: `admin.backup.restore` + reauth; setup: `setup:restore-*`, only while no
account exists; recovery mode: `recovery-mode:*`) · `app:mode` · `app:restart`.
All are added to the pinned authorization matrix test.

### 17.6 Test evidence required before a task is marked done
| Requirement | Evidence |
|---|---|
| Format, tamper detection (S10), wrong code (S11), no plaintext (S12) | unit tests on real files |
| Backup pipeline, verify-before-success, retention, interrupted backup (S18) | integration tests; child process killed while writing |
| Restore round trip with a different key (S13), schema compatibility (S15), anchors (S16) | integration tests |
| Interrupted restore (S17) | child process killed at every journal step; next start completes or rolls back |
| Startup integrity and recovery mode | integration tests; E2E (corrupted database → recovery screen → restore); packaged-app launch test on Windows/macOS (recovery mode and journal swap in the packaged build) |
| UI, permissions, fr/ar/en | component tests, authorization matrix, catalogue parity, E2E (backup + restore through the UI, Arabic) |
| Cross-OS (S14) | CI: each OS creates a backup; every OS restores every other OS's backup (Node integration with the real native modules) and one foreign backup through the Electron UI |

### 17.7 As built (PR 2b) and deviations from this plan
- **Built as planned:** container v1, key hierarchy, snapshot + re-key, verify-before-success, `.partial` handling, schedule with catch-up and 1-hour retry, GFS retention 7/4/12 (scheduled backups only), restore with local BMK or recovery code, anchor check, migrations in staging, new device id, journal swap with rollback, startup integrity checks, recovery mode, Backups page, three restore entry points, data-protection card states, quit prompt after 24 h without a verified backup.
- **Setup step 5** is the "done" step of the wizard: choosing the first backup folder immediately runs and verifies the first backup (optional; the dashboard stays red until a backup exists).
- **Recovery mode** answers every normal channel with `recovery_mode` (structured error) rather than leaving channels unregistered.
- **Packaged-app test:** covers recovery mode (damaged database) and the full check after an unclean shutdown on Windows and macOS. The journal swap is **not** exercised in the packaged build: staging a restore there would need UI automation of the packaged app. It is covered by the E2E restore flows (built app, real DPAPI/Keychain on the Windows and macOS runners) and by SIGKILL tests at every journal state.
- **Cross-OS (S14):** Node integration with the real native modules (`scripts/cross-os-backup.ts`): each OS creates a verified backup; each OS restores the Windows, macOS and Linux backups. The Electron UI restore in E2E uses a backup from another installation on the same OS (a second data folder), not from another OS.
- **CI findings fixed in PR #3:** macOS temp paths are symlinks (test compared unresolved paths); Windows reports a self-kill as exit code 1, not SIGKILL (crash-test assertion); the unsigned macOS test build cannot reread its Keychain item (CI now ad-hoc signs it; release signing T9.2); Windows persists the safeStorage key to `Local State` about 12 s after the first launch (product risk T2.32, resolved below).
- **T2.32 first start (owner's Option 2, 2026-12-21):** the wizard is held until the key is persisted and verified. The database is created as `clinic.db.firstrun`; the app's own executable is started with `--dcm-first-run-key-check=<temporary profile>` (copy of `Local State`, no window, no single-instance lock, exit code only) every 2 s for up to 120 s; on success the file becomes `clinic.db` and the normal start continues. Window modes `preparing` and `first_run_failed` (`key_not_persisted`, `key_verification_failed`, Retry restarts). An interrupted first start leaves no `clinic.db`; the next start reuses a readable key or sets an unreadable one aside. Unpackaged development builds with the plain development key skip the separate process (nothing to persist). The packaged test no longer waits for `Local State`: it kills the first start during verification instead. The key check process receives the parent's key-store switches (`--use-mock-keychain`, `--password-store`), which Playwright sets in E2E: the macOS E2E runs with Chromium's mock keychain, and the real Keychain is covered by the packaged-app test (correction to T1.14; T2.33 for packaged builds). **Superseded by T2.33:** no key-store switch is passed any more; packaged builds accept no command-line argument except the key-check flag, the app refuses stores whose key is published (the mock keychain included), and the macOS E2E uses the explicit development keystore (SECURITY_REVIEW §4d).
- **Intel macOS** is not in the cross-OS matrix (Argon2 binary issue T2.31, a release blocker handled separately).

### 17.8 Evidence (test files; counts at commit time)
| Requirement | Tests |
|---|---|
| S10 tamper, S11 wrong code, S12 no plaintext | `backup/format.test.ts` (14), `backup-service.test.ts`, `restore-service.test.ts`, E2E backup bytes |
| Verify before success, retention, schedule, destinations | `backup-service.test.ts` (18 + 1 skipped as root: read-only folder), `schedule.test.ts` (4), `backup-verify-failure.test.ts` (1) |
| S18 interrupted backup | `backup-crash.test.ts` (3: SIGKILL during snapshot, write, verification) |
| S13 another computer, S15 schema, S16 anchors, S17 in-process | `restore-service.test.ts` (17) |
| S17 interrupted restore | `restore-crash.test.ts` (6: SIGKILL after each journal state, and during rollback) |
| Startup integrity, recovery reasons | `startup-checks.test.ts` (4), E2E damaged database, packaged-app test |
| IPC: no secret in responses, permissions, gate, recovery routes | `ipc-backup-routes.test.ts` (5), `ipc-authorization.test.ts` (16 new channels pinned) |
| Dashboard health thresholds | `backup/health.test.ts` |
| UI (fr/ar/en, roles, restore wizard, recovery screen, setup restore) | `backup-ui.test.tsx` (13), `App.test.tsx`, i18n parity |
| End to end | `e2e/app.spec.ts`: backup through the UI and restore on a new installation (Arabic setup restore); damaged database → recovery screen → restore → previous files removed at the next start; receptionist refused every backup/restore channel |
| T2.32 first start held until the key is verified | `first-run.test.ts` (14), `first-run-crash.test.ts` (5: SIGKILL before the key, during verification, before `clinic.db`; never-persisted key; simulated lazy OS key persistence with separate verification processes), `ipc-backup-routes.test.ts` (first-run routes), `first-run-ui.test.tsx` (4), E2E (diagnostic order `first_run_started` < `first_run_key_verified` < `database_opened`; first start killed, completed, killed again → login), packaged-app test (Windows, macOS) |
| S14 cross-OS | CI jobs `backup-create` and `backup-restore` (Windows, macOS, Linux) |


## 18. PR 2c as built (plan approved 2026-12-22, from `main` at `9abe3ed`)

### 18.1 Owner's decisions applied
1. **Security settings are read-only.** The approved policy stays fixed in code; the page displays it with the live configuration. There is no settings table and no write channel.
2. **T2.14 bundle analysis** moved to Phase 9.
3. **Audit trail of the viewer:** only explicit verifications are recorded (`audit.verified`), not page openings, listings or filters.
4. **Build-only advisories:** no non-breaking electron-builder upgrade exists, so they are accepted one by one in `.github/audit-allowlist.json` with reason, mitigation and expiry; `npm audit fix --force` was not used.
5. **Recovery guide** in fr/ar/en, Arabic marked pending native review.

### 18.2 Differences from the plan's names
- IPC channels as built: `clinic:profile-get` / `clinic:profile-save` (§11 said `clinic:get/update`; they existed since PR 2a and are unchanged); `audit:list`, `audit:filters` (users and devices for the filters), `audit:verify`; `security:status` (new, read-only). There is no `settings:*` channel.
- `admin.audit` guards the three audit channels; `admin.settings` guards the profile and the security page; both are administrator-only (§3.4, unchanged).

### 18.3 Design as built
- **Anchored verification** (`backup/audit-integrity.ts`): backup records ↔ `backup.created` entries (with a new `anchors_sha256` digest in the entry) ↔ the manifests of the newest 3 of this clinic's backup files in each active destination for each source computer (manifest-only decryption, `readBackupManifest`; foreign, abandoned-timeline and non-regular files take no place) ↔ the presence of recent recorded backups in connected folders ↔ the re-hashed chains, each anchor at its position. Problem codes: `broken_link`, `hash_mismatch`, `anchor_missing`, `anchor_record_invalid`, `anchor_record_mismatch`, `backup_record_missing`, `backup_entry_missing`. Results `broken`, `attention` (`damaged_files`, `missing_files`: never reported as intact), `intact` or `intact_unconfirmed` (`no_backups`, `files_unavailable`), with the newest backup recorded and the newest confirmed given apart. Never concurrent with a backup (shared lock). Limits in SECURITY_REVIEW §4e; review fixes in §4f.
- **Viewer** (`services/audit-review.ts`): newest first, `before` cursor, at most 100 per page; filters from/to (Tunis days), user (or system), action group (`auth`, `backup`, `restore`, `recovery`, `audit`, `data`), device, entity type. Details pass an allow-list by kind (`shared/audit-actions.ts`); `anchors_sha256` is internal and never shown.
- **Security status** (`services/security-status.ts`): policy from the enforcing constants, encryption at rest read from the files (`db/encryption-at-rest.ts`: plaintext header, plaintext WAL pages, keyless read; `PRAGMA cipher` shown but not relied on), live `assessOsProtection` probe (none with the development key), launch-guard state, recovery state, account counts, last verification.
- **Renderer:** `components/ui/toast.tsx` (polite successes dismissed after 5 s and paused on hover or focus, at most 3; assertive errors kept until dismissed and never pushed out), `lib/validation.ts` (shared zod schemas → translated keys; zod jitless under the CSP), pages `AuditLogPage` and `SecurityPage`, navigation entries Security and Audit log.
- **CI:** job `audit` (`npm run audit:gate`): shipped packages computed from `package-lock.json` and `.github/shipped-packages.json` can never be allow-listed; accepted build-tool advisories are bound to their dependency paths. Dependabot weekly for npm and GitHub Actions.
- No migration: the PR adds no table or column.

### 18.4 Evidence (test files; counts at commit time)
| Requirement | Tests |
|---|---|
| Tampering, deletion, reordering, truncation, missing anchors, rewritten or removed records; damaged, unauthenticated or missing files reported as `attention`; per-destination and per-computer selection; foreign, junk, abandoned and non-regular files ignored without taking a place; the documented limit | `backup/audit-integrity.test.ts` (29) |
| Encryption at rest read from the files | `db/encryption-at-rest.test.ts` (4) |
| Viewer: allow-listed details, paging, filters, Tunis day ranges, query validation, every action labelled | `services/audit-review.test.ts`, `services/audit.test.ts` (batching, position anchors), `backup/format.test.ts` (manifest-only reader) |
| RBAC, verification recorded only on verify, never concurrent with a backup, security status values and live probe, no write path, profile audited by field names | `ipc-admin-routes.test.ts` (8), `ipc-authorization.test.ts` (4 channels pinned) |
| Toasts, validation, audit and security pages in fr/ar/en, RTL, read-only page, label coverage | `admin-2c-ui.test.tsx` (27), `SetupWizard.test.tsx` |
| Audit gate: shipped packages, dependency paths, expiry boundary, every imported package declared shipped | `scripts/audit-gate.test.mjs` (15) |
| End to end | `e2e/app.spec.ts`: profile field error and toast, change in the trail by field name, verification `intact`, no 64-hex string, recovery code or code group in the `audit.verify()` and `security.status()` responses, encryption at rest checked on the real database file, security page values with no input; receptionist, dentist and assistant refused all audit and security channels through the bridge, and a locked session too; Arabic RTL screenshots of both pages |
