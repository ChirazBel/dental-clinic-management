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

describe('translation catalogues', () => {
  const reference = flatten(resources.fr.common as unknown as Tree);

  it.each(SUPPORTED_LANGUAGES)('%s has exactly the same keys as French', (lang) => {
    const keys = [...flatten(resources[lang].common as unknown as Tree).keys()].sort();
    expect(keys).toEqual([...reference.keys()].sort());
  });

  it.each(SUPPORTED_LANGUAGES)('%s has no empty strings and the same placeholders', (lang) => {
    const flat = flatten(resources[lang].common as unknown as Tree);
    for (const [key, value] of flat) {
      expect(value.trim(), `${lang}:${key}`).not.toBe('');
      expect(placeholders(value), `${lang}:${key}`).toEqual(placeholders(reference.get(key)!));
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
