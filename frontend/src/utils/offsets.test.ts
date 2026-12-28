import { describe, expect, it } from 'vitest';
import { SuggestionItem } from '../types/essay';
import { withStringOffsets } from './offsets';

const at = (start_idx: number, end_idx: number) => ({ start_idx, end_idx }) as SuggestionItem;

describe('withStringOffsets', () => {
  it('finds the same characters after an emoji', () => {
    const text = 'Hi 😀. I has a dog 🐕.';
    const chars = [...text];
    const start = chars.join('').split('has')[0].length - 1; // one emoji before it: one character less than the string index
    const [has, end, lost] = withStringOffsets(text, [at(start, start + 3), at(chars.length - 2, chars.length), at(-1, -1)]);
    expect(text.slice(has.start_idx, has.end_idx)).toBe('has');
    expect(text.slice(end.start_idx, end.end_idx)).toBe('🐕.');
    expect([lost.start_idx, lost.end_idx]).toEqual([-1, -1]);
  });

  it('leaves text without such characters alone', () => {
    const items = [at(3, 5)];
    expect(withStringOffsets('한글 text’s', items)).toBe(items);
  });
});
