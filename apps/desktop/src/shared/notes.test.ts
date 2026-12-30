import { describe, expect, it } from 'vitest';
import { AmendmentInputSchema, NOTE_MAX_LENGTH, NoteInputSchema } from './notes';

const parse = (body: unknown) => NoteInputSchema.safeParse({ body, appointmentId: null });

describe('text of a note', () => {
  it('keeps lines and both scripts, without what could disguise it', () => {
    expect(parse('  Ligne 1\nسطر\t2\u202e\u0007 ').data?.body).toBe('Ligne 1\nسطر\t2');
  });

  it.each([
    ['nothing', ''],
    ['only spaces', ' \n '],
    ['only hidden characters', '\u202e'],
    ['too long', 'a'.repeat(NOTE_MAX_LENGTH + 1)],
    ['not a text', 5],
  ])('refuses %s', (_name, body) => {
    expect(parse(body).success).toBe(false);
  });

  it('accepts the longest text', () => {
    expect(parse('a'.repeat(NOTE_MAX_LENGTH)).success).toBe(true);
  });

  it('is required for every amendment, a withdrawal included', () => {
    expect(AmendmentInputSchema.safeParse({ kind: 'withdrawal', body: ' ' }).success).toBe(false);
    expect(AmendmentInputSchema.safeParse({ kind: 'removal', body: 'a' }).success).toBe(false);
    expect(AmendmentInputSchema.safeParse({ kind: 'withdrawal', body: 'a' }).success).toBe(true);
  });
});
