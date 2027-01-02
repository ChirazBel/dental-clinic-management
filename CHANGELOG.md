# Changelog

All notable changes are documented here. Format: [Keep a Changelog](https://keepachangelog.com/); versions follow semantic versioning.

## [Unreleased]

### Added — Lost documents
- A patient document whose file is missing or damaged on the computer can be **brought back from the backups** without restoring anything else: from the document itself, or for all documents at once on the Backups page, where another backup file can also be chosen.
- Only the exact file that was lost is put back. No recovery code is needed for the clinic's own backups, older recovery codes included. Each search that finds something missing is in the audit log.

### Changed — Restore
- The window stays usable while a backup is being restored. Before, it froze while the restored database was prepared (1.5 s with 50 000 patients).
- Fixed: a second restore could be started while the first was still being prepared, and could take its place. It is now refused with a message.
- Fixed: on Windows, a restore stopped by quitting the application could go unrecorded in the audit log.

### Fixed — Intel Macs
- The package for Intel Macs lacked the password hashing module and could not have started. Each package is now built on a machine of its own kind, and the build stops if a native module is missing or is for another processor. No installer had been released.
- CI launches the packaged app on an Intel Mac too. The release workflow also runs the end-to-end tests and launches each package before keeping its installer.
- The macOS installer files are named `…-x64.dmg` (Intel) and `…-arm64.dmg` (Apple silicon).

### Added — Phase 4: drafts
- **Drafts** of clinical notes and examinations, and of their corrections. What is typed is no longer lost when the session locks, when another page is opened or when the computer stops: the form is filled in again when its author opens the patient file.
- A draft is encrypted with the rest of the database, is visible only to its author, and is erased when the record is saved or the form is cancelled. The form says so if a text could not be kept.
- Database migration `0021_form_draft`. Older backups are migrated when restored.

### Added — Phase 4: tooth numbering
- **Tooth numbering** in the settings: FDI, Universal (American) or Palmer, for each user. The dental chart, the plans and the treatments done follow it, and the chart says which one is used. FDI stays the default.
- Only the display changes. Numbers typed in notes and examinations are left as they were written.
- Database migration `0020_tooth_notation`. Older backups are migrated when restored.

### Added — Phase 4: clinical examinations
- **Clinical examinations** on the patient file: the reason for the visit, what the dentist observes outside and inside the mouth, gums, occlusion, oral hygiene and a conclusion. Only what was filled in is shown. The visit of that day is linked automatically.
- A correction opens the whole text again and keeps the earlier versions readable. An examination recorded in the wrong file is cancelled with a reason and stays readable.
- Dentists and assistants only; reception sees none of it. Assistants can write if the clinic allows clinical notes, and the option now says so.
- Database migration `0019_clinical_exam`. Older backups are migrated when restored.

### Added — Phase 4: treatments done
- **Treatments done** on the patient file: the procedure, the tooth and its surfaces, the day, the dentist, the fee, and who recorded it. The visit of that day is linked automatically.
- An item of an accepted plan can be chosen, which fills in the rest. The plan then shows the day it was done, and it cannot be done twice.
- A recorded treatment is never changed: a mistake is cancelled with a reason and stays visible.
- Dentists and assistants only; reception sees none of it. Assistants can record if the clinic allows it, under the name of the dentist.
- Fixed: cards of the patient file without content had no space below their text.
- Database migration `0018_procedure_record`. Older backups are migrated when restored.

### Added — Phase 4: treatment plans
- **Treatment plans** on the patient file: procedures from the clinic's list, phase by phase, each with its fee and, if useful, a tooth and its surfaces. The estimated total is shown in dinars and says when a fee is still to be decided.
- **Other options** of the same plan side by side. Recording that the patient accepts one declines the others that are still drafts.
- **An accepted plan can no longer be changed.** Its total and date are kept, also when the treatment is completed or stopped. Changing the clinic's fees or procedures never changes a plan.
- Dentists write plans, assistants read them, reception sees none of it.
- Database migration `0017_treatment_plan`. Older backups are migrated when restored.

### Added — Phase 4: procedures of the clinic
- **Clinic procedures** in the administration page: names in French, Arabic and English, category, the clinic's own code, usual fee and CNAM code. The clinic fills the list; the application proposes no procedure and no fee.
- A fee is typed in dinars and shown as it was understood, so that "1.500" is not mistaken for 1500 dinars. An empty fee means that it varies, which is not the same as free.
- Database migration `0016_procedure_catalogue`. Older backups are migrated when restored.
- The list of findings of the dental chart is confirmed by the clinic (Q-B21).

### Added — Phase 4: clinical notes
- **Clinical notes** on the patient file, with author and time, optionally about a visit. A saved note is never changed: it is completed, corrected or withdrawn beside the original.
- Dentists and assistants only; reception sees none of it. Assistants can write if the clinic allows it.
- Database migration `0015_clinical_note`. Older backups are migrated when restored.

### Added — Phase 4: dental chart
- **Dental chart** on the patient file: permanent, primary or mixed dentition, with the mouse or the keyboard. Findings are told apart by shape as well as colour, and each tooth is described in words.
- **Findings** on a tooth or its faces: caries, filling, crown, root canal treatment, missing tooth, implant and others (list confirmed by the clinic, Q-B21). A finding is replaced or closed with a reason, never changed or deleted.
- **Chart of a past day**, read only, and the complete history with who recorded what.
- Dentists and assistants only; reception sees none of it. Assistants can record if the clinic allows it.
- Database migration `0014_tooth_condition`. Older backups are migrated when restored.

### Added — Phase 3: patient register
- **Patients page** (dentist and reception; read-only for the assistant): registration and editing of the administrative file, with names in French and/or Arabic, contact details, identity document, CNAM and mutual insurance, and the person responsible for a minor.
- **Search** by name in either script (accents, tashkeel, alef forms, the article and "Ben Salah / Bensalah" do not matter), phone in any format, file number, CIN or passport.
- **Duplicate detection** before saving: same identity document, same name and birth date, or same phone.
- **File numbers** are assigned automatically and stay unique offline (`A-00001`, provisional format, Q-B1); an existing paper number can be typed instead.
- Database migration `0004_patients`. Older backups are migrated when restored.
- Every patient screen reminds users that real patient data is not allowed yet.

### Added — Phase 3: medical history and allergies
- **Medical questionnaire** on the patient file: conditions (yes, no or not asked), details, current medication, pregnancy and smoking. Every save adds a version; earlier versions stay readable.
- **HIV** has its own question, as the clinic asked. The earlier question that mixed it with hepatitis is no longer asked; answers already given to it stay visible.
- **Allergies** with severity and reaction. An allergy is withdrawn with a reason, never deleted.
- **Allergy banner** above the patient file. It distinguishes "no known allergies (patient asked)" from "not recorded".
- Dentists and assistants only; reception sees none of it. Assistants can edit if the clinic allows it.
- Database migration `0005_medical_history`.

### Added — Phase 3: appointments
- **Calendar** by day (one column per dentist), week and month, in Tunis time, with a filter by dentist. Cancelled and missed appointments are hidden until asked for.
- **Booking** from the calendar or a patient file, **moving**, and **statuses** from scheduled to completed, cancelled (with a reason) or no-show.
- **Dragging** an appointment to another time, day or dentist, or its lower edge to change the duration. The old and the new time are shown, and nothing is saved until the user confirms.
- A warning before booking over another appointment of the same dentist or patient; nothing is saved until it is confirmed.
- Moving a confirmed appointment sets it back to scheduled: the patient confirmed the earlier time.
- Dentists and reception book; assistants only read; administrators without a clinic role see nothing.
- **Visits on the patient file**: appointments to come, history, last visit and missed appointments.
- Database migration `0006_appointments`.

### Added — Phase 3: opening hours and closed days
- **Opening hours** for each day of the week, with one break, set by an administrator.
- **Closed days**: leave, training and public holidays. The Tunisian public holidays of a year are proposed in one list; the dates of the religious ones are estimates to check and correct. The administrator sees how many appointments are already booked on a closed day.
- The **calendar** greys out closed hours and names closed days. Booking, moving or taking back an appointment while the clinic is closed is asked first, never refused.
- **Hours of a period**, for Ramadan or summer: they replace the usual hours from the first to the last day. The administrator sees how many appointments already booked fall outside.
- Database migrations `0008_opening` and `0011_seasons`.

### Added — Phase 3: appointment types
- **Appointment types** (for example check-up, scaling, emergency), set by an administrator with a usual duration and one of eight colours. Choosing a type for an appointment proposes its duration.
- The **calendar** writes the type and marks the end edge of the appointment with its colour. The start edge and the background still show the status.
- A type that is removed is no longer offered; the appointments that have it keep it.
- Database migration `0010_appointment_types`.

### Added — Phase 3: waiting list
- **Waiting list** for patients who want an appointment, or an earlier one: dentist, duration, preferred days and times, and priority. It is opened from the calendar or a patient file.
- **A freed time is offered**: a cancelled appointment, and the booking form while no patient is chosen, show the waiting patients that time suits, with their phone number.
- Booking an appointment for a patient on the list takes them off it, unless asked otherwise. The form reminds the user of an appointment the patient already has.
- Database migration `0009_waiting_list`.
- Fixed: a confirmation at the bottom of the window blocked the button it covered, for as long as the pointer waited there. Clicks now go through it.

### Added — Phase 3: reminder list
- **Reminders**, opened from the calendar: the patients to call before their appointment, with every phone number and the person responsible for a child first. It opens on the next day the clinic works, so on a Saturday it shows Monday.
- One click confirms the appointment, or records that nobody answered or that a message was left. A patient whose appointment moves has to be called again.
- Nothing is sent, and no telephone number leaves the computer.
- Database migration `0012_reminder_calls`.

### Added — Phase 3: patient documents
- **Documents** on the patient file: X-rays, photos and PDFs (JPEG, PNG, WebP, PDF, 25 MB at most), with a category, a title and a date. Each file is encrypted with its own key.
- **Viewer** for images and PDFs inside the application, with zoom, under the allergy banner. Scripts and links in a PDF are never active.
- A wrong description is corrected and a wrong document withdrawn with a reason; both stay in the record.
- **Backups and restores include the documents.** One that is missing or damaged on the computer does not stop the backup, which says so.
- Dentists and assistants only.
- The menu entry kept for generated documents is now called "Prescriptions" (phase 8).
- Database migration `0007_documents`. New dependency: PDF.js (ADR-22).

### Added — Phase 3: merging duplicate files
- **Merge a duplicate**, from the patient file (dentists only): the two files are compared side by side, with a warning when the sex, date of birth or identity document differs, and the file to keep is chosen.
- Appointments, waiting list, allergies, medical history and documents of both files are shown together. The kept file is also found by the names and numbers of the duplicate.
- When both files have medical answers, those of the other file stay in view until the questionnaire has been reviewed and saved.
- Nothing is copied, moved or deleted: the files can be **separated** again.
- Database migration `0013_patient_merge`; new permission `patient.merge`.

### Added — Phase 3: demonstration clinic
- `npm run demo` opens a development build on an invented clinic: 60 patients, two months of past appointments, two weeks ahead, reminders, waiting list, medical files and documents. Its phone numbers cannot be dialled. Nothing of it is in the packaged application.

### Changed — Phase 3: backups with many documents
- **Automatic backups store each patient document once**, encrypted, in the folder `dcm-documents` next to them, instead of a complete copy in every backup. **Keep that folder with the backups.** Every automatic backup reads all documents back and repairs those missing or damaged there.
- **A manual backup is still one complete file**, which can be taken elsewhere on its own.
- A restore whose documents are not all there is refused until the user accepts it.
- A backup that does not fit on the disk is refused before anything is written.
- The backup offered when quitting counts as an automatic one: it is removed later by the same retention, where it used to be kept for ever.
- Earlier backups are restored as before. Earlier versions of the application cannot open the new automatic backups of a clinic that has documents, and say so.

### Fixed
- `npm run dev` stopped with "Electron uninstall" after a fresh `npm ci`, because Electron no longer downloads itself on installation. It is now downloaded before the first start.

### Changed
- **Backups no longer freeze the window.** The encrypted snapshot and its check run in a background thread; the clinic can keep working during a backup, even with a large register.
- Quitting during a backup records the attempt as interrupted, and re-checking a backup no longer reports it as damaged when the check itself could not run.
- The translation tests require every plural form each language needs (six in Arabic).

### Added — Phase 2 PR 2c: administration completeness
- **Audit log page** (administrators): newest entries first, filters by day (Tunis time), user, action type and computer, and "show older entries". Details are limited to an allow-list (codes, identifiers, counts, yes/no, names of changed fields); hashes and raw details are never shown. Every action, entity and field has a French, Arabic and English label.
- **Audit log verification on request**: each computer's hash chain is checked against the anchors stored with every backup record and inside the newest encrypted backup files of each backup folder and computer. When these disagree, a changed, deleted, reordered or inserted entry, a cut-off or replaced log, a rewritten or deleted backup record and a missing anchor are reported, with the date of the first affected entry. A damaged, unauthenticated or missing recent backup is reported as needing attention, never as intact. The page shows the newest backup recorded in the log and the newest one confirmed by reading its file. It cannot detect a change when every trace on the computer and its connected disks is removed consistently; a backup disk kept unplugged can reveal it when connected. Each verification is recorded as `audit.verified`; viewing the log is not recorded. Never runs during a backup.
- Each `backup.created` audit entry now carries a digest of the backup's anchors, so a backup record whose anchors were rewritten without also rewriting that entry is detected even without the file.
- **Security page** (administrators, read-only by decision): the policy actually enforced (password length, Argon2id parameters, lockout, idle lock, session length, re-authentication window), encryption at rest checked on the database file itself (a plaintext database is never shown as protected), a live check of the OS key protection with its refusal reason, launch-guard state, recovery-code state (never the code), account counts and the latest log verification.
- **Clinic profile** form validates each field with the same rules as the main process and shows translated messages under the field; changes are audited by field name.
- **Notifications**: confirmations appear as toasts announced politely and dismissed after 5 s (paused while pointed at or focused); errors are announced assertively, stay until closed and are never pushed out by later notifications. Replaces the inline "saved" messages in Administration and Settings.
- **Dependency audit in CI**: an advisory in anything the application ships fails the build and cannot be accepted (Electron, React and the other bundled libraries included, although npm lists them as development dependencies); build-tool advisories fail unless reviewed one by one in `.github/audit-allowlist.json` with reason, mitigation, the dependency path they come through and expiry. The 26 current advisories are all in the electron-builder 26 packaging chain, for which no non-breaking upgrade exists; they are accepted until 2027-03-31. Dependabot proposes npm and GitHub Actions updates weekly (never merged automatically).
- **Documentation**: French user guide version 0.3 covering everything in Phase 2; administrator recovery guide in French, Arabic (pending native review) and English: code custody, rotation followed by an immediate backup, each recovery scenario and the unrecoverable case.

### Security — PR 2c pre-merge review fixes (T2.34)
- Audit verification: backup files are chosen per backup folder and per computer, so newer files on one disk no longer hide a disagreeing backup on another; files of another clinic, junk files and anything that is not a regular file (which could block the check) are ignored without taking a place.
- A damaged, unauthenticated or missing recent backup gives "Needs attention", never "No alteration found"; wording no longer claims more than what was checked.
- The security page reads encryption at rest from the database and WAL files and a keyless open attempt instead of trusting the configured cipher.
- The dependency gate treats Electron and the bundled libraries as shipped, and binds each accepted build-tool advisory to its dependency path.
- Verification and backups never run at the same time; audit entry columns are shape-checked before display; the security page labels the last verification as a past result and states what it cannot detect.

### Security — T2.33: launch switches and real OS key protection
- The installed application refuses to start when it is launched with any command-line argument other than its own internal first-run check (for example from a modified shortcut): Chromium switches could otherwise make the database key be protected by a key published in Chromium's source (`--use-mock-keychain` on macOS, `--password-store=kwallet*` on Linux) or let another program control the window (`--remote-debugging-port`). The refusal happens before any key, database, window or debugging port, with a message in French, Arabic and English.
- The operating system's key protection is now verified, not trusted by name: the app refuses a store whose encryption any published Chromium key can undo (also a GNOME session with a locked keyring, which reports a real keyring while using the fallback). Applied to the first start, key re-encryption, backup restoration and existing key files.
- New packaged-app test of hostile launches on Windows (including shortcuts), macOS (including LaunchServices) and Linux (including GNOME keyrings); E2E test of the refusal on the real Electron binary. macOS E2E tests now use the explicit development keystore (Playwright always adds the mock keychain).

### Added — Phase 2 PR 2b: encrypted backup, restore and recovery
- Encrypted backups (`.dcmbackup`, format v1): AES-256-GCM in authenticated chunks, a new key for every backup, protected by the clinic recovery code; every byte is tamper-evident. The database snapshot inside is itself encrypted under its own random key.
- Every backup is read back, decrypted and verified before it is reported as successful; an interrupted backup leaves only a `.partial` file, removed at the next start.
- Backups page for administrators: backup folders (native folder picker), "Back up now", daily automatic backup at a chosen time (Tunis time) with catch-up and retry, retention 7 daily / 4 weekly / 12 monthly, history with re-verification. Offer to back up when quitting after 24 hours without a verified backup.
- Restore with the recovery code on any computer and operating system, from the setup wizard, the Backups page (re-authentication required) or the recovery screen. The backup is fully verified before anything is replaced; the restored database gets a new encryption key and a new device identity; older schemas are migrated, newer ones refused; audit anchors checked. The swap happens at restart through a journal that completes or rolls back after a crash; previous files are kept until the next successful start.
- Startup integrity checks (quick at every start, full weekly and after an unclean shutdown) and a recovery screen when the data cannot be opened.
- Dashboard "Data protection" card shows the real backup state (ok / attention / critical) with the reason.
- Setup wizard: restore an existing backup instead of creating a clinic; choose the first backup folder and make the first verified backup at the end of setup.
- First start: the setup wizard appears only once the database encryption key has been saved by Windows or macOS and read back by a separate process (the screen shows "securing the encryption key" meanwhile, about 12 s on Windows). If the key cannot be shown to be saved within two minutes, setup stays blocked with an explanation and a Retry button. A first start interrupted by a crash or power cut no longer leaves a database the next start cannot open (T2.32).
- Migration `0003_backup`; all new strings in French, Arabic and English; cross-OS backup/restore CI jobs; E2E and packaged-app tests for backup, restore and recovery mode.

### Added — Phase 2 PR 2a: authentication, permissions and clinic setup
- First-run setup wizard (language, clinic profile, first administrator with optional dentist role, recovery code with custody warnings and typed confirmation). Setup can never be re-run once an account exists.
- Individual user accounts with Argon2id password hashing (`@node-rs/argon2`), 12-character policy accepting Arabic and accented text, common-password list, login throttling with doubling lock durations, administrator unlock.
- Four roles — dentist, dental assistant, receptionist, administrator — with the approved permission matrix in `@dcm/shared`; configurable clinical options for the dental assistant (medical history, dental chart, clinical notes); administrator rights separate from clinical rights.
- Permission enforcement on every IPC call in the main process (session state, permission, re-authentication within 5 minutes for sensitive actions); refused checks recorded in the audit log; generated authorization-matrix test.
- Sessions bound to the window in the main process; lock after 5 minutes of inactivity, on the OS lock screen and on sleep; 12-hour maximum; lock screen with "switch user"; forced password change after an administrator reset.
- Administrator recovery with the recovery code from the login screen when no administrator can log in.
- Administration page: users (create, roles, display name, disable/enable, reset password, unlock), assistant options, clinic profile, recovery-code rotation.
- Per-user language and theme, with the workstation default on setup, login and lock screens.
- Dashboard "Data protection" card for every user: recovery-code status and backup status.
- Migration `0002_security`; all new strings in French, Arabic and English.

### Fixed / hardened — PR 2a verification pass
- Password hashes never enter the sync outbox: `user_credential` is a local-only entity (versioned and audited, never queued), and the sync contract rejects events for local-only entities and any payload carrying secret material (T6.7 exposure; account sync requires a reviewed end-to-end encrypted design, T6.12).
- Recovery-code rotation is two-phase: a new code replaces the old one only when it is confirmed, so a restart or crash between issuing and confirming can no longer leave the clinic without a valid, written-down code; only the latest code can be confirmed; unconfirmed codes cannot reset a password.
- No network requests: Chromium's built-in Hunspell spell checker (which downloaded dictionaries from `redirector.gvt1.com`) is switched off where the OS spell checker is not used, and Chromium's proxy auto-discovery (WPAD lookups on the local network, seen on Windows) is disabled; every E2E launch fails on any DNS lookup or connection (Chromium network log).
- Argon2id known-answer self-test at startup, recorded in the diagnostic log and required by the packaged-app launch test on Windows and macOS.
- Intel macOS release issue (T2.31) analysed with a proposed solution and test strategy (`docs/MACOS_INTEL.md`).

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
