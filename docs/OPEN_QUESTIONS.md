# Open questions, risks and unresolved requirements

Decisions the engineering team cannot make alone. Each item names who should answer it.
When answered, record the decision and date here and update the affected documents.

Legend: **L** legal (Tunisian lawyer / INPDP), **T** tax & accounting (expert-comptable), **B** business (the dentist / clinic), **X** technical decision needing clinic input.

## Legal (must be answered before any real patient data is entered)

| ID | Question | Who | Blocks |
|---|---|---|---|
| Q-L1 | What prior formalities apply to this processing under Organic Law 2004-63: declaration to the INPDP, prior authorisation for health data, or both? Who files them (the dentist as data controller)? | Tunisian lawyer / INPDP | Go-live |
| Q-L2 | Required retention periods for dental records, X-rays, invoices and audit logs, and what must happen at the end of the period (destruction, anonymisation, archiving) | Lawyer; Ordre des médecins dentistes; accountant for invoices | Phase 7 retention module |
| Q-L3 | Is remote synchronisation (between sites, or to a server not on clinic premises) permitted, under what conditions, and with which hosting (Tunisian hosting provider? certified?) Cross-border transfer requires INPDP authorisation — confirm. | Lawyer / INPDP | Remote sync (C) |
| Q-L4 | Patient consent and information notice: wording, languages, whether written consent is needed for health data processing and for attaching images. *The patient register records no consent until this is answered.* | Lawyer | Go-live of Phase 3 |
| Q-L5 | Data-subject rights procedures (access, rectification, opposition): response times and formats | Lawyer | Phase 3 |
| Q-L6 | Who may access what: does a receptionist accessing appointment data conflict with medical secrecy rules (Code de déontologie)? Confirm the default role matrix. **Clinic owner approved the matrix on 2026-12-21 (PHASE2_PLAN §3.4: receptionist without clinical data, dental assistant with configurable clinical access, administrator without patient data); legal confirmation still required before real data.** Also: must each consultation of a patient file be traced, not only changes? | Lawyer / Ordre | Go-live |
| Q-L7 | Requirements for electronic medical records and electronic signatures of clinical notes/prescriptions (is an electronic record legally sufficient, or must paper be kept?) **Since 2026-12-30 clinical notes (T4.4) carry the name of the logged-in user and cannot be changed, but they are not signed electronically. Since 2026-12-31 the same holds for treatments done (T4.7), which an assistant may record under the name of the dentist if the clinic allows it, and for clinical examinations (T4.6): must the dentist confirm them?** | Lawyer | Phase 4 |
| Q-L8 | Status of the draft law intended to replace Law 2004-63 and any new obligations (breach notification, DPO) | Lawyer | Ongoing |
| Q-L9 | Breach notification obligations and procedure | Lawyer | Phase 9 incident plan |
| Q-L10 | HIV status: may the clinic ask for it and record it, does it need a specific consent, and who in the clinic may read it? **The clinic asked for the question on 2026-12-27 (Q-B14); dentists and assistants read it with the rest of the questionnaire, reception does not.** | Lawyer / Ordre | Go-live |
| Q-L11 | Treatment plans: must a patient accept an estimate in writing, above which amount, and what must the quote (devis) say? **Since 2026-12-30 the dentist records that the patient accepted, with the date and the total (T4.5). The software collects no signature and prints no quote yet.** | Lawyer / Ordre | FR-DOC-2 (Phase 8) |

## Tax and invoicing

| ID | Question | Who | Blocks |
|---|---|---|---|
| Q-T1 | VAT treatment of dental care and prosthetics for this practice (rate or exemption; regime of the dentist) | Accountant | Phase 5 |
| Q-T2 | Mandatory invoice mentions, fiscal stamp (timbre fiscal) amount and applicability to receipts/invoices; rounding rules | Accountant | Phase 5 |
| Q-T3 | Invoice numbering: one continuous sequence per clinic per year is typical; with offline computers this requires either per-device series (e.g. `R-2026-0001`, `D-2026-0001`) or numbering only on one designated computer. Which is acceptable? | Accountant | Phase 5 |
| Q-T4 | Is electronic invoicing (TTN / El Fatoora) applicable to this practice now or soon? | Accountant | Phase 5/8 |
| Q-T5 | Fiscal year and required financial reports/exports for the accountant (format) | Accountant | Phase 8 |

