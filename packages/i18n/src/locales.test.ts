import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES, directionOf } from './languages';
import { resources } from './resources';
import { createI18n } from './instance';

type Tree = { [key: string]: string | Tree };

function flatten(tree: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out.set(path, value);
    else for (const [k, v] of flatten(value, path)) out.set(k, v);
  }
  return out;
}

const placeholders = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();

const PLURAL = /_(zero|one|two|few|many|other)$/;

/**
 * Splits plural forms (`age_one`, `age_other`, …) from ordinary keys. A key is a plural only if
 * both its `_one` and `_other` forms exist, so names such as `linux_other` stay ordinary keys.
 */
function splitPlurals(flat: Map<string, string>) {
  const plain: string[] = [];
  const plurals = new Map<string, string[]>();
  for (const key of flat.keys()) {
    const base = key.replace(PLURAL, '');
    if (base !== key && flat.has(`${base}_one`) && flat.has(`${base}_other`)) {
      plurals.set(base, [...(plurals.get(base) ?? []), key.slice(base.length + 1)]);
    } else {
      plain.push(key);
    }
  }
  return { plain: plain.sort(), plurals };
}

describe('translation catalogues', () => {
  const reference = flatten(resources.fr.common as unknown as Tree);
  const referenceKeys = splitPlurals(reference);

  it.each(SUPPORTED_LANGUAGES)('%s has exactly the same keys as French', (lang) => {
    const keys = splitPlurals(flatten(resources[lang].common as unknown as Tree));
    expect(keys.plain).toEqual(referenceKeys.plain);
    expect([...keys.plurals.keys()].sort()).toEqual([...referenceKeys.plurals.keys()].sort());
  });

  it.each(SUPPORTED_LANGUAGES)(
    '%s has every plural form its grammar needs, and no other',
    (lang) => {
      const needed = [...new Intl.PluralRules(lang).resolvedOptions().pluralCategories].sort();
      const { plurals } = splitPlurals(flatten(resources[lang].common as unknown as Tree));
      expect(plurals.size).toBeGreaterThan(0);
      for (const [base, forms] of plurals) expect(forms.sort(), `${lang}:${base}`).toEqual(needed);
    },
  );

  it.each(SUPPORTED_LANGUAGES)('%s has no empty strings and the same placeholders', (lang) => {
    const flat = flatten(resources[lang].common as unknown as Tree);
    for (const [key, value] of flat) {
      expect(value.trim(), `${lang}:${key}`).not.toBe('');
      const base = key.replace(PLURAL, '');
      const plural = referenceKeys.plurals.has(base);
      const expected = placeholders(reference.get(plural ? `${base}_other` : key)!);
      // "One year" and "two years" may be written in words, without the number.
      const inWords = plural && /_(zero|one|two)$/.test(key);
      expect(
        inWords ? [...new Set([...placeholders(value), 'count'])].sort() : placeholders(value),
        `${lang}:${key}`,
      ).toEqual(expected);
    }
  });

  it('Arabic strings are actually Arabic', () => {
    const flat = flatten(resources.ar.common as unknown as Tree);
    for (const [key, value] of flat) {
      expect(/[\u0600-\u06ff]/.test(value), key).toBe(true);
    }
  });

  it('declares Arabic as right-to-left', () => {
    expect(directionOf('ar')).toBe('rtl');
    expect(directionOf('fr')).toBe('ltr');
    expect(directionOf('en')).toBe('ltr');
  });

  it('switches language at runtime and interpolates', async () => {
    const i18n = await createI18n('fr');
    expect(i18n.t('nav.patients')).toBe('Patients');
    await i18n.changeLanguage('ar');
    expect(i18n.t('nav.patients')).toBe('المرضى');
    expect(i18n.t('module.plannedBody', { module: 'X', phase: 3 })).toContain('3');
  });
});
