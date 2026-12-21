# Security policy

This application processes health data of patients in Tunisia. Security and confidentiality are core requirements, not features.

## Reporting a vulnerability

Do not open a public issue. Report privately to the repository owner through GitHub's private vulnerability reporting ("Security" tab → "Report a vulnerability"). Include steps to reproduce; **never include real patient data**.

## Supported versions

Only the latest release receives security fixes. No release is approved for real patient data yet (see the go-live gate in [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md)).

## Principles

- Data is encrypted at rest on every workstation and in transit between workstations and the clinic server.
- The application sends no data to third parties: no telemetry, analytics, crash-reporting services, font/CDN downloads or AI services.
- Least privilege: role-based access enforced in the main process.
- Clinical and financial history is append-only and audited with a tamper-evident log.
- Development and testing use synthetic data only.
- Legal compliance with Tunisian Organic Law 2004-63 is assessed by qualified Tunisian professionals, not assumed from foreign standards.

## Current status (Phase 1, not approved for real patient data)

In place and tested on Windows, macOS and Linux CI:

- Encrypted local database (SQLCipher, random 256-bit key) with the key protected by the operating system (Windows DPAPI, macOS Keychain) through Electron's asynchronous `safeStorage` API. The packaged app refuses to start if the OS cannot protect the key.
- Strict key handling: only a 64-hex-digit key is accepted; the key never appears in errors, logs, the diagnostic log or IPC responses.
- Isolated renderer served from its own `app://renderer` origin with a strict CSP; no Node.js in the renderer; no navigation, new windows, permissions, `file://` access or outgoing network requests from web contents. Electron fuses disable RunAsNode, `NODE_OPTIONS`, `--inspect`, extra `file://` privileges, and enforce asar integrity.
- IPC accepts calls only from the top-level frame of an application window on the trusted origin, on registered channels, with schema-validated arguments; errors cross as codes.
- Tamper-evident, append-only audit log; local diagnostic log with codes only.

Remaining risks before real data (details and owners in [TASKS.md](TASKS.md)):

- **No user authentication or per-user authorisation yet** (Phase 2). Anyone who can open the app on the workstation has full access. Do not enter real patient data.
- No backups yet; losing the key file or the OS profile makes the local database unreadable (Phase 2 backups, Phase 6 re-sync).
- Installers are not code-signed or notarised (Phase 9).
- Audit anchors are not yet stored outside the database, so a local attacker with the key could rewrite the whole chain undetected (Phase 2/6).
- Intel macOS builds are not launch-tested in CI.
- A one-off outbound connection attempt from Chromium was observed once on Linux in development and is being investigated (TASKS T1.28).

See [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) for the threat model and controls.