## Business

| ID | Question | Who |
|---|---|---|
| Q-B1 | Patient file number format (keep an existing paper numbering? per-year? prefix?) **Provisional default in the software since 2026-12-23, awaiting the dentist's answer: one letter per computer and a counter (`A-00001`); an existing paper number can be typed instead. A different format would apply to new numbers only.** | Dentist |
| Q-B2 | Product name and branding; clinic logo for documents | Dentist |
| Q-B3 | Number of computers, which one hosts the sync server, and whether a dedicated always-on machine/NAS is possible | Dentist |
| Q-B4 | Existing data to migrate (paper files, Excel, another software)? Format? | Dentist |
| Q-B5 | Procedure catalogue and fee schedule (honoraires); how fees differ for CNAM-conventioned acts. **Since 2026-12-30 the clinic enters its procedures with one usual fee each (T4.2). Still open: is one fee enough, or do CNAM patients have another?** | Dentist |
| Q-B6 | CNAM workflows to support: bulletins de soins, prior agreement (accord préalable) for prosthetics/orthodontics, tiers payant? Any electronic exchange? | Dentist / CNAM |
| Q-B7 | Which documents must be bilingual (FR/AR) and their templates (certificates, prescriptions) | Dentist |
| Q-B8 | Appointment reminders: phone calls only, or SMS via a Tunisian provider (requires legal review, sends phone numbers to a third party). The reminder list (T3.9) covers phone calls and sends nothing | Dentist + lawyer |
| Q-B9 | Shared workstation login policy (each user logs in vs. quick user switch with PIN) — **2026-12-21: each user logs in; PIN quick unlock deferred** | Dentist |
| Q-B10 | Who is allowed to resolve clinical sync conflicts (dentist only?) | Dentist |
| Q-B11 | Backup media and off-site copy policy (encrypted USB disk rotated weekly?) — **2026-12-21: retention 7 daily / 4 weekly / 12 monthly, manual backups any time; media rotation still to decide** | Dentist |
| Q-B12 | Multiple practitioners sharing patients? Separate financial reports per practitioner? **Answered 2026-12-27: the clinic has one dentist, so neither is needed now.** | Dentist |
| Q-B13 | Hardware for X-ray/imaging — is integration needed in version 1? (currently out of scope) | Dentist |
| Q-B14 | Medical questionnaire: are the questions, the pregnancy and smoking answers and the allergy severities right and complete? Should HIV status be asked at all? **Answered 2026-12-27: the list is right, and HIV is added. It has its own question, next to one about hepatitis B or C and other blood-borne infections; the earlier question that mixed them is no longer asked, and answers already given to it stay readable (`apps/desktop/src/shared/medical.ts`). Questions can be added later; existing codes are never reused.** The legal side of recording HIV is Q-L10. | Dentist |
| Q-B16 | Are these document categories right: panoramic, periapical, bitewing and other X-rays, photo, laboratory, colleague's letter, prescription, signed consent, administrative, other? Is 25 MB per file enough? Does the X-ray software export JPEG, PNG or PDF, or only DICOM (not supported)? **Provisional in the software since 2026-12-26 (T3.6).** | Dentist |
| Q-B17 | Do the opening hours change during Ramadan or in summer, and are they known in advance? Who may add closed days: administrators only, as now, or reception too? On which public holidays does the clinic work? **Answered in part 2026-12-27: the hours change for Ramadan and for summer. An administrator enters each period with its dates and hours (T3.18).** Still open: the hours of each period, who adds closed days, and the public holidays worked. | Dentist |
| Q-B15 | How many treatment chairs are there, and are appointments given to a dentist, a chair, or both? Do all dentists who receive appointments have an account? **Answered 2026-12-27: one dentist and one chair. Appointments are given to the dentist, who must have an active account with the dentist role; chairs are not recorded, because the warning before booking over another appointment of the dentist also protects the only chair (T3.13).** Still open: should assistants be able to record arrivals and seat patients? Today they only read the calendar (approved matrix). | Dentist |
| Q-B18 | Waiting list: are two priorities (normal, urgent) enough? When the clinic itself cancels an appointment, should the patient go back on the list automatically? **Provisional in the software since 2026-12-26 (T3.17): two priorities, and reception adds the patient again.** | Dentist |
| Q-B19 | Which appointment types does the clinic use, with which usual durations and colours? A type is seen by reception and assistants next to the patient's name: may it name a treatment ("extraction"), or only general kinds ("care", "check-up")? See also Q-L6. **Answered 2026-12-27: types are entered by hand, so none is supplied; an administrator enters them (T3.13). Reception may see a type that names a treatment.** The legal side stays in Q-L6. | Dentist |
| Q-B20 | Who may merge two files of the same patient: dentists only, or reception too? Merging joins the medical records, which reception does not see. **Provisional in the software since 2026-12-29 (T3.10): dentists only.** | Dentist |
| Q-B21 | Dental chart: is the list of findings right and complete (caries, filling, fissure sealant, fracture, crown, root canal treatment, periapical lesion, mobility of three grades, impacted, retained root, missing, implant, bridge pontic)? **Answered on 2026-12-30: yes.** Still open: are the drawings those the dentist is used to? Should the material of a filling or crown be recorded? | Dentist |
| Q-B22 | Clinical examination: are the sections right (reason for the visit, extraoral examination, mucosa and soft tissues, gums and periodontium, occlusion and jaw joint, conclusion, oral hygiene as good, fair or poor)? Is something recorded at every visit missing, such as pocket depths? **Built with this provisional list on 2026-12-31.** | Dentist |

