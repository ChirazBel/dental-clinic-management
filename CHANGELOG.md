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

### Security — Phase 1 second pre-merge review
- The renderer is served from a dedicated `app://renderer/` origin instead of `file://`; the request handler serves only files inside the renderer build (no traversal, GET/HEAD only, `nosniff`, CSP also sent as a header). The `grantFileProtocolExtraPrivileges` Electron fuse is now disabled, and no `file://` URL is trusted or loadable by web contents.
- Database key validation is strict at runtime (string of exactly 64 lower-case hex digits); driver errors around keying are replaced so no message can carry the key; the connection verifies that SQLCipher is active; wrong-key errors no longer carry the driver error as `cause`.
- IPC authorisation by origin now also requires the top-level frame of an application window; unknown channels (including prototype names) and unexpected or extra arguments are rejected before any handler runs. Authentication remains Phase 2.
- The test-only `[dcm] renderer connected` line on stdout is removed. A local diagnostic log (`logs/diagnostics.log` in the data directory) records lifecycle events as codes only (values that are not short identifiers, or look like key material, are redacted; 1 MiB rotation). The packaged launch test reads it.
- The keystore uses Electron's asynchronous `safeStorage` API (the synchronous API is deprecated). Key files written by earlier builds keep working: same file format, and an E2E test on Windows and macOS opens a database whose key file was written with the synchronous API. When the OS asks for re-encryption, the new key file is verified by decryption before it atomically replaces the old one; on failure the old file is kept.
- Startup failures are logged as an error code only.
- Chromium's session data (caches, `Local State`) is stored in the application's data directory, so development and test runs no longer write caches into the production directory.

No breaking change: the key file format (version 1), database format and migrations are unchanged. The renderer's origin changed from `file://` to `app://renderer`; the renderer keeps no browser storage, so nothing is lost.
