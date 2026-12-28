import { describe, expect, it } from 'vitest';
import { trimWord } from './words';

describe('trimWord', () => {
  it.each([
    ['well-known,', 'well-known'],
    ["don't", "don't"],
    ['don’t.', 'don’t'],
    ['"(word)!"', 'word'],
    ["students'", 'students'],
    ['café;', 'café'],
    ['--', ''],
  ])('%s -> %s', (token, word) => {
    expect(trimWord(token)).toBe(word);
  });
});
