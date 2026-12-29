# Internationalisation

## Languages

| Code | Language | Direction | Intl locale | Notes |
|---|---|---|---|---|
| `fr` | Français | LTR | `fr-TN` | **Default** and source language: its catalogue defines the key set |
| `ar` | العربية | RTL | `ar-TN` | Latin digits (CLDR default for Tunisia), Tunisian month names from CLDR |
| `en` | English | LTR | `en-GB` | Day/month/year and 24-hour clock, as used in Tunisia |

## Architecture

- Catalogues: `packages/i18n/locales/<lang>/<namespace>.json`. Only data, no logic. Phase 1 has one namespace (`common`); namespaces are added per module (`patients`, `appointments`, `clinical`, `finance`, `documents`, `validation`).
- `createI18n(lang)` (in `@dcm/i18n`) creates an isolated i18next instance; the renderer wraps it with `react-i18next`, the main process will use its own instance for native dialogs and generated documents.
- Language switch: `i18n.changeLanguage()` + `<html lang dir>` update — immediate, no reload (tested in jsdom and in the real Electron app).
- Preference storage: workstation-level today (`app_setting.ui.preferences`); per-user from Phase 2 (`user_account.preferred_language`), with the workstation value used on the login screen.
- Clinical identifiers are never translated text: teeth are FDI integers, procedures/conditions/statuses are stable codes; labels are looked up from catalogues at display time. Patient-facing documents choose their language independently of the UI language.

## Rules for developers

1. No user-visible string in code: always `t('namespace.key')`.
2. Add every new key to **all three** catalogues in the same commit. `npm run i18n:check` (also part of `npm test`) fails on missing/extra keys, empty strings, mismatched `{{placeholders}}`, or Arabic strings without Arabic script.
3. Use logical CSS (Tailwind): `ms-/me-/ps-/pe-/start-/end-/border-s/border-e/text-start` — never `left/right`, `ml/mr`, `pl/pr`, `text-left`.
4. Directional icons (arrows, chevrons, "back") must flip in RTL: `rtl:-scale-x-100`. Icons without direction (calendar, user) never flip.
5. Wrap identifiers, codes, phone numbers, amounts and Latin-script fragments inside Arabic text with `.ltr-isolate` (`unicode-bidi: isolate; direction: ltr`) or `<bdi>` so bidi reordering cannot scramble them.
6. Format numbers, money and dates only through `@dcm/i18n` / `@dcm/shared` helpers (`formatDate`, `formatTime`, `formatMoney`, …). All dates are rendered in **Africa/Tunis**, whatever the OS timezone.
7. Inputs accept Arabic-Indic digits (`٠-٩`, `۰-۹`) and the Arabic decimal separator `٫` and normalise them (`parseAmount` does this for money).
8. Plurals use i18next plural suffixes (`_zero`, `_one`, `_two`, `_few`, `_many`, `_other` — Arabic needs all six). `locales.test.ts` fails when a language lacks a form it needs.
9. Text fields that may contain Arabic or French (names, notes) use `dir="auto"`.
10. Search must be script-aware: normalise Arabic (remove tashkeel, unify alef forms `أإآ→ا`, `ى→ي`, `ة→ه`) and Latin (remove accents, lower-case) for matching. Implemented in `packages/shared/src/patients/text.ts`; use it for every search on names.

## Typography

- Latin: Inter Variable. Arabic: IBM Plex Sans Arabic (400/500/600), selected first when `lang="ar"`, line height 1.7. Fonts are bundled (no CDN) for offline use.
- Avoid letter-spacing on Arabic text (breaks joining); avoid all-caps transforms in shared styles.

## Testing

- Catalogue parity and placeholder tests (`packages/i18n/src/locales.test.ts`).
- Formatting tests in Africa/Tunis (`format.test.ts`), including late-evening UTC instants that fall on the next day in Tunis.
- Component tests switch fr → ar → en and assert `dir`, `lang` and translated headings.
- E2E test switches to Arabic in the real app, checks that the sidebar is on the right, restarts the app and checks persistence. Screenshots of each language are CI artifacts.
- Before release: review of all Arabic strings by a native Tunisian speaker familiar with dental terminology (TASKS T9.8).

## Glossary (starting point, to be validated)

| Code | Français | العربية | English |
|---|---|---|---|
| patient | Patient | المريض | Patient |
| appointment | Rendez-vous | موعد | Appointment |
| odontogram | Schéma dentaire | مخطط الأسنان | Odontogram |
| treatment_plan | Plan de traitement | خطة العلاج | Treatment plan |
| invoice | Facture | فاتورة | Invoice |
| receipt | Reçu | وصل | Receipt |
| payment | Paiement / Règlement | دفع / خلاص | Payment |
| credit_note | Avoir | فاتورة تعديلية (إشعار دائن) | Credit note |
| allergy | Allergie | حساسية | Allergy |
| caries | Carie | تسوس | Caries |
| crown | Couronne | تاج | Crown |
| root_canal | Traitement canalaire | علاج العصب | Root canal treatment |
| finding | Constat | ملاحظة | Finding |
| filling | Obturation | حشوة | Filling |
| surface | Face | سطح | Surface |
| extraction | Extraction | قلع | Extraction |
| scaling | Détartrage | إزالة الجير | Scaling |
