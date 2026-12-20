import arCommon from '../locales/ar/common.json';
import enCommon from '../locales/en/common.json';
import frCommon from '../locales/fr/common.json';
import type { Language } from './languages';

export const NAMESPACES = ['common'] as const;
export type Namespace = (typeof NAMESPACES)[number];

/** French is the source language: its file defines the set of keys every language must provide. */
export type CommonResource = typeof frCommon;

export const resources: Record<Language, Record<Namespace, CommonResource>> = {
  fr: { common: frCommon },
  ar: { common: arCommon },
  en: { common: enCommon },
};
