import { describe, expect, it } from 'vitest';
import { ageInYears } from './age';
import {
  identifierKey,
  nameKey,
  nameSearchTerms,
  normalizeSearchText,
  patientSearchExpression,
  phoneKey,
} from './text';

describe('normalizeSearchText', () => {
  it.each([
    ['Éléonore  LEFÈVRE', 'eleonore lefevre'],
    ["D'Œuvre-Maçon", 'd oeuvre macon'],
    ['مُحَمَّد', 'محمد'],
    ['أحمد إبراهيم آمنة', 'احمد ابراهيم امنه'],
    ['فاطمة ليلى', 'فاطمه ليلي'],
    ['محـــمد', 'محمد'],
    ['ڨفصة', 'قفصه'],
    ['ﻻ', 'لا'],
    ['٠١٢ ۳۴', '012 34'],
    ['İnci', 'inci'],
    [' -- ', ''],
  ])('%s → %s', (input, expected) => {
    expect(normalizeSearchText(input)).toBe(expected);
  });

  it('is idempotent', () => {
    for (const s of ['Éléonore', 'أحمد', 'الطرابلسي', 'İnci ß']) {
      const once = normalizeSearchText(s);
      expect(normalizeSearchText(once)).toBe(once);
    }
  });
});

describe('names', () => {
  it('indexes particles joined and Arabic words without the article', () => {
    expect(nameSearchTerms('Ben Salah').split(' ')).toEqual(['ben', 'salah', 'bensalah']);
    expect(nameSearchTerms('الطرابلسي', null).split(' ')).toEqual(['الطرابلسي', 'طرابلسي']);
  });

  it('gives one key whatever the accents, particle spacing and name order', () => {
    expect(nameKey('Ben Salah', 'Zoé')).toBe(nameKey('ZOE', 'Bensalah'));
    expect(nameKey('عبد الله', 'أحمد')).toBe(nameKey('عبدالله', 'احمد'));
    expect(nameKey('Trabelsi', 'Amine')).not.toBe(nameKey('Trabelsi', 'Amina'));
    expect(nameKey(null, '  ')).toBeNull();
  });
});

describe('identifiers', () => {
  it('reduces Tunisian phone numbers to their national digits', () => {
    for (const p of ['+216 98 123 456', '0021698123456', '98.123.456', '٩٨ ١٢٣ ٤٥٦']) {
      expect(phoneKey(p)).toBe('98123456');
    }
    expect(phoneKey('+33 6 12 34 56 78')).toBe('33612345678');
    expect(phoneKey('')).toBeNull();
  });

  it('ignores case and separators in identifiers', () => {
    expect(identifierKey('A-00012')).toBe('a00012');
    expect(identifierKey('--')).toBeNull();
  });
});

describe('patientSearchExpression', () => {
  it.each([
    ['trab ami', '"trab"* AND "ami"*'],
    ['98 123', '"98123"*'],
    ['+216 98 123', '"98123"*'],
    ['0021698', '"98"*'],
    ['+33 6 12', '"33612"*'],
    ['+216 98 123 456', '"98123456"*'],
    ['a-00012', '"a00012"*'],
    ['Ben Salah', '(("ben"* AND "salah"*) OR "bensalah"*)'],
    ['الطرابلسي', '"طرابلسي"*'],
  ])('%s → %s', (input, expected) => {
    expect(patientSearchExpression(input)).toBe(expected);
  });

  it('has nothing to search for in blanks and punctuation', () => {
    for (const s of ['', '  ', '"*()', '+', "'"]) expect(patientSearchExpression(s)).toBeNull();
  });

  it('neutralises FTS5 syntax', () => {
    expect(patientSearchExpression('a" OR names:b* NEAR(c)')).toBe(
      '"a"* AND "or"* AND "names"* AND "b"* AND "near"* AND "c"*',
    );
  });
});

describe('ageInYears', () => {
  it.each([
    ['2008-12-23', '2026-12-23', 18],
    ['2008-12-24', '2026-12-23', 17],
    ['2008-02-29', '2026-02-28', 17],
    ['2008-02-29', '2026-03-01', 18],
    ['2026-12-23', '2026-12-23', 0],
    ['2027-01-01', '2026-12-23', null],
    ['not a date', '2026-12-23', null],
  ])('%s on %s is %s', (birth, on, expected) => {
    expect(ageInYears(birth, on)).toBe(expected);
  });
});
