# Task backlog

Prioritised implementation backlog. Work top to bottom within the current phase.
Priority: **P0** blocks the phase · **P1** required for the phase · **P2** can slip to a later phase.
Status: `[x]` done (merged or in open PR) · `[ ]` open · `[~]` in progress · `[!]` blocked (see note).

## Phase 1 — Foundation

- [x] T1.1 P0 Repository analysis (empty repository at start) and specification set (`docs/`)
- [x] T1.2 P0 Monorepo, strict TS, ESLint, Prettier, Vitest projects
- [x] T1.3 P0 `@dcm/shared`: money (millimes), tooth numbering, UUIDv7, HLC, sync event contract + tests
- [x] T1.4 P0 `@dcm/i18n`: fr/ar/en catalogues, RTL metadata, Africa/Tunis formatting, parity tests
- [x] T1.5 P0 Electron shell with security hardening (isolation, sandbox, CSP, navigation/permission denial, single instance)
- [x] T1.6 P0 Encrypted SQLite, OS-protected key store, forward-only migrations
- [x] T1.7 P0 Device identity, transactional outbox (`recordChange`), hash-chained audit log
- [x] T1.8 P1 Typed IPC contract with validation and error codes
- [x] T1.9 P1 React shell: navigation, live language switch (RTL), light/dark theme, status dashboard, planned-module pages
- [x] T1.10 P1 Electron E2E tests (Playwright) incl. RTL and persistence across restart
- [x] T1.11 P1 Sync server skeleton (Fastify, mandatory TLS, health)
- [x] T1.12 P1 CI on Linux/Windows/macOS; package smoke test; release workflow (unsigned)
- [x] T1.13 P1 CI green on Windows and macOS runners (verified on the Phase 1 PR)
- [x] T1.14 P1 macOS E2E job (Apple Silicon runner). Correction (2026-12-21, found while implementing T2.32): Playwright's Electron loader adds Chromium's `--use-mock-keychain`, so the macOS E2E has always run with a mock keychain, not the real Keychain. The real Keychain is exercised by the packaged-app test on macOS (first start, key check from a new process, clean and unclean restarts). Since T2.33 the app refuses the mock keychain, so the macOS E2E uses the explicit development keystore, and one E2E test checks that refusal
- [ ] T1.21 P2 Launch test of the Intel (x64) macOS build (no Intel runner in CI; manual or self-hosted)
- [x] T1.15 P0 Review: development builds isolated from the production data directory
- [x] T1.16 P0 Review: refuse to mint a new key when the database exists without its key file
- [x] T1.17 P0 Review: deny window.open hand-off, block outgoing web requests, no DevTools/menu in packaged builds, Electron fuses
- [x] T1.18 P0 Review: per-device audit chains, anchor verification, crash (SIGKILL) and WAL encryption tests
- [x] T1.19 P1 Review: launch test of the packaged app on Windows/macOS/Linux; E2E flake fixed, retries disabled
- [x] T1.20 P1 Review: repository hygiene test (no DB/key/backup files tracked)
- [x] T1.22 P0 Review 2: renderer served from `app://renderer/` (traversal-safe handler, CSP header); `grantFileProtocolExtraPrivileges` fuse disabled; every `file://` URL untrusted and blocked (was T9.10)
- [x] T1.23 P0 Review 2: strict database key validation (type, exactly 64 lower-case hex digits), driver errors replaced, SQLCipher activity checked, key kept out of errors, logs and IPC; tests
- [x] T1.24 P1 Review 2: test-only stdout marker removed; typed local diagnostic log (codes only, redacted, rotated) used by the packaged launch test
- [x] T1.25 P1 Review 2: keystore on the asynchronous safeStorage API; legacy key files still open (E2E on Windows/macOS), OS-requested re-encryption verified before atomic replace (was T2.15)
- [x] T1.26 P0 Review 2: IPC authorisation by origin: top-level frame of an app window on a trusted URL; unknown channels and extra arguments rejected; tests for unauthorised senders
- [x] T1.27 P2 Review 2: Chromium session data follows the data directory (dev/test runs no longer write caches into the production path)
- [x] T1.28 P1 Investigate outbound connection attempts to `redirector.gvt1.com` by Chromium: seen on the first unpackaged Linux launch in Phase 1, and again during the PR 2a E2E runs (7 attempts in 6 launches; blocked by the development container's proxy). Confirm no Chromium component reaches the network on Windows/macOS packaged builds — **done in the PR 2a verification pass: Chromium's Hunspell dictionary download, disabled; every E2E launch on Windows/macOS/Linux now fails on any network activity (Chromium net-log)**
- [ ] T1.29 P2 Chromium still creates an empty directory at the default (production) profile path in development runs, before the app redirects its data directory

## Phase 2 — Security foundation and administration basics

Plan: [docs/PHASE2_PLAN.md](docs/PHASE2_PLAN.md) (approved 2026-12-21). Synthetic data only; real patient data stays disabled until the security and legal review.

### PR 2a — Authentication, permissions and clinic setup (branch `claude/phase2a-auth-setup`)
- [x] T2.1 P0 Migration `0002_security`: clinic, clinic_profile, user_account, user_credential, user_role, user_preference, role_option, login_throttle, auth_session, recovery_key
- [x] T2.2 P0 Argon2id hashing (`@node-rs/argon2`), NFC normalisation, password policy (12+ chars, Arabic/accented allowed, common-password list), throttling with persistent backoff; tests S1–S3
- [x] T2.5 P0 Permission catalogue and four roles (dentist, dental assistant, receptionist, administrator) in `@dcm/shared`; dispatcher enforcement (session state, permission, re-auth), deny by default; generated matrix tests S4–S5b
- [x] T2.6 P0 Approved permission matrix documented (PHASE2_PLAN §3.4, SECURITY_REVIEW); generated test S4 pins it. Q-L6 legal confirmation still open (blocks go-live, not this PR)
- [x] T2.19 P0 Dental assistant clinical options (history/chart/notes write) configurable by an administrator; allow-list enforced; audited
- [x] T2.4 P0 Login, logout, sessions, 5-min idle lock (OS idle time, OS lock/suspend), 12-h maximum session, re-authentication for sensitive actions, lock screen without page content; tests S7–S8
- [x] T2.3 P0 First-run wizard: language, clinic profile, first administrator (+ dentist role option), recovery code with custody warning and acknowledgement, backup master key; setup cannot be re-run; tests S6, S20 (backup step 5 is T2.26)
- [x] T2.20 P0 Administrator recovery with the recovery code (all administrators locked out); audited
- [x] T2.8 P1 Per-user language/theme; workstation default on setup/login screens; test S19
- [x] T2.9 P1 Users administration screen: create, roles, disable/enable, reset password, unlock; last-administrator and self-demotion invariants
- [x] T2.21 P0 Dashboard data-protection card (recovery indicator; backup indicator red until PR 2b); visible to all users, actions for administrators; test S21
- [x] T2.22 P0 Complete fr / ar (RTL) / en translations for all Phase 2 screens and errors (audit action labels move to the audit viewer, T2.10)
- [x] T2.23 P1 No secret in responses, logs, diagnostics or audit (S9); ADR for `@node-rs/argon2`; docs (SECURITY_REVIEW, DATABASE_SCHEMA, ARCHITECTURE)
- [ ] T2.31 P0 (blocks any release) macOS x64 builds made on arm64 runners lack the `@node-rs/argon2-darwin-x64` binary (npm installs only the host's); install it for the x64 build and add a release check that every target architecture's native modules are present in the packaged app; launch-test on Intel macOS (with T1.21). Proposed solution and test strategy: docs/MACOS_INTEL.md

### PR 2b — Encrypted backup, restore and recovery (branch `claude/phase2b-backup-restore`)
- [x] T2.7 P0 Backup format v1 (chunked AES-256-GCM, key hierarchy, manifest), writer with read-back verification, manual "Back up now", daily schedule, destinations, retention 7 daily / 4 weekly / 12 monthly; tests S10–S12, S18 (`format.test.ts`, `backup-service.test.ts`, `backup-crash.test.ts`, E2E)
- [x] T2.24 P0 Restore pipeline (inspect, decrypt, re-key, migrate, anchor check, journalled atomic swap); tests S13, S15–S17 (`restore-service.test.ts`, `restore-crash.test.ts`, E2E)
- [x] T2.16 P1 Audit-chain anchors in every backup manifest, verified on restore (S16)
- [x] T2.17 P0 Restore issues a new device identity (SECURITY_REVIEW T30; S13 unit, E2E)
- [x] T2.18 P1 Backups and restore independent of DPAPI/Keychain and Chromium `Local State` (key hierarchy; evidence: S13 unit, S14 CI matrix with a fake OS store, and the E2E restore on Windows (DPAPI) and macOS (Chromium's mock keychain under Playwright, see T1.14), all green on PR #3 at `109dcb7`)
- [x] T2.25 P0 Cross-OS CI round trip (S14): `scripts/cross-os-backup.ts`, CI `backup-create`/`backup-restore`; all 9 pairs (Windows x64, macOS arm64, Linux x64 → each of them) green on PR #3 at `109dcb7`
- [x] T2.11 P1 Startup integrity check (`quick_check`; weekly and after unclean shutdown `integrity_check`) and recovery screen offering restore (`startup-checks.test.ts`, E2E, packaged-app test)
- [x] T2.26 P0 Setup step 5 (backup destination + first verified backup) and full dashboard backup indicator (`backup-ui.test.tsx`, `health.test.ts`, E2E)

- [x] T2.32 P1 Windows first launch: Chromium writes the DPAPI-wrapped safeStorage key to `Local State` about 12 s after it is created (measured on CI); a crash in that window left a key file the next start could not decrypt. **Owner's decision (2026-12-21): Option 2**, hold the first-run wizard until the key is persisted and verified, without relaxing T29. **Done:** a new installation's database is created as `clinic.db.firstrun` and becomes `clinic.db` only after a new process (the app's own executable with a copy of `Local State` as it is on disk) has decrypted the key and opened the database; until then the window shows "securing the encryption key" and every channel but mode/restart/preferences answers `first_run_pending`; after 120 s without success setup stays blocked with an actionable error and a Retry button (`key_not_persisted` / `key_verification_failed`). An interrupted first start leaves no `clinic.db`; the next start reuses its key if readable, otherwise sets it aside as `keystore-unverified-<ts>.json` (no database exists that it could open) and starts over. Evidence: `first-run.test.ts` (14), `first-run-crash.test.ts` (5, real processes, SIGKILL before the key, during verification, before `clinic.db`; Windows-like lazily persisted OS key), `ipc-backup-routes.test.ts` (first-run routes), `first-run-ui.test.tsx` (4), E2E (setup only after `first_run_key_verified`; first start killed then completed then killed again → login), packaged-app test (first start killed during verification on Windows/macOS, next start verifies from a new process before `clinic.db` exists; Windows: `Local State` holds the key when verification succeeds). All 16 CI jobs green on PR #3 at `58656a9`: unit 339 + 1 skipped (Windows) / 340 (macOS, Linux); E2E 11/11 on Windows and macOS, 10 + 1 skipped on Linux; packaged test on Windows: first start killed with the key file written and `Local State` not yet holding the key, next start set the unreadable key aside and verified a new key from a new process 11.6 s after launch before creating `clinic.db`; macOS: verified 1.0 s after launch, key reused
- [x] T2.33 P1 (security, owner's go-ahead 2026-12-21, separate PR) Packaged builds honoured Chromium launch switches: reproduced on the packaged Linux build of `afb0819` (`--password-store=kwallet6` → key wrapped by Chromium's published "peanuts" key, decrypted offline and used to open `clinic.db`; `--remote-debugging-port` → CDP access to the window and `window.dcm`); macOS `--use-mock-keychain` → published "mock_password" (source). Implemented: argv allowlist (only the internal key-check flag with an app-made profile) + Chromium switch denylist, first statement of the main process; OS protection verified by a probe against published keys and the Linux `v10` format, applied to first start, re-wrap, restore and read (SECURITY_REVIEW §4d, T41, ADR-19). Evidence: CI run 50920798040 attempt 3 on `875877d`, 16/16 green (Windows, macOS, Ubuntu; earlier macOS attempts were cancelled before starting, no runner available). Packaged launch-guard test on all three OSes: every hostile launch refused with no key, no database and port 9333 never open, including Windows `/`-switches and shortcuts, macOS LaunchServices `--args`, and Linux with no keyring, an unlocked and a locked GNOME keyring (locked: refused, `public_key`); normal launches (Windows shortcut, macOS LaunchServices, Linux unlocked GNOME) start with the key verified from a new process. E2E refusal of Playwright's fallback key stores passed on macOS (mock keychain) and Linux (basic); unit tests 383 on macOS and Ubuntu, 382 + 1 skipped on Windows. **Merged** to `main` as `d2fffc1` (PR #4, squash). Final CI on the merged head: run 51091023207 attempt 10, 16/16 green; packaged macOS launch-guard test: all 12 hostile launches refused.

### PR 2c — Administration and documentation (plan approved 2026-12-22; built as PHASE2_PLAN §18)
- [x] T2.10 P1 Audit log viewer (administrators, `admin.audit`): Tunis-day, user, action-type and device filters, pages of up to 100; details reduced to an allow-list of fields (codes, ids, counts, flags, field names), never hashes or raw JSON; fr/ar/en label for every action, entity and field (coverage tests). **Verification on request only**, recorded as `audit.verified`, never concurrent with a backup: per-device hash chains checked against the anchors in every backup record **and** in the encrypted backup files themselves (newest 3 of this clinic's files in each destination for each computer). Detected when the computer and its connected disks do not all agree: modified, deleted or reordered entries, truncation with records deleted, rewritten or removed backup records, missing anchors; damaged, unauthenticated or missing recent backup files are reported as `attention`, never as intact. **Not detected** when every local trace is removed consistently (backup files, records, entries and the log tail): only a disk kept unplugged, or the Phase 6 server anchors (T6.10), can reveal that (SECURITY_REVIEW §4e). Results are codes, counts and dates. Evidence: `backup/audit-integrity.test.ts` (29), `services/audit-review.test.ts`, `services/audit.test.ts`, `ipc-admin-routes.test.ts` (8), `admin-2c-ui.test.tsx`, E2E administrator flow
- [x] T2.27 P1 Clinic profile editing (field-level translated validation, audited by field names) and a **read-only** security page (owner's decision 1): fixed policy read from the enforcing constants, encryption at rest read from the database and WAL files (a plaintext database is never shown as protected), a live OS key-protection check with its refusal reason, recovery-code state (never the code), account counts, last verification shown as a past recorded result; what these checks cannot see (a compromised OS) is stated on the page; no input, no write channel. Evidence: `ipc-admin-routes.test.ts`, `db/encryption-at-rest.test.ts`, `admin-2c-ui.test.tsx`, E2E
- [x] T2.12 P1 Toasts (successes polite, dismissed after 5 s, paused on hover or focus; errors assertive, persistent and never pushed out by later notifications) and form validation with the shared zod schemas and translated per-field messages that never echo input; Administration and Settings forms migrated; zod runs jitless under the renderer CSP. Evidence: `admin-2c-ui.test.tsx`, `SetupWizard.test.tsx`, E2E
- [x] T2.13 P2 Dependabot (npm, GitHub Actions; weekly; no auto-merge) and CI job `audit` (`scripts/audit-gate.mjs`): any advisory in shipped code fails and cannot be allow-listed. Shipped means npm's production dependencies **and** what the app bundles or runs although npm calls it a development dependency (Electron, React and the other bundled libraries), computed from `package-lock.json` and `.github/shipped-packages.json`, with a test that every package imported by application code is declared. Build-tool advisories fail unless listed per advisory in `.github/audit-allowlist.json` with reason, mitigation, the dependency path it is reached through (`dependencyRoots`) and an expiry of at most 183 days. No non-breaking electron-builder upgrade exists: 26.18.1 is the newest 26.x; the tar, plist and minimatch fixes are new majors outside electron-builder 26's ranges, and the semver fix (7.8.6, a minor) is excluded by app-builder-lib's `~7.7.3` pin. So the 26 build-chain advisories are accepted until 2027-03-31 (owner's decision 4). Evidence: `scripts/audit-gate.test.mjs` (15)
- [x] T2.28 P1 User guide (fr, version 0.3: accounts, administration, security, audit log, backups) and administrator recovery guide in fr/ar/en (`docs/ADMIN_RECOVERY_GUIDE.*.md`): code custody, rotation followed by an immediate backup, every PHASE2_PLAN §13 scenario, the unrecoverable case, no legal advice. **Arabic version pending native review** (T9.8), which should also settle the catalogue's two words for "recovery code" (الاسترداد / الاسترجاع)
- [x] T2.34 P0 Pre-merge security review of PR 2c (head `7355d27`, READY AFTER FIXES), fixes authorised by the owner 2026-12-22: H1 per-destination and per-computer file selection, foreign and junk files take no place; H2 `attention` status for damaged, unauthenticated or missing backups, newest recorded vs newest confirmed, honest wording; H3 shipped packages computed from the lockfile, never allow-listable; M1 encryption at rest read from the files; M2 allow-list bound to dependency paths; M3 verification and backups mutually exclusive; L1 only regular files read; L2 errors never evicted, pause on hover and focus; L3 English wording; L4 entry columns shape-checked; L5 last verification labelled as a past result. Finding → fix → test map: SECURITY_REVIEW §4f. Evidence: CI run 51174847625 attempt 5 on `5b010f4`, 17/17 green (unit 492/492 macOS and Ubuntu, 490 + 2 skipped Windows; E2E 12 + 1 skipped on each OS; packaged launch on all three; 9 cross-OS restores; audit gate)
- T2.14 moved to Phase 9 (owner's decision 2, 2026-12-22)
- [ ] T2.35 P2 (from the PR 2c review) Check the security page with the real macOS Keychain. Not automatable here: the packaged app refuses the debugging protocol by design (T2.33), and unpackaged macOS E2E must use the development keystore because Playwright always adds `--use-mock-keychain`. Manual check on a signed build before release (with T9.2): the page shows "Trousseau macOS" and a passing check, and the key check fails visibly when Keychain access is denied
- [ ] T2.36 P3 (from the PR 2c review, L4 follow-up) Per-field value enums for audit detail codes (e.g. `reason` only from the codes the application writes), instead of the generic code shape; low risk because the log is written only by the application and values are already shape-checked

### Deferred
- [ ] T2.29 P2 Quick PIN unlock (deferred by the clinic owner; Q-B9)
- [ ] T2.30 P2 Custom roles and per-user permission overrides (FR-ADM-2), proposed for Phase 7

## Phase 3 — Patients and appointments

- [x] T3.1 P0 Patient schema (migration `0004_patients`) + repository via `recordChange`; one zod schema for form and main process; edits refused when the file changed since it was read; file-number series per device (`A-00001`, provisional until Q-B1 is answered; existing paper numbers can be typed; a restored installation starts a new letter). Evidence: `services/patients.test.ts`, `backup/restore-service.test.ts` (register, search index and new series after a restore), `scripts/cross-os-backup.ts` (CI, all OS pairs)
- [x] T3.2 P0 Patient registration/edit forms (Arabic + Latin names), guardian (FR-PAT-9, prompted under 18, never required), duplicate detection before saving (same ID document, same name with same or unknown birth date in either script, same phone). Evidence: `patients-ui.test.tsx`, E2E "registers, searches and edits patients"
- [x] T3.3 P0 Search: FTS5 with Arabic/Latin normalisation (`@dcm/shared` `patients/text.ts`); 50 000 synthetic patients: about 10 ms or less per search on the development container (requirement: 200 ms, asserted in `services/patients.test.ts`)
- [x] T3.4 P0 Medical history (every save is a new version, earlier ones kept and readable) and allergies (never deleted: withdrawn with a reason), migration `0005_medical_history`; allergy banner above every view of the patient file, which tells "none known" (patient asked) from "not recorded"; clinical roles only. The clinic confirmed the list of questions on 2026-12-27 and added HIV (Q-B14). The banner must be added to each clinical screen of Phase 4 (FR-PAT-4). Evidence: `services/medical.test.ts`, `medical-ui.test.tsx`, `backup/restore-service.test.ts`, E2E "registers, searches and edits patients" and "a receptionist cannot reach administration"
- [x] T3.5 P0 Appointments (migration `0006_appointments`): day, week and month calendar, booking from the calendar or a patient file, moving, statuses (scheduled, confirmed, arrived, in chair, completed, cancelled with a reason, no-show). Booking over another appointment of the same dentist or patient is asked first, never silent. A moved appointment must be confirmed again. Dentists are the active accounts with the dentist role (Q-B15). Week read under 300 ms with 100 000 appointments (NFR-6). Evidence: `services/appointments.test.ts`, `appointments-ui.test.tsx`, `lib/calendar.test.ts`, `backup/restore-service.test.ts`, `scripts/cross-os-backup.ts`, E2E "books, moves, follows and cancels appointments"
- [x] T3.13 P1 Rest of the calendar requirements. Done: moving and resizing with the mouse in the day and week views (FR-APT-2), by quarters of an hour, always confirmed before it is saved; the form remains for the keyboard, touch and other weeks. Evidence: `appointments-ui.test.tsx`, `lib/calendar.test.ts`, E2E "books, moves, follows and cancels appointments, across a restart". Appointment types with a usual duration and a colour (FR-APT-5, migration `0010_appointment_types`), managed in the administration page. Evidence: `services/appointment-types.test.ts` (with the migration of an existing database), `appointment-types-ui.test.tsx`, `appointments-ui.test.tsx`, the same E2E test, `cross-os-backup.ts`. Chairs (FR-APT-1) are not built: the clinic has one dentist and one chair (Q-B15, answered 2026-12-27), so the calendar per dentist is also the calendar of the chair
- [x] T3.6 P1 Patient documents (migration `0007_documents`): JPEG, PNG, WebP and PDF files up to 25 MB, each encrypted with its own key; categories (provisional, Q-B16), title, date; image and PDF viewer with zoom under the allergy banner; corrections and withdrawals are new records. Backups and restores include them and report any that is missing or damaged. Clinical roles only. Evidence: `services/documents.test.ts`, `backup/documents-backup.test.ts`, `backup/restore-crash.test.ts`, `documents-ui.test.tsx`, E2E "keeps patient documents encrypted, shows them, and restores them on another computer", cross-OS CI job
- [x] T3.15 P1 Backups with many documents: automatic backups keep each encrypted document once per backup folder (`dcm-documents`, ADR-24) instead of up to 23 complete copies, read them all back every time and repair those missing or damaged. Manual backups stay one complete file. A backup that does not fit is refused before writing; a restore without some documents needs the user's agreement. Measured with 40 files of 20 MB: the first automatic backup writes 0.8 GB in 5 s, the next one adds only the database and takes 3 s (manual, complete: 9 s); longest stall of the window 26 ms. Evidence: `backup/documents-backup.test.ts`, `backup/backup-crash.test.ts` (killed while copying documents), `backup-ui.test.tsx`, E2E "keeps patient documents encrypted, shows them, and restores them on another computer", cross-OS CI job (both kinds)
- [ ] T3.16 P2 Bring one missing or damaged document back from an older backup, or from the `dcm-documents` folder of the automatic ones, without restoring everything
- [x] T3.7 P1 Opening hours, breaks and holidays (FR-APT-6, migration `0008_opening`): weekly hours with one break, closed days with a reason, Tunisian public holidays proposed for a year with estimated dates for the religious ones. The calendar shows what is closed; booking, moving or taking back an appointment then is asked first. Administrators set them and see only the number of appointments affected. Evidence: `services/opening.test.ts`, `calendar/holidays.test.ts` (dates published for 2026 and 2027), `opening-ui.test.tsx`, `lib/calendar.test.ts`, E2E "sets opening hours and closed days", cross-OS CI job
- [x] T3.17 P1 Waiting list (FR-APT-4, migration `0009_waiting_list`): dentist or any, duration, days, earliest and latest time, urgent or normal. A cancelled appointment and the booking form propose the patients a free time suits: the whole appointment must fit before the dentist's next one, within the opening hours, with nothing else booked for the patient. Booking takes the patient off the list in the same transaction, so a request cannot be booked twice on one computer. Evidence: `services/waiting.test.ts`, `waiting-ui.test.tsx`, E2E "offers the time of a cancelled appointment to a patient of the waiting list", cross-OS CI job
- [x] T3.18 P1 Hours of a period (FR-APT-6, Q-B17, migration `0011_seasons`): Ramadan, summer or another period has a name, a first and a last day and its own weekly hours, which replace the usual ones on those days. A new period starts from the usual hours; two periods cannot share a day. The calendar, the question before booking and the waiting list follow them, and the administrator sees how many appointments to come fall outside. The dates are entered by the clinic each year. Evidence: `services/opening.test.ts` (first and last day, overlap, migration of an existing database), `opening-ui.test.tsx`, E2E "sets opening hours and closed days", cross-OS CI job
- [x] T3.8 P1 Visits on the patient file (FR-PAT-7): appointments to come, then the history with the latest first, cancelled and missed ones included, the date of the last completed visit and the number of missed appointments. An appointment of an earlier day that nobody followed up stays in the history as it was left. Roles that read appointments. Procedures join it in Phase 4, invoices and payments in Phase 5. Evidence: `services/appointments.test.ts`, `visits-ui.test.tsx`, `ipc-authorization.test.ts`, E2E "books, moves, follows and cancels appointments, across a restart"
- [ ] T3.9 P1 Reminder lists (call list for tomorrow)
- [ ] T3.10 P2 Patient merge (audited)
- [~] T3.11 P1 Synthetic data generator for demos and performance tests (never real data). Done: deterministic generator for tests (`test-fixtures/synthetic-patients.ts`). Open: filling a demo clinic in a development build
- [x] T3.12 P1 Backup snapshot and its read-back check moved to worker threads (`backup/database-tasks.ts`, `backup/backup-worker.ts`), needed before documents (T3.6) and years of history. With 50 000 patients the longest freeze of the main thread during a complete backup went from 1.6 s to about 20 ms (test, development container; limit asserted: 500 ms), and the clinic keeps writing meanwhile. Quitting ends a running snapshot before the database is closed, and a check that could not run never marks a good backup as damaged. Evidence: `backup/database-tasks.test.ts`, `backup/backup-crash.test.ts` (killed while the worker writes the snapshot), E2E first run and packaged-app test (`backup_worker_ready`)
- [ ] T3.14 P2 Restore: the re-keying, migration and last integrity check of the restored copy still run on the main thread (the check of the backup file itself no longer does). The window freezes for those seconds, while the user waits for the restore anyway

## Phase 4 — Dental records
- [ ] T4.1 P0 Odontogram component (SVG, accessible, keyboard navigable; permanent/primary/mixed; surfaces)
- [ ] T4.2 P0 Condition/procedure catalogues (fr/ar/en labels, CNAM mapping placeholder Q-B6)
- [ ] T4.3 P0 Tooth condition history (supersession model) and historical view
- [ ] T4.4 P0 Append-only clinical notes with amendments
- [ ] T4.5 P0 Treatment plans (phases, alternatives, estimates, acceptance)
- [ ] T4.6 P1 Clinical examination form
- [ ] T4.7 P1 Procedure records linked to appointments and plan items

## Phase 5 — Finance
- [ ] T5.1 P0 Decide invoice numbering with accountant (Q-T3) and tax settings (Q-T1, Q-T2)
- [ ] T5.2 P0 Invoices, lines, credit notes (append-only)
- [ ] T5.3 P0 Payments, reversals, allocations; balances as views; property tests
- [ ] T5.4 P0 Receipts and invoices as PDF (local generation, fr/ar/en, Arabic shaping)
- [ ] T5.5 P1 Expenses; cash closing; outstanding/ageing reports

## Phase 6 — Synchronisation
- [ ] T6.1 P0 Server: PostgreSQL migrations, device registry, push/pull/cursor endpoints
- [ ] T6.2 P0 Device registration/approval, signed requests, certificate pinning
- [ ] T6.3 P0 Client sync worker: backoff, batching, cursor, recovery after server/workstation restore
- [ ] T6.4 P0 Inbox application with version checks and conflict policies. Appointments: flag overlaps after a merge (FR-APT-8); `starts_at` and `ends_at` always travel together and must be merged as one value
- [ ] T6.5 P0 Multi-device fault-injection test suite (SYNCHRONIZATION.md §9) with PostgreSQL in CI
- [ ] T6.13 P0 Device registration assigns each computer its file-number letter: two installations set up separately both start at `A` today (`allocateFileNumber`). The inbox must flag, not reject, two patients received with the same file number (the column is UNIQUE), and rebuild `patient_search_index` rows for patients received
- [ ] T6.6 P1 Conflict review UI and resolution events
- [ ] T6.7 P1 End-to-end payload encryption with clinic data key
- [ ] T6.12 P1 Account synchronisation design (accounts, roles, credentials across workstations), reviewed explicitly before implementation: end-to-end encrypted, no password hash readable by the server, revocation and conflict rules. Until it is approved, `user_credential` stays in `LOCAL_ONLY_ENTITIES` and the contract tests pin it there
- [ ] T6.8 P1 Document blob synchronisation
- [ ] T6.9 P1 Server packaging (Windows service / macOS launchd / Docker for NAS) and server backups
- [ ] T6.10 P1 Push audit-chain anchors to the server; server-side verification
- [ ] T6.11 P1 Clock sanity check on every exchange (T31); duplicate device-id detection (T30)

## Phase 7 — Inventory and administration
- [ ] T7.1 P0 Items, lots/expiry, append-only movements, suppliers, alerts
- [ ] T7.2 P1 Retention policies and secure deletion (Q-L2)
- [ ] T7.3 P1 Data-subject export (Q-L5)

## Phase 8 — Reporting and notifications
- [ ] T8.1 P0 Dashboard KPIs (FR-DSH-1..6)
- [ ] T8.2 P1 Financial and activity reports; accountant export (Q-T5)
- [ ] T8.3 P1 Notification centre
- [ ] T8.4 P1 Document templates: certificates, prescriptions, estimates (Q-B7)

## Phase 9 — Release
- [ ] T9.1 P0 Full security review and IPC/sync penetration test
- [ ] T9.2 P0 Code signing (Windows) and notarisation (macOS) — certificates owned by the clinic (R6). Evidence from PR 2b CI: an unsigned macOS build (signature broken by the fuse step) cannot reread its own Keychain item at the next launch (`errSecAuthFailed`) and opens the recovery screen; release builds must be signed after the fuses are set, and the packaged-app test must run on the signed build
- [ ] T9.3 P0 Installers for Windows and macOS from CI; upgrade test from previous version with data
- [ ] T9.4 P1 Update strategy (offline-friendly, manual or LAN-distributed)
- [ ] T9.5 P1 Performance and accessibility audits
- [ ] T9.6 P1 User guide in fr/ar/en
- [ ] T9.7 P0 Go-live checklist including legal gate
- [ ] T9.8 P0 Native Tunisian Arabic review of all strings and documents
- [ ] T9.9 P1 Packaged-app E2E with a test-only build flavour (fuses block Playwright on production builds)
- [x] T9.10 P2 Moved to Phase 1 review 2 (T1.22)
- [ ] T2.14 P2 Renderer bundle analysis and code-splitting per module (moved from Phase 2 by the owner, 2026-12-22; the renderer is a single 1.4 MB JavaScript chunk today)
