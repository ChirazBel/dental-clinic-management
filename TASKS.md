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
- [x] T1.14 P1 macOS E2E job with real Keychain (Apple Silicon runner)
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
- [ ] T1.28 P2 Investigate a one-off outbound connection attempt to `redirector.gvt1.com` seen on the first unpackaged Linux launch in a fresh container (not reproducible on re-runs; blocked by the sandbox proxy). Confirm no Chromium component reaches the network on Windows/macOS packaged builds
- [ ] T1.29 P2 Chromium still creates an empty directory at the default (production) profile path in development runs, before the app redirects its data directory

## Phase 2 — Security foundation and administration basics

- [ ] T2.1 P0 Migration `0002_users`: user_account, role, role_permission, user_role, session
- [ ] T2.2 P0 Password hashing with Argon2id (`@node-rs/argon2`, N-API) + policy + lockout; tests
- [ ] T2.3 P0 First-run wizard: clinic profile, first administrator, recovery passphrase
- [ ] T2.4 P0 Login screen, session management, inactivity auto-lock, logout
- [ ] T2.5 P0 Authorisation middleware in IPC (`handle(channel, permission, fn)`), deny by default; tests per channel
- [ ] T2.6 P0 Default role/permission matrix (pending Q-L6 confirmation) documented in SECURITY_REVIEW.md
- [ ] T2.7 P0 Encrypted backup (snapshot + documents + manifest) and verified restore; CI round-trip on all OSes
- [ ] T2.8 P1 Per-user language/theme preferences (workstation default for login screen)
- [ ] T2.9 P1 Users & roles administration screens (fr/ar/en)
- [ ] T2.10 P1 Audit log viewer with filters and chain verification
- [ ] T2.11 P1 Startup integrity check (`PRAGMA integrity_check` on schedule, quick_check at start) and user-facing recovery dialog
- [ ] T2.12 P1 Toast/notification and form validation components (shadcn) with translated zod error messages
- [ ] T2.13 P2 Dependabot / `npm audit` CI job with allow-list for dev-only advisories
- [ ] T2.14 P2 Renderer bundle analysis and code-splitting per module
- [ ] T2.16 P1 Record audit-chain anchors in every backup manifest and verify them on restore
- [ ] T2.17 P0 Restore onto another computer issues a new device identity (SECURITY_REVIEW T30); test
- [ ] T2.18 P1 Backup/restore design accounts for Chromium's `Local State` file in the data directory, which on Windows holds the DPAPI-wrapped OS encryption key used by safeStorage (to verify on Windows)

## Phase 3 — Patients and appointments

- [ ] T3.1 P0 Patient schema + repository via `recordChange`; zod validation; file-number series (Q-B1)
- [ ] T3.2 P0 Patient registration/edit forms (Arabic + Latin names, `dir="auto"`), duplicate detection
- [ ] T3.3 P0 Search: FTS5 with Arabic/Latin normalisation; performance test at 50k synthetic patients
- [ ] T3.4 P0 Medical history (versioned) and allergies with persistent alert banner
- [ ] T3.5 P0 Appointment schema, calendar day/week/month views, create/move/cancel/no-show
- [ ] T3.6 P1 Patient documents: encrypted file store, viewer, categories
- [ ] T3.7 P1 Waiting list; opening hours; holidays
- [ ] T3.8 P1 Visit history timeline
- [ ] T3.9 P1 Reminder lists (call list for tomorrow)
- [ ] T3.10 P2 Patient merge (audited)
- [ ] T3.11 P1 Synthetic data generator for demos and performance tests (never real data)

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
- [ ] T6.4 P0 Inbox application with version checks and conflict policies
- [ ] T6.5 P0 Multi-device fault-injection test suite (SYNCHRONIZATION.md §9) with PostgreSQL in CI
- [ ] T6.6 P1 Conflict review UI and resolution events
- [ ] T6.7 P1 End-to-end payload encryption with clinic data key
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
- [ ] T9.2 P0 Code signing (Windows) and notarisation (macOS) — certificates owned by the clinic (R6)
- [ ] T9.3 P0 Installers for Windows and macOS from CI; upgrade test from previous version with data
- [ ] T9.4 P1 Update strategy (offline-friendly, manual or LAN-distributed)
- [ ] T9.5 P1 Performance and accessibility audits
- [ ] T9.6 P1 User guide in fr/ar/en
- [ ] T9.7 P0 Go-live checklist including legal gate
- [ ] T9.8 P0 Native Tunisian Arabic review of all strings and documents
- [ ] T9.9 P1 Packaged-app E2E with a test-only build flavour (fuses block Playwright on production builds)
- [x] T9.10 P2 Moved to Phase 1 review 2 (T1.22)
