# Dental Clinic Management

Offline-first desktop application for managing a dental practice in Tunisia — patients, appointments, dental charts, treatment plans, invoices and payments, inventory and administration — in **French, Arabic (RTL) and English**, on **Windows and macOS**, with secure synchronisation between the clinic's computers.

> **Status: Phase 3 (patients and appointments) in progress.** Accounts and roles, encrypted backups, administration, the patient register and the appointment calendar work; the other clinical and administrative modules are built in later phases (see [ROADMAP.md](ROADMAP.md)). **Do not use with real patient data** — the legal review and the go-live checks are not complete yet.

| Français | العربية (RTL) |
|---|---|
| ![Dashboard in French](docs/images/dashboard-fr.png) | ![Settings in Arabic](docs/images/settings-ar.png) |

<sub>Screenshots from the Linux CI build, which uses a development key store (hence the warning badge); Windows and macOS builds protect the key with the operating system.</sub>

## What works today

| Area | Status |
|---|---|
| Encrypted local database (SQLCipher, OS-protected key), migrations, crash recovery | ✅ Working, tested |
| Tamper-evident audit log, change outbox for future synchronisation | ✅ Working |
| Interface in French / Arabic (RTL) / English, light/dark theme, preferences saved | ✅ Working |
| Dashboard: workstation status (database, encryption, device ID, pending changes, version) | ✅ Working |
| User accounts, roles, login and locking, administration, encrypted backup and restore | ✅ Working, tested |
| Patient register: registration, duplicate detection, search in French and Arabic | ✅ Working, tested (invented patients only) |
| Medical history and allergies, with a permanent allergy banner | ✅ Working, tested (invented patients only) |
| Appointments: day, week and month calendar, booking, moving, statuses, opening hours and closed days, waiting list, reminder list | ✅ Working, tested (invented patients only) |
| Patient documents: X-rays, photos and PDFs, encrypted, with a viewer | ✅ Working, tested (invented patients only) |
| Dental records, finance, prescriptions and certificates, inventory | ⬜ Placeholder pages only ("planned for phase N", no data entry) |
| Synchronisation between computers | ⬜ Phase 6 (sync server is a skeleton with a health endpoint) |
| Signed installers | ⬜ Phase 9 (current installers are unsigned, internal testing only) |

## Verified platforms

Verified by GitHub Actions on every pull request (no retries):

| Platform | Unit & integration tests (real encrypted DB) | App E2E, key protection | Packaged app launch |
|---|---|---|---|
| Windows (x64) | ✅ | ✅ DPAPI | ✅ |
| macOS (Apple Silicon) | ✅ | ✅ development key store (Playwright forces a mock Keychain) | ✅ Keychain |
| macOS (Intel) | on release builds | on release builds | ✅ Keychain |
| Linux (CI only, not supported for clinics) | ✅ | ✅ development key store | ✅ refuses to start without an OS keyring, as designed |

## Key properties

- **Works offline**: each computer has its own complete, encrypted database (SQLite + SQLCipher, key protected by Windows DPAPI / macOS Keychain).
- **Clinic synchronisation** through a LAN server, with idempotent events, hybrid logical clocks and conflict policies that never silently overwrite clinical or financial data (Phase 6).
- **Trilingual**: French (default), Arabic with full right-to-left layout, English; switch live without restart.
- **Tunisian context**: TND with millimes, Africa/Tunis time, FDI tooth numbering.
- **Security by design**: sandboxed renderer, typed and validated IPC, tamper-evident audit log, no telemetry, no external services.

## Repository layout

```
apps/desktop        Electron app (main / preload / React renderer)
apps/sync-server    Clinic synchronisation server (Fastify)
packages/shared     Domain primitives: money, teeth, ids, clock, sync contract
packages/i18n       fr / ar / en catalogues and formatting
docs/               Specifications and design documents
```

## Getting started

Requirements: Node.js ≥ 22.12 (`.nvmrc`), npm 10.

```bash
npm ci
```

```bash
npm run dev
```

The first `npm run dev` downloads Electron (about 100 MB) if it is missing, which can take a few minutes.

To try the application with a clinic already in use:

```bash
npm run demo
```

It makes an invented clinic in `.demo/` on first use (60 patients, two months of appointments behind and two weeks ahead, three users) and opens it. The users, their password and the recovery code are printed. `npm run demo -- --new` makes it again around today; changes made in it are lost. Never enter real patients there: the key of that database is not protected.

```bash
npm test
```

On Linux development machines without a keyring, start the app with `DCM_INSECURE_DEV_KEYSTORE=1` (development builds only; packaged builds refuse to run without OS key protection). End-to-end tests: `npm run test:e2e` (prefix with `xvfb-run -a` on headless Linux).

## Documentation

| Document | Content |
|---|---|
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | Software requirements specification |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System architecture and decision records |
| [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) | Local and server schemas |
| [docs/SYNCHRONIZATION.md](docs/SYNCHRONIZATION.md) | Offline-first sync protocol and conflict policies |
| [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) | Threat model, controls, Tunisian legal questions |
| [docs/INTERNATIONALIZATION.md](docs/INTERNATIONALIZATION.md) | Languages, RTL rules, formatting |
| [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md) | Decisions needed from the clinic, accountant and lawyer; risks |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | User guide (French) |
| [ROADMAP.md](ROADMAP.md) · [TASKS.md](TASKS.md) · [CHANGELOG.md](CHANGELOG.md) | Planning and history |
| [SECURITY.md](SECURITY.md) | Security policy |
| [CLAUDE.md](CLAUDE.md) | Contributor working agreement |
