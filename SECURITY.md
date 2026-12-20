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

See [docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md) for the threat model and controls.
