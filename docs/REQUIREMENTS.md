# Software Requirements Specification

**Product:** Dental Clinic Management System (working name "Dental Clinic Manager")
**Version of this document:** 0.1 (Phase 1)
**Status:** Draft. Items marked **[OPEN]** need a decision from the clinic or a legal/tax professional; they are collected in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md).

## 1. Purpose and scope

A desktop application for the daily clinical and administrative work of a dental practice in Tunisia: patients, appointments, dental charting, treatment plans, invoicing and payments, inventory, staff accounts and documents.

The software runs on Windows and macOS, works entirely offline on each computer, and synchronises the computers of the clinic through a clinic server on the local network. Remote synchronisation between sites is optional and disabled until a legal and security review approves it.

Out of scope for version 1: online patient booking portal, SMS/e-mail gateways that send patient data to third parties (reminders are managed locally first; see FR-APT-7), electronic claims to CNAM (pending [OPEN] Q-B6), imaging device integration (DICOM), mobile apps, Linux.

## 2. Users and roles

| Role | Typical person | Main needs |
|---|---|---|
| Dentist (practitioner) | The dentist, associate dentists | Full clinical record, charting, treatment plans, prescriptions, own financial overview |
| Assistant | Dental assistant | Prepare consultations, view clinical data needed for care, record procedures under a dentist |
| Receptionist | Front desk | Patient registration, appointments, payments, receipts; **no** access to clinical notes beyond what scheduling needs |
| Administrator | Clinic owner or office manager | Users, permissions, settings, reports, backups, audit history |
| System (device) | A registered computer | Synchronisation, backups |

Roles are configurable; the default permission matrix is defined in Phase 2 (TASKS T2.6). One person may hold several roles.

## 3. Operating context

