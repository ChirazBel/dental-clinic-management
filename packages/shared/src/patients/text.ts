/**
 * Script-aware text normalisation for patient search and duplicate detection
 * (docs/INTERNATIONALIZATION.md rule 10). Pure functions: the same input gives the same key on
 * every computer, so the search index can be rebuilt anywhere from the patient rows.
 */

const ARABIC_LETTERS: Record<string, string> = {
  ٱ: 'ا',
  ى: 'ي',
  ی: 'ي',
  ې: 'ي',
  ک: 'ك',
  ة: 'ه',
  ۀ: 'ه',
  ہ: 'ه',
  // Letters used in Tunisia for sounds Arabic lacks, often typed with the plain letter.
  ڨ: 'ق',
  گ: 'ق',
  ڤ: 'ف',
  پ: 'ب',
};
const LATIN_LETTERS: Record<string, string> = {
  œ: 'oe',
  æ: 'ae',
  ß: 'ss',
  ø: 'o',
  đ: 'd',
  ł: 'l',
  ı: 'i',
};
const FOLDED = new RegExp(
  `[${Object.keys(ARABIC_LETTERS).join('')}${Object.keys(LATIN_LETTERS).join('')}]`,
  'g',
);

/** Arabic-Indic (٠-٩) and Extended Arabic-Indic (۰-۹) digits to ASCII. */
export function toAsciiDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 0xf));
}

/**
 * Lower case, no accents, no tashkeel, unified alef / ya / ta marbuta, ASCII digits; anything
 * that is not a letter or a digit becomes a single space.
 */
export function normalizeSearchText(text: string): string {
  return (
    toAsciiDigits(text.normalize('NFKD'))
      // Combining marks: Latin accents, tashkeel, and the hamza/madda of أ إ آ ؤ ئ once decomposed.
      .replace(/\p{M}+/gu, '')
      .toLowerCase()
      .replace(/\p{M}+/gu, '')
      .replace(/[\u0640\u0621]/g, '') // tatweel, isolated hamza
      .replace(FOLDED, (c) => ARABIC_LETTERS[c] ?? LATIN_LETTERS[c] ?? c)
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
  );
}

/**
 * Name particles written either apart or attached: Ben Salah / Bensalah, El Gharbi / Elgharbi,
 * عبد الله / عبدالله.
 */
const PARTICLES = new Set([
  ...['ben', 'bin', 'bel', 'bou', 'abou', 'el', 'al', 'abd', 'abdel', 'abdul', 'haj', 'hadj'],
  ...['بن', 'بل', 'بو', 'ابو', 'عبد', 'ال'],
]);

/** The words of a normalised name, with particles attached to the word that follows. */
export function joinParticles(words: readonly string[]): string[] {
  const out: string[] = [];
  let prefix = '';
  for (const word of words) {
    if (PARTICLES.has(word)) {
      prefix += word;
    } else {
      out.push(prefix + word);
      prefix = '';
    }
  }
  if (prefix) out.push(prefix);
  return out;
}

const words = (text: string) => normalizeSearchText(text).split(' ').filter(Boolean);

/** Arabic word without the article: الطرابلسي → طرابلسي. Short words are left alone. */
function withoutArticle(word: string): string {
  return word.length > 4 && word.startsWith('ال') ? word.slice(2) : word;
}

/** Everything a name can be found by: its words, joined particles and words without article. */
export function nameSearchTerms(...names: (string | null | undefined)[]): string {
  const terms = new Set<string>();
  for (const name of names) {
    if (!name) continue;
    const parts = words(name);
    for (const w of [...parts, ...joinParticles(parts)]) {
      terms.add(w);
      terms.add(withoutArticle(w));
    }
  }
  return [...terms].join(' ');
}

/**
 * Comparison key of a full name for duplicate detection: independent of accents, spacing of
 * particles and the order in which first and last name were typed. Null without a name.
 */
export function nameKey(...names: (string | null | undefined)[]): string | null {
  const parts = names.flatMap((n) => (n ? joinParticles(words(n)) : [])).map(withoutArticle);
  return parts.length > 0 ? parts.sort().join(' ') : null;
}

/**
 * Digits identifying a phone number. Tunisian numbers are reduced to their 8 national digits,
 * so `+216 98 123 456`, `00216 98123456` and `98.123.456` are the same number.
 */
export function phoneKey(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = toAsciiDigits(phone).replace(/\D/g, '').replace(/^00/, '');
  if (digits.length === 11 && digits.startsWith('216')) return digits.slice(3);
  return digits || null;
}

/** Letters and digits of an identifier (CIN, passport, file number), lower case. */
export function identifierKey(value: string | null | undefined): string | null {
  if (!value) return null;
  return normalizeSearchText(value).replace(/ /g, '') || null;
}

const term = (word: string) => `"${word}"*`;

/**
 * FTS5 expression for what the user typed; every word must match the beginning of an indexed
 * word. Null when nothing searchable was typed. Words contain only letters and digits, so the
 * expression cannot carry FTS5 operators.
 */
export function patientSearchExpression(text: string): string | null {
  const ascii = toAsciiDigits(text).trim();
  // A phone or ID number typed with separators, or a file number such as A-00012.
  if (/^[+\d][\d\s().+/-]*$/.test(ascii)) {
    // With an international prefix, drop Tunisia's even while the number is still being typed.
    const key = /^(?:\+|00)/.test(ascii)
      ? ascii.replace(/\D/g, '').replace(/^(?:00)?(?:216(?=\d))?/, '')
      : identifierKey(ascii);
    return key ? term(key) : null;
  }
  if (/^[a-z]{1,2}[\s/-]*\d+$/i.test(ascii)) return term(identifierKey(ascii)!);

  const parts = words(ascii);
  const clauses: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const run = [parts[i]!];
    while (PARTICLES.has(run.at(-1)!) && i + 1 < parts.length) run.push(parts[++i]!);
    const separate = run.map((w) => term(withoutArticle(w))).join(' AND ');
    // Ben Salah also finds Bensalah.
    clauses.push(run.length > 1 ? `((${separate}) OR ${term(run.join(''))})` : separate);
  }
  return clauses.length > 0 ? clauses.join(' AND ') : null;
}
