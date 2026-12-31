/** Treatment plans (T4.5). Synthetic data only. */
import { millimes } from '@dcm/shared';
import { describe, expect, it } from 'vitest';
import {
  byPhase,
  canBeAccepted,
  estimate,
  MAX_ITEMS,
  nextStatuses,
  PLAN_STATUSES,
  PlanInputSchema,
  PlanItemInputSchema,
} from './plans';

const ID = '01900000-0000-7000-8000-0000000000a1';
const ITEM = { id: null, procedureId: ID, phase: 1, tooth: 16, surfaces: ['O'], feeMillimes: 1 };
const accepts = (over: object) => PlanItemInputSchema.safeParse({ ...ITEM, ...over }).success;
const fee = (amount: number | null) => ({
  feeMillimes: amount === null ? null : millimes(amount),
});

describe('an item of a plan', () => {
  it('may be about a tooth, and about faces that this tooth has', () => {
    expect(accepts({})).toBe(true);
    expect(accepts({ tooth: null, surfaces: [] })).toBe(true);
    expect(accepts({ tooth: 85, surfaces: ['O', 'M'] })).toBe(true);
    for (const over of [
      { tooth: null },
      { tooth: 19 },
      { tooth: 11 },
      { surfaces: ['O', 'O'] },
      { surfaces: ['X'] },
    ]) {
      expect(accepts(over), JSON.stringify(over)).toBe(false);
    }
  });

  it('has a phase from 1 to 9, and a fee in whole millimes or none', () => {
    for (const over of [{ phase: 9 }, { feeMillimes: null }, { feeMillimes: 0 }]) {
      expect(accepts(over), JSON.stringify(over)).toBe(true);
    }
    for (const over of [
      { phase: 0 },
      { phase: 10 },
      { phase: 1.5 },
      { feeMillimes: -1 },
      { feeMillimes: 0.5 },
      { feeMillimes: 100_000_001 },
      { extra: 1 },
    ]) {
      expect(accepts(over), JSON.stringify(over)).toBe(false);
    }
  });
});

describe('a plan', () => {
  it('needs a title, and each item once at most', () => {
    const accepted = (over: object) =>
      PlanInputSchema.safeParse({ title: ' Plan ', items: [], ...over });
    expect(accepted({}).data).toEqual({ title: 'Plan', items: [] });
    expect(accepted({ title: '  ' }).error?.issues[0]).toMatchObject({ path: ['title'] });
    expect(accepted({ title: 'x'.repeat(101) }).success).toBe(false);
    expect(accepted({ items: [ITEM, ITEM] }).success).toBe(true);
    const saved = { ...ITEM, id: ID };
    expect(accepted({ items: [saved, saved] }).success).toBe(false);
    expect(accepted({ items: Array(MAX_ITEMS + 1).fill(ITEM) }).success).toBe(false);
  });

  it('is estimated without floats, and says what is not decided', () => {
    expect(estimate([fee(62_500), fee(100), fee(0)])).toEqual({ total: 62_600, undecided: 0 });
    expect(estimate([fee(62_500), fee(null)])).toEqual({ total: 62_500, undecided: 1 });
    expect(canBeAccepted([])).toBe(false);
    expect(canBeAccepted([fee(1), fee(null)])).toBe(false);
    expect(canBeAccepted([fee(0)])).toBe(true);
  });

  it('is shown by phase, whatever the order it was written in', () => {
    const items = [
      { phase: 3, n: 1 },
      { phase: 1, n: 2 },
      { phase: 3, n: 3 },
    ];
    expect(byPhase(items).map((p) => [p.phase, p.items.map((i) => i.n)])).toEqual([
      [1, [2]],
      [3, [1, 3]],
    ]);
  });

  it('never goes back to a draft once it was accepted', () => {
    const after = new Set(nextStatuses('accepted'));
    for (const status of after) nextStatuses(status).forEach((next) => after.add(next));
    expect(after).toEqual(new Set(['accepted', 'completed', 'stopped']));
    for (const status of PLAN_STATUSES) expect(nextStatuses(status)).not.toContain(status);
  });
});