- Clinic of 1–5 computers (e.g. reception, dentist's office, administration), Windows 10/11 or macOS 13+.
- Unreliable internet and occasional power cuts: the application must never lose committed data on a power cut and must never require internet.
- Languages: French (default), Arabic (full RTL), English; selectable per user, switchable live.
- Currency: Tunisian dinar (TND, 3 decimals). Timezone: Africa/Tunis (UTC+1, no DST).
- Data is sensitive health data under Tunisian Organic Law 2004-63 (see [SECURITY_REVIEW.md](SECURITY_REVIEW.md)).

## 4. Functional requirements

Priority: **M** = must (version 1), **S** = should, **C** = could.

### 4.1 Dashboard (FR-DSH)

| ID | Requirement | Pri. |
|---|---|---|
| FR-DSH-1 | Today's appointments with status, next patient highlighted | M |
| FR-DSH-2 | Patient statistics (new patients, visits) for a selectable period | S |
| FR-DSH-3 | Revenue overview (collected, invoiced) — visible only with financial permission | M |
| FR-DSH-4 | Outstanding balances total and list | M |
| FR-DSH-5 | Upcoming appointments (next days) and waiting list size | M |
| FR-DSH-6 | Notifications: sync conflicts awaiting review, stock alerts, expiring materials, failed backups | M |
| FR-DSH-7 | Workstation status: database, encryption, sync, pending changes (**implemented in Phase 1**) | M |

### 4.2 Patients (FR-PAT)

| ID | Requirement | Pri. |
|---|---|---|
| FR-PAT-1 | Register a patient: names (Latin and/or Arabic script), sex, date of birth, phone(s), address, national ID (CIN) or passport (optional), insurance (CNAM regime/number, mutual) | M |
| FR-PAT-2 | Unique internal ID (UUIDv7) plus human-readable file number unique across devices, allocated offline **[OPEN Q-B1 format]** | M |
| FR-PAT-3 | Medical history questionnaire (conditions, medications, pregnancy, smoking, etc.) with versioning: each update keeps the previous version | M |
| FR-PAT-4 | Allergies with severity, prominently shown on every clinical screen | M |
| FR-PAT-5 | Attach documents (scans, X-ray images, PDFs), encrypted at rest | M |
| FR-PAT-6 | Search by name in either script, phone, file number, CIN; diacritic- and case-insensitive; results < 200 ms for 50 000 patients | M |
| FR-PAT-7 | Visit history timeline (appointments, procedures, invoices, payments) | M |
| FR-PAT-8 | Duplicate detection on registration (same name + birth date or phone) and an audited merge procedure | S |
| FR-PAT-9 | Guardian/responsible party for minors | M |
| FR-PAT-10 | Data subject rights: export a patient's data, record rectification requests **[OPEN Q-L5]** | M |

### 4.3 Appointments (FR-APT)

| ID | Requirement | Pri. |
|---|---|---|
| FR-APT-1 | Day, week and month calendar per practitioner and per chair (one dentist and one chair, Q-B15: the calendar per practitioner covers both) | M |
| FR-APT-2 | Create, move (drag and drop), resize, cancel (with reason), mark no-show | M |
| FR-APT-3 | Statuses: scheduled, confirmed, arrived, in chair, completed, cancelled, no-show | M |
| FR-APT-4 | Waiting list with preferred times; offer freed slots | M |
| FR-APT-5 | Appointment types with default durations and colours | M |
| FR-APT-6 | Clinic opening hours, breaks, holidays (Tunisian public holidays configurable, including movable religious holidays) | M |
| FR-APT-7 | Reminders: list of patients to call/message for tomorrow; optional SMS gateway later after legal review **[OPEN Q-B8]** | S |
| FR-APT-8 | Detect double-booking across devices (sync conflict on the same chair/time is flagged, not silently resolved) | M |

### 4.4 Dental records (FR-DEN)

| ID | Requirement | Pri. |
|---|---|---|
| FR-DEN-1 | Interactive odontogram: permanent (32), primary (20) and mixed dentition (**implemented, T4.1**) | M |
| FR-DEN-2 | Tooth numbering display configurable: FDI (default), Universal, Palmer; FDI stored internally (**primitives implemented in Phase 1**) | M |
| FR-DEN-3 | Tooth and surface conditions (caries, restoration, crown, missing, implant, root canal, fracture, mobility…) from a catalogue (**implemented, T4.1 to T4.3; fixed list confirmed by the clinic, Q-B21**) | M |
| FR-DEN-4 | Procedure catalogue with codes, default fees and CNAM nomenclature mapping (**implemented, T4.2; CNAM code as typed until Q-B6**) | M |
| FR-DEN-5 | Clinical examination records (chief complaint, findings, periodontal notes) (**implemented, T4.6; sections to confirm: Q-B22**) | M |
| FR-DEN-6 | Treatment plans with phases, alternatives, estimates and patient acceptance (**implemented, T4.5; signature: Q-L11**) | M |
| FR-DEN-7 | Clinical notes: append-only; corrections are signed amendments linked to the original (**implemented, T4.4; legal signature: Q-L7**) | M |
| FR-DEN-8 | Complete historical view: odontogram state at any past date (**implemented, T4.3**) | S |
| FR-DEN-9 | Periodontal charting | C |

### 4.5 Finance (FR-FIN)

| ID | Requirement | Pri. |
|---|---|---|
| FR-FIN-1 | Invoices from completed procedures or manually; sequential numbering without gaps per fiscal year **[OPEN Q-T3 multi-device numbering]** | M |
| FR-FIN-2 | Issued invoices are immutable; corrections via credit note (avoir) | M |
| FR-FIN-3 | Payments: cash, cheque, card, bank transfer, insurance; partial payments; payments are immutable, corrected by reversal | M |
| FR-FIN-4 | Receipts (reçus) printable and PDF | M |
| FR-FIN-5 | Patient balances and ageing of outstanding amounts | M |
| FR-FIN-6 | Expenses with categories and attachments | M |
| FR-FIN-7 | Reports: daily cash closing, revenue by period/practitioner/procedure, outstanding | M |
| FR-FIN-8 | TND formatting with 3 decimals; integer millimes internally (**implemented in Phase 1**) | M |
| FR-FIN-9 | Configurable VAT rate(s), fiscal stamp (timbre fiscal), clinic tax identifier (matricule fiscal) and invoice mentions **[OPEN Q-T1, Q-T2]** | M |
| FR-FIN-10 | Daily cash closing locks the day's cash payments | S |

### 4.6 Inventory (FR-INV)

| ID | Requirement | Pri. |
|---|---|---|
| FR-INV-1 | Materials and equipment catalogue with units | M |
| FR-INV-2 | Stock movements (receipt, consumption, adjustment, loss) — append-only; quantity is derived | M |
| FR-INV-3 | Suppliers and purchase history | M |
| FR-INV-4 | Lots and expiry dates; alerts before expiry | M |
| FR-INV-5 | Minimum stock thresholds and alerts | M |
| FR-INV-6 | Equipment maintenance schedule (e.g. autoclave) | C |

### 4.7 Administration (FR-ADM)

| ID | Requirement | Pri. |
|---|---|---|
| FR-ADM-1 | User accounts with strong password policy; Argon2id hashing | M |
| FR-ADM-2 | Role-based permissions; per-user overrides | M |
| FR-ADM-3 | Session lock after inactivity; quick unlock by PIN on a trusted workstation **[OPEN Q-B9]** | M |
| FR-ADM-4 | Audit history: who did what, when, on which device; tamper-evident (**foundation implemented in Phase 1**) | M |
| FR-ADM-5 | Clinic settings: identity, practitioners, chairs, hours, numbering, tax settings, document templates | M |
| FR-ADM-6 | Device registration and revocation for synchronisation | M |
| FR-ADM-7 | Per-user preferences, including language (**workstation-level in Phase 1, per user in Phase 2**) | M |

### 4.8 Documents (FR-DOC)

| ID | Requirement | Pri. |
|---|---|---|
| FR-DOC-1 | Patient documents (upload, view, categorise) | M |
| FR-DOC-2 | Generated documents: medical certificate, prescription, treatment plan/estimate (devis), invoice, receipt — in the patient's chosen language (FR/AR/EN) | M |
| FR-DOC-3 | PDF export, generated locally (no cloud service) | M |
| FR-DOC-4 | Encrypted backup to a local/external drive on schedule and on demand; restore with integrity verification | M |
| FR-DOC-5 | Backup reminders and status on the dashboard | M |

### 4.9 Synchronisation (FR-SYN)

See [SYNCHRONIZATION.md](SYNCHRONIZATION.md).

| ID | Requirement | Pri. |
|---|---|---|
| FR-SYN-1 | Every workstation fully functional offline | M |
| FR-SYN-2 | LAN synchronisation through a clinic sync server | M |
| FR-SYN-3 | Idempotent, retryable, resumable exchange; no duplicates after network failures or restarts | M |
| FR-SYN-4 | Conflict detection; clinical conflicts preserved and reviewed by an authorised user; financial records append-only | M |
| FR-SYN-5 | Sync status visible (last success, pending changes, conflicts) | M |
| FR-SYN-6 | Device registration with mutual authentication; revocation | M |
| FR-SYN-7 | Optional remote synchronisation, disabled by default, enabled only after legal approval **[OPEN Q-L3]** | C |

## 5. Non-functional requirements

| ID | Requirement |
|---|---|
| NFR-1 Offline | No feature listed in §4 depends on internet access. No network call to third-party services at runtime. |
| NFR-2 Durability | A committed transaction survives a power cut (SQLite WAL + `synchronous=FULL`). |
| NFR-3 Integrity | Critical operations are single database transactions; financial and clinical history is never silently overwritten. |
| NFR-4 Security | Encryption at rest (SQLCipher-compatible, 256-bit key protected by the OS), TLS 1.2+ in transit, Argon2id passwords, RBAC, audit log. See SECURITY_REVIEW.md. |
| NFR-5 Privacy | No patient data in logs, analytics, crash reports, tests or development environments. No telemetry. |
| NFR-6 Performance | Start-up < 3 s on a 5-year-old PC; patient search < 200 ms at 50 000 patients; calendar week view < 300 ms. |
| NFR-7 i18n | 100 % of UI strings translated in fr/ar/en; CI fails on missing keys; Arabic fully RTL. |
| NFR-8 Accessibility | Keyboard operable; visible focus; WCAG 2.1 AA contrast in both themes. |
| NFR-9 Portability | Windows 10/11 x64, macOS 13+ (Intel and Apple Silicon). |
| NFR-10 Maintainability | Strict TypeScript, modular packages, automated tests in CI on all supported OSes, versioned forward-only migrations. |
| NFR-11 Recoverability | Encrypted backups; documented restore; RPO ≤ 24 h without sync, ≈ minutes with sync. |
| NFR-12 Upgradability | Application updates never lose data; migrations are tested against previous schema versions. |

## 6. Constraints

- No shared SQLite files over network drives.
- No automatic last-write-wins for clinical or financial data.
- No real patient data until the legal and security reviews in [SECURITY_REVIEW.md](SECURITY_REVIEW.md) §6 are completed.
- No hosting outside Tunisia assumed lawful; any cross-border transfer needs prior legal approval.

## 7. Acceptance

The product is accepted when every **M** requirement is implemented and tested, the release criteria in [ROADMAP.md](../ROADMAP.md) are met, and the clinic has validated its workflows in a pilot with synthetic data.
