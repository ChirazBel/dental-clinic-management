# Roadmap

Status legend: ✅ done · 🟡 in progress · ⬜ not started. Each phase ends with its exit criteria met, tests green on Windows/macOS/Linux CI, documentation updated, and a pull request reviewed by a human.

| Phase | Scope | Status |
|---|---|---|
| 1 | Architecture, foundation, development environment | ✅ merged (PR #1) |
| 2 | Authentication, RBAC, per-user preferences, backups, settings | ✅ merged (PRs #2 to #5); T2.31 (Intel macOS package) still blocks any release |
| 3 | Patients, documents, appointments | 🟡 patient register, medical history and allergies, appointments and calendar, documents (T3.1 to T3.6) |
| 4 | Dental records and odontogram | 🟡 dental chart with findings and history (T4.1, T4.3), clinical notes (T4.4) |
| 5 | Invoices, payments, finance | ⬜ |
| 6 | Synchronisation and conflict management | ⬜ |
| 7 | Inventory, administration, retention | ⬜ |
| 8 | Reporting, notifications, document generation | ⬜ |
| 9 | Security review, hardening, packaging, release | ⬜ |

Clinic validation checkpoints (with synthetic data) after Phases 3, 4 and 5.

## Phase 1 — Foundation ✅
Delivered:
- Specification set: requirements, architecture, database schema, synchronisation, security/threat model, i18n, open questions, roadmap, backlog.
- Monorepo, strict TypeScript, ESLint, Prettier, Vitest, Playwright, GitHub Actions (Linux/Windows/macOS) and release workflow.
- `@dcm/shared`: TND money in millimes, FDI/Universal/Palmer tooth numbering, UUIDv7, hybrid logical clock, sync event contract with per-entity conflict policies.
- `@dcm/i18n`: fr/ar/en catalogues, RTL metadata, Africa/Tunis formatting, parity tests.
- Desktop app: hardened Electron shell, encrypted SQLite with OS-protected key, migrations, device identity, transactional outbox, hash-chained audit log, typed IPC, React shell with live language/theme switching, honest placeholders for unbuilt modules.
- Sync server skeleton with mandatory TLS.

Exit criteria: PR approved and merged by the owner; CI green on all three OSes (met: Windows x64, macOS arm64, Linux — unit, E2E with real OS key protection, packaged-app launch). Pre-merge architecture review completed; findings fixed or tracked in TASKS.md.

## Phase 2 — Security foundation and administration basics ✅
Plan approved 2026-12-21: [docs/PHASE2_PLAN.md](docs/PHASE2_PLAN.md). Delivered in three pull requests:
- **PR 2a** ✅ merged — Argon2id accounts, four roles (dentist, dental assistant with configurable clinical access, receptionist, administrator), permission enforcement in the IPC layer, login / 5-min idle lock / 12-h sessions, first-run clinic setup with recovery code, per-user language and theme, users administration, dashboard data-protection card.
- **PR 2b** ✅ merged (PR #3) — Encrypted backups (manual and daily, retention 7/4/12), verified restore on any computer and OS with the recovery code, new device id on restore, startup integrity check and recovery screen, cross-OS CI round trip; first-run setup held until the OS has saved the database key and a new process has verified it (T2.32).
- **T2.33** ✅ merged (PR #4) — Installed builds refuse any command-line argument except their internal first-run check, before any key, window or debugging port; the OS key protection is verified against Chromium's published fallback keys instead of trusted by name (first start, re-wrap, restore, read).
- **PR 2c** ✅ merged (PR #5; pre-merge security review fixes applied, T2.34) — Audit log viewer with verification on request against the encrypted backups (reports tampering, deletion, truncation and missing anchors whenever the computer and its connected disks disagree, and damaged or missing backups as needing attention; cannot detect a consistent removal of every local trace, which an unplugged disk or the Phase 6 server anchors can reveal), clinic profile editing, read-only security overview with encryption at rest read from the files and a live OS key-protection check, toasts and translated form validation, Dependabot and an npm audit gate, French user guide and administrator recovery guide in fr/ar/en (Arabic pending native review). Bundle analysis (T2.14) moved to Phase 9.

Exit: no screen or data channel reachable without login; permission matrix tested exhaustively; backup → restore round trip tested on CI across Windows, macOS and Linux. Real patient data stays disabled (legal gate, SECURITY_REVIEW.md §6).

## Phase 3 — Patients and appointments 🟡
Delivered so far:
- **Patient register** (T3.1, T3.2, T3.3): registration and editing in French and/or Arabic, file numbers that stay unique offline (provisional format, Q-B1), duplicate detection, search by name in either script, phone, file number or ID document. A notice on every patient screen reminds users that real patient data is not allowed yet.
- **Medical history and allergies** (T3.4): versioned questionnaire (list confirmed by the clinic, with a separate question about HIV), allergies with severity, and a permanent banner on the patient file for clinical roles.
- **Backups in the background** (T3.12): the snapshot and its check no longer freeze the window, which documents and years of history need.
- **Appointments** (T3.5): day, week and month calendar per dentist, booking, moving, cancelling and visit statuses, with a warning before double-booking. An appointment is moved or made longer by dragging it, and confirmed before it is saved. Appointment types give a usual duration and a colour. Chairs are not recorded: the clinic has one dentist and one chair (Q-B15).
- **Opening hours and closed days** (T3.7): weekly hours with a break, leave and Tunisian public holidays, shown in the calendar, with a question before booking while the clinic is closed. A period such as Ramadan or summer can have its own hours (T3.18).
- **Waiting list** (T3.17): patients who wait for an appointment or an earlier one, with the days and times that suit them. A freed time is proposed to those it suits, urgent first; booking takes them off the list.
- **Visits** (T3.8): the patient file lists the appointments to come and the history, with the last visit and missed appointments.
- **Reminder list** (T3.9): whom to call before the appointments of the next working day, with their numbers, and who did not answer. Calls are made by a person; nothing is sent.
- **Merging duplicate files** (T3.10): two files of one patient are read as one, with a review of the medical answers when both have some. Nothing is moved, so they can be separated again.
- **Demonstration clinic** (T3.11): `npm run demo` opens a development build on an invented clinic in use, to show and try the application without real data.
- **Documents** (T3.6): X-rays, photos and PDFs attached to the patient file, encrypted one by one, viewed inside the application, and included in backups and restores.
- **Smaller backups** (T3.15): automatic backups store each document once per backup folder, check all of them every time and repair damaged ones. A manual backup stays one complete file.

Full scope:
Patient registration/edit with validation, Arabic/Latin names, file numbers (Q-B1), medical history versioning, allergies banner, encrypted document storage, FTS search with Arabic/Latin normalisation, visit history; calendar day/week/month, appointment CRUD and statuses, drag-and-drop, waiting list, opening hours and holidays, reminder lists.
Exit: clinic validation of reception workflow; search < 200 ms at 50 000 synthetic patients.

## Phase 4 — Dental records
Delivered:
- **Dental chart** (T4.1, T4.3): permanent, primary and mixed dentition, findings on teeth and faces, append-only history and the chart of any past day.
- **Clinical notes** (T4.4): append-only, with corrections and withdrawals beside the original.
- **Procedures of the clinic** (T4.2): names, category, code, usual fee and CNAM code, entered by the clinic.
- **Treatment plans** (T4.5): phases, options side by side, an estimate and the patient's acceptance, after which a plan is fixed.
- **Treatments done** (T4.7): append-only, linked to the visit and to the item of the accepted plan.
- **Clinical examinations** (T4.6): append-only, corrected by a new version that keeps the earlier ones.
- **Tooth numbering** (T4.8): FDI, Universal or Palmer on screen, for each user.
- **Drafts** (T4.9): unfinished notes and examinations survive a lock, for their author only.

Full scope:
Odontogram (permanent/primary/mixed, surfaces), notation preference, condition and procedure catalogues, examinations, append-only clinical notes with amendments, treatment plans with phases/alternatives/estimates, procedure records, historical odontogram view.
Exit: dentist validation of charting workflow.

## Phase 5 — Finance
Invoices from procedures, numbering per Q-T3, credit notes, payments and reversals, allocations, receipts, balances and ageing, expenses, cash closing, tax/stamp settings (Q-T1/Q-T2), PDF invoices and receipts in fr/ar/en.
Exit: accountant review of invoice format; property tests proving balances equal the sum of immutable records.

## Phase 6 — Synchronisation
Server: PostgreSQL schema, device registration/approval/revocation, push/pull/cursor endpoints, signed requests, payload encryption. Client: sync worker with backoff, inbox application, conflict detection per policy, conflict review UI, sync status UI, document blob sync. Multi-device fault-injection test suite (SYNCHRONIZATION.md §9).
Exit: all sync test scenarios automated and green; 3-device LAN pilot with synthetic data.

## Phase 7 — Inventory and administration
Items, lots, expiry, movements, suppliers, stock alerts; clinic settings completion; retention policies and secure deletion (Q-L2); data-subject export (Q-L5).

## Phase 8 — Reporting and notifications
Dashboard KPIs, financial and clinical activity reports, exports for the accountant (Q-T5), notification centre (conflicts, stock, backups, reminders), document templates (certificates, prescriptions, estimates).

## Phase 9 — Release
Full security review and penetration test of IPC/sync, dependency audit (re-review of the accepted build-chain advisories, `.github/audit-allowlist.json`), renderer bundle analysis and code-splitting (T2.14), code signing and notarisation, installers for Windows and macOS, auto-update strategy (offline-friendly), performance tests, accessibility audit, native Arabic review, user guide in fr/ar/en, pilot and go-live checklist (legal gate in SECURITY_REVIEW.md §6).

## Final delivery criteria
Windows and macOS installers; fr/ar/en complete with RTL tested; all essential modules working; reliable offline operation; multi-computer sync tested; safe conflict handling; backup and restore working; security review complete; clinic workflows validated; documentation complete.
