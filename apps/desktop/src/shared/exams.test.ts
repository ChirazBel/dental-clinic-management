/** Clinical examinations (T4.6). Synthetic data only. */
import { describe, expect, it } from 'vitest';
import { EXAM_TEXT_MAX_LENGTH, ExamInputSchema } from './exams';

const parse = (over: object) =>
  ExamInputSchema.safeParse({
    complaint: 'Douleur inventée',
    extraoral: '',
    softTissues: '  ',
    periodontal: null,
    occlusion: '',
    conclusion: '',
    hygiene: '',
    examinedOn: '2026-01-10',
    examinedBy: '01900000-0000-7000-8000-0000000000a1',
    ...over,
  });

describe('an examination', () => {
  it('keeps the lines of its texts, and nothing for an empty section', () => {
    expect(parse({ complaint: ' Ligne 1\nLigne 2\u202e ' }).data).toMatchObject({
      complaint: 'Ligne 1\nLigne 2',
      extraoral: null,
      softTissues: null,
      periodontal: null,
      hygiene: null,
    });
  });

  it('says at least one thing', () => {
    expect(parse({ complaint: ' ' }).error?.issues[0]).toMatchObject({ message: 'exam_empty' });
    expect(parse({ complaint: '', hygiene: 'good' }).success).toBe(true);
  });

  it('refuses long texts, unknown answers, days to come and unknown fields', () => {
    expect(parse({ conclusion: 'x'.repeat(EXAM_TEXT_MAX_LENGTH) }).success).toBe(true);
    for (const over of [
      { conclusion: 'x'.repeat(EXAM_TEXT_MAX_LENGTH + 1) },
      { hygiene: 'excellent' },
      { examinedOn: '2999-01-01' },
      { examinedBy: '' },
      { extra: 1 },
    ]) {
      expect(parse(over).success, JSON.stringify(over).slice(0, 40)).toBe(false);
    }
  });
});
