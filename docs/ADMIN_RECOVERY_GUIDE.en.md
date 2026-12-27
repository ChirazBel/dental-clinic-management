# Administrator recovery guide

> Version 0.3 — phase 2. Translation of [`ADMIN_RECOVERY_GUIDE.fr.md`](ADMIN_RECOVERY_GUIDE.fr.md), which prevails in case of difference. Also available in [Arabic](ADMIN_RECOVERY_GUIDE.ar.md).
>
> This guide describes technical procedures. **It is not legal advice**: the clinic's legal obligations (record retention, incident notification, personal data protection in Tunisia) are for legal counsel and are tracked in `docs/OPEN_QUESTIONS.md`.
>
> **Warning:** this version must not be used with real patient data until the legal and security reviews are complete.

## 1. The clinic's two keys

The clinic's data is protected in two ways:

1. **On this computer**, the database is encrypted with a key that the operating system protects (Windows: your user account; macOS: the Keychain). Copied elsewhere, the database cannot be read.
2. **The recovery code** (five groups of six characters, for example `XXXXXX-XXXXXX-XXXXXX-XXXXXX-XXXXXX`) is the only key that can:
   - **restore a backup on another computer** (new computer, reinstallation, moving from Windows to macOS);
   - **reset an administrator's password** when no administrator can log in any more.

**There is no other key, not even with the software developer.** Nobody can "unlock" the data for you.

## 2. Keeping the recovery code

The code is shown **only once**, when the clinic is set up or when the code is replaced. The application checks your copy by asking for two groups.

Do:
- Copy it **by hand, on paper**, legibly (dashes and upper/lower case do not matter when typing it).
- Keep it **away from the computer and out of sight**: a safe, a locked drawer, a sealed envelope. The clinic owner decides who keeps it; a second copy in another safe place (for example the owner's home) protects against a fire or theft at the clinic.
- Write the code's **date** on the envelope (never the code itself on the outside).
- **Also keep old codes** as long as backups made with them exist (see §3).

Never:
- photograph the code, or store it on the computer, a phone, in an e-mail, a messaging app or an online service;
- keep it with the backup disk (a thief would then have both);
- give it by phone or message to someone who says they are "support".

## 3. Replacing the code (rotation)

Replace the code if another person may have seen it, if someone who knew it leaves the clinic, or if it is lost **while an administrator can still log in**.

1. **Administration → Recovery code → Generate a new recovery code** (confirm your password).
2. Copy the new code, tick both confirmations, type the requested groups, then **Check and finish**. Until then, the old code remains valid.
3. **Immediately: Backups → Back up now.** Existing backups remain protected by the **old** code; only a new backup is protected by the new one. The dashboard shows orange ("The recovery code changed: make a backup with the new code.") until that backup.
4. Keep the old code, marked "old, valid for backups up to DD/MM/YYYY", for as long as those backups are kept.

The operation is recorded in the audit log (without the code).

## 4. Situations and procedures

| Situation | What to do |
|---|---|
| A user forgot their password | An administrator: **Administration → Users → Reset password**. The user chooses a new password at their next login. |
| An account is locked after failed attempts | Wait for the lock to end (30 minutes at most) or **Unlock** it in Administration. |
| An administrator forgot their password, another administrator can log in | The other administrator resets the password. |
| **No administrator** can log in | §5: recovery code on the login screen. |
| Code lost, an administrator can log in | Replace the code (§3) **then back up immediately**. |
| Code lost **and** no administrator can log in | **Unrecoverable** (§7). |
| Computer stolen or lost | The database cannot be read without the computer's Windows/macOS account. Restore the latest backup on another computer (§6), then **change every password** and **replace the recovery code** (§3) if it was kept with the computer. Verify the audit log (§8). |
| Disk failure, new computer, Windows reinstalled, user account changed | Install the application → at first launch **Restore a backup** → recovery code (§6). |
| Moving from Windows to macOS (or back) | As above: backups are compatible. |
| The **Data recovery** screen appears at startup | Current data is not deleted. Restore the latest backup from that screen with the code. Do not reinstall the application first. |
| Power cut during a backup | Nothing to do: the unfinished file is ignored and deleted, and the next backup runs normally. |
| Power cut during a restore | Start the application again: it completes the restore or puts the previous data back. |
| Damaged backup disk | Verification reports it. Use an older backup or another backup folder. |
| Malware (ransomware) on the computer | Disconnect the computer from the network, do not plug the backup disk into it, contact support. Hence the rule: **keep one backup disk unplugged, away from the clinic, and rotate it** with another one. |
| "Cannot start" or "Launch refused" | The application creates and reads no data in that case. Start it from the Start menu / Applications folder; if the message persists, contact support. |

## 5. Resetting administrator access with the code

Use only if **no** administrator can log in.

1. On the login screen: **No administrator can log in? Use the recovery code**.
2. Enter the recovery code, the **username** of an administrator account and a new password, then **Set the new password**.
3. Log in with that account. As for logins, after 5 wrong codes entry is blocked, from 1 minute up to 30 minutes.
4. Then: verify the audit log (§8) and replace the code (§3) if someone else may have seen it during the operation.

The reset, successful or not, is recorded in the audit log (without the code or the password).

## 6. Restoring on a new computer

1. Plug in the backup disk and install the application.
2. At first launch: **Restore a backup** instead of setting up a new clinic.
3. Choose the most recent `.dcmbackup` file, check the date shown, enter the recovery code **valid for that backup** (§3), confirm, then **Restart now**. If you copy an **automatic** backup to another disk, also copy the `dcm-documents` folder next to it: it holds the patients' X-rays, photos and PDFs. A **manual** backup holds everything in one file.
4. Log in with an account from the backup. The computer receives a new identifier.
5. **Backups**: check the backup folder, then **Back up now**.

Changes made after the restored backup are lost: hence the importance of the daily backup.

## 7. The unrecoverable case

If the recovery code is lost **and** no administrator can log in, or if the computer is lost **and** the code is lost, **the data cannot be recovered**, neither by the clinic nor by the developer. This is intentional: without this rule, a thief could recover the data too.

To make sure it never happens:
- at least **two administrator accounts** for different trusted people, if the clinic's organisation allows it;
- the code kept in a safe place (§2), checked from time to time (is the envelope still there?);
- a daily backup, and one disk kept away from the clinic.

## 8. After an incident: verify the audit log

**Audit log → Verify now**, with the backup disk plugged in:
- "No alteration found: the log matches the backups that were read": the log, the backup records and the backup files that were read agree. This is not an absolute guarantee: someone who controls the computer and also erases the recent backups and their traces would leave nothing that disagrees. Only a disk kept unplugged during the incident can reveal it: plug it in and verify again;
- "Needs attention: recent backups are damaged or missing": treat it as a possible incident, since a damaged or deleted backup can hide deleted entries. Keep the files concerned, check them under **Backups**, inform the clinic owner;
- "No internal inconsistency found, but the log could not be compared with any backup": plug in the backup disk or make a backup, then verify again;
- "Tampering with the log detected": change nothing, keep every backup and the computer as they are, inform the clinic owner and support. Any notification obligations are a question for legal counsel.

The **Security** page also shows the recorded result of the latest verification and its date: a past result, not a current state.
