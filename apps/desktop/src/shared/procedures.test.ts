/** Procedures of the clinic (T4.2). Synthetic data only. */
import { describe, expect, it } from 'vitest';
import { MAX_FEE, procedureName, ProcedureInputSchema } from './procedures';

const parse = (over: object) =>
  ProcedureInputSchema.safeParse({
    nameFr: 'Acte inventé',
    category: 'other',
    feeMillimes: 62_500,
    ...over,
  });

describe('a procedure', () => {
  it('needs a name in French or in Arabic, a category and nothing else', () => {
    expect(parse({}).data).toEqual({
      nameFr: 'Acte inventé',
      nameAr: null,
      nameEn: null,
      category: 'other',
      code: null,
      feeMillimes: 62_500,
      cnamCode: null,
    });
    expect(parse({ nameFr: '', nameAr: 'عمل تجريبي' }).success).toBe(true);
    expect(parse({ nameFr: ' ', nameEn: 'Only English' }).error?.issues[0]).toMatchObject({
      message: 'procedure_name_required',
      path: ['nameFr'],
    });
  });

  it('has a fee in whole millimes, or none', () => {
    for (const feeMillimes of [null, 0, 1, MAX_FEE]) {
      expect(parse({ feeMillimes }).data?.feeMillimes).toBe(feeMillimes);
    }
    for (const feeMillimes of [-1, 0.5, 62.5, MAX_FEE + 1, NaN, Infinity, '60', undefined]) {
      expect(parse({ feeMillimes }).success, String(feeMillimes)).toBe(false);
    }
  });

  it('refuses unknown fields and categories, and long or disguised text', () => {
    for (const bad of [
      { category: 'autre' },
      { nameFr: 'x'.repeat(121) },
      { code: 'x'.repeat(21) },
      { cnamCode: 'x'.repeat(21) },
      { id: 'x' },
    ]) {
      expect(parse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(parse({ nameFr: ' Acte\u202e  \n inventé ' }).data?.nameFr).toBe('Acte inventé');
  });

  it('is named in the language of the interface, or else in the one the clinic gave', () => {
    const names = { nameFr: 'Acte', nameAr: null, nameEn: 'Procedure' };
    expect(procedureName(names, 'en')).toBe('Procedure');
    expect(procedureName(names, 'ar')).toBe('Acte');
    expect(procedureName({ nameFr: null, nameAr: 'عمل', nameEn: null }, 'fr')).toBe('عمل');
  });
});
