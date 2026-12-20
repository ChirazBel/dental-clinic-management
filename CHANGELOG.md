# Changelog

All notable changes are documented here. Format: [Keep a Changelog](https://keepachangelog.com/); versions follow semantic versioning.

## [Unreleased]

### Added — Phase 1 foundation
- Specification set: requirements, architecture, database schema, synchronisation design, security review and threat model, internationalisation guide, open questions and risks, roadmap and backlog.
- npm workspaces monorepo with strict TypeScript, ESLint, Prettier and Vitest projects.
- `@dcm/shared`: TND amounts as integer millimes (parsing incl. Arabic digits, rates, allocation, formatting), FDI/Universal/Palmer tooth numbering, UUIDv7, hybrid logical clock, synchronisation event contract with per-entity conflict policies.
- `@dcm/i18n`: French, Arabic and English catalogues, language direction metadata, Africa/Tunis date formatting, catalogue parity tests.
- Desktop application: hardened Electron shell (context isolation, sandbox, CSP, navigation and permission denial, single instance), encrypted SQLite with OS-protected key, forward-only migrations, device identity, transactional outbox, hash-chained append-only audit log, typed IPC with validation, React interface with live French/Arabic/English switching (RTL), light/dark theme and workstation status dashboard.
- Electron end-to-end tests (Playwright) covering startup, renderer isolation, Arabic RTL and persistence across restarts.
- Sync server skeleton (Fastify) requiring TLS, with health endpoint and body limits.
- GitHub Actions: lint/typecheck, tests on Linux/Windows/macOS, Electron E2E on Linux/Windows/macOS, launch test of the packaged app, unsigned installer workflow.

### Fixed / hardened — Phase 1 pre-merge review
- Development builds no longer share the production data directory.
- A missing key file next to an existing database stops startup instead of generating a new key.
- `window.open` is denied instead of opening links in the system browser; web contents cannot make network requests.
- Packaged builds: no DevTools or View menu; Electron fuses enabled.
- Audit log chains are per device (multi-computer ready); anchors detect truncation; crash-recovery and WAL-encryption tests.
- Flaky E2E screenshot fixed; CI retries disabled; E2E asserts OS key protection, on-disk encryption and CSP.
- Repository hygiene test prevents committing databases, keys or backups.