## Technical risks

| ID | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | Losing the database key (OS profile reset, Windows reinstall) makes the local database unreadable | Data loss on that computer | Encrypted backups with a separate recovery key (Phase 2); re-sync from the clinic server (Phase 6); documented recovery |
| R2 | Sync bugs could corrupt or duplicate clinical/financial data | Severe | Append-only financial model, manual review for clinical conflicts, idempotent event log, property-based and fault-injection tests, staged pilot |
| R3 | Offline invoice numbering may violate gap-free numbering rules | Tax non-compliance | Q-T3 decided before Phase 5; design supports per-device series |
| R4 | Clock changes on workstations | Wrong ordering | Hybrid logical clocks (implemented), server time checks, drift rejection |
| R5 | Native module (encrypted SQLite) unavailable or broken for a future Electron/OS version | Cannot ship | Pinned Electron version, N-API prebuilds verified in CI on Windows/macOS/Linux, upgrade only with full test pass |
| R6 | Unsigned installers trigger Windows SmartScreen / macOS Gatekeeper warnings | Installation friction | Code signing certificates in Phase 9 (cost and owner to decide) |
| R7 | Arabic translations not reviewed by a native Tunisian professional | Poor UX, clinical ambiguity | Native review before release (TASKS T9.8); glossary in INTERNATIONALIZATION.md |
| R8 | Sync server hardware failure | Sync stops (local work continues) | Workstations keep full copies; server restore from backup or rebuild from workstation outboxes |
| R9 | Single developer/AI-driven development without clinical validation | Workflow mismatch | Clinic validation checkpoints at the end of Phases 3, 4, 5 |
| R10 | Build-tool dependency advisories (electron-builder 26's `tar`, `minimatch`, `semver`) | Build-machine risk only | Tracked; not shipped (checked by the CI gate against the lockfile and the declared shipped packages, not npm's development flag); each bound to its dependency path and expiry in `.github/audit-allowlist.json`; update when fixed upstream |
| R11 | Password hashes or other secrets leaving a workstation through synchronisation | Offline cracking of staff passwords | `user_credential` is local-only; the sync contract rejects secret material; account sync only after a reviewed end-to-end encrypted design (T6.12) |
