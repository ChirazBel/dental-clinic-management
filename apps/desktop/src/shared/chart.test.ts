import { fdi } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import {
  excludeEachOther,
  FindingInputSchema,
  findingsOn,
  surfacesOf,
  TOOTH_CONDITIONS,
  type Finding,
  type FindingView,
  type Surface,
  type ToothCondition,
} from './chart';

const finding = (condition: ToothCondition, surfaces = ''): Finding => ({
  condition,
  surfaces: [...surfaces] as Surface[],
});

describe('faces of a tooth', () => {
  it('has an incisal edge in front and an occlusal face behind, primary teeth too', () => {
    for (const tooth of [11, 23, 53, 81]) expect(surfacesOf(fdi(tooth)).join('')).toBe('MIDBL');
    for (const tooth of [14, 48, 54, 85]) expect(surfacesOf(fdi(tooth)).join('')).toBe('MODBL');
  });
});

describe('findings that exclude each other', () => {
  it.each([
    [finding('caries', 'MO'), finding('caries', 'O'), true],
    [finding('caries', 'M'), finding('caries', 'D'), false],
    [finding('caries', 'O'), finding('restoration', 'O'), false],
    [finding('fracture'), finding('fracture', 'M'), true],
    [finding('crown'), finding('crown'), true],
    [finding('crown'), finding('root_canal'), false],
    [finding('mobility_1'), finding('mobility_3'), true],
    [finding('missing'), finding('caries', 'O'), true],
    [finding('missing'), finding('implant'), true],
    [finding('missing'), finding('bridge_pontic'), true],
    [finding('implant'), finding('root_canal'), true],
    [finding('implant'), finding('crown'), false],
    [finding('implant'), finding('mobility_2'), false],
    [finding('bridge_pontic'), finding('crown'), true],
  ])('%j and %j: %s', (a, b, expected) => {
    expect(excludeEachOther(a, b)).toBe(expected);
    expect(excludeEachOther(b, a)).toBe(expected);
  });

  it('never lets the same finding stand twice', () => {
    for (const condition of TOOTH_CONDITIONS) {
      expect(excludeEachOther(finding(condition), finding(condition))).toBe(true);
    }
  });
});

describe('input', () => {
  const valid = { tooth: 16, condition: 'caries', surfaces: ['O'], replaces: [] };
  const id = '01900000-0000-7000-8000-0000000000c1';
  it.each([
    ['a valid finding', {}, true],
    ['no such tooth', { tooth: 19 }, false],
    ['no such primary tooth', { tooth: 56 }, false],
    ['a tooth that is not a number', { tooth: '16' }, false],
    ['an unknown condition', { condition: 'other' }, false],
    ['caries without a face', { surfaces: [] }, false],
    ['a crown on one face', { condition: 'crown' }, false],
    ['a face twice', { surfaces: ['O', 'O'] }, false],
    ['an incisal edge on a molar', { surfaces: ['I'] }, false],
    ['an occlusal face on an incisor', { tooth: 11 }, false],
    ['a fracture without a face', { condition: 'fracture', surfaces: [] }, true],
    [
      'the same finding replaced twice',
      { replaces: [1, 2].map((version) => ({ id, version })) },
      false,
    ],
    ['an unknown field', { patientId: id }, false],
  ])('%s', (_name, change, accepted) => {
    expect(FindingInputSchema.safeParse({ ...valid, ...change }).success).toBe(accepted);
  });
});

describe('chart of a day', () => {
  const view = (id: string, recordedAt: string, endedAt: string | null): FindingView => ({
    ...finding('crown'),
    id,
    tooth: fdi(16),
    recordedAt,
    recordedBy: null,
    ended: endedAt ? { at: endedAt, by: null, reason: 'replaced' } : null,
    version: 1,
  });
  const ids = (list: FindingView[]) => list.map((f) => f.id).join('');

  it('goes by the days of the clinic, up to the end of the day', () => {
    // 23:30 UTC is already the next day in Tunis.
    const all = [
      view('a', '2026-12-01T09:00:00Z', '2026-12-10T23:30:00Z'),
      view('b', '2026-12-10T23:30:00Z', null),
    ];
    expect(ids(findingsOn(all, '2026-11-30'))).toBe('');
    expect(ids(findingsOn(all, '2026-12-01'))).toBe('a');
    expect(ids(findingsOn(all, '2026-12-10'))).toBe('a');
    expect(ids(findingsOn(all, '2026-12-11'))).toBe('b');
    expect(ids(findingsOn(all, null))).toBe('b');
  });
});
