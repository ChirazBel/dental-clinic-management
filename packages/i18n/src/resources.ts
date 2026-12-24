import arCommon from '../locales/ar/common.json';
import enCommon from '../locales/en/common.json';
import frCommon from '../locales/fr/common.json';
import type { Language } from './languages';

export const NAMESPACES = ['common'] as const;
export type Namespace = (typeof NAMESPACES)[number];

/** French is the source language: its file defines the set of keys every language must provide. */
export type CommonResource = WithOptionalMany<typeof frCommon>;

/** The `_many` plural form exists in French and Arabic grammar but not in English. */
type WithOptionalMany<T> = T extends string
  ? T
  : { [K in keyof T as K extends `${string}_many` ? never : K]: WithOptionalMany<T[K]> } & {
      [K in keyof T as K extends `${string}_many` ? K : never]?: T[K];
    };

export const resources: Record<Language, Record<Namespace, CommonResource>> = {
  fr: { common: frCommon },
  ar: { common: arCommon },
  en: { common: enCommon },
};
