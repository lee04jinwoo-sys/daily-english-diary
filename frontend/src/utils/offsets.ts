import { SuggestionItem } from '../types/essay';

/**
 * The server counts positions in characters (code points); JavaScript strings count an emoji as two. Corrections
 * after an emoji would point at the wrong place, so their positions are converted once, when they arrive.
 */
export function withStringOffsets(text: string, suggestions: SuggestionItem[]): SuggestionItem[] {
  if (!/[\u{10000}-\u{10FFFF}]/u.test(text)) return suggestions;
  const at: number[] = []; // at[n] = string index of the n-th character
  let index = 0;
  for (const char of text) {
    at.push(index);
    index += char.length;
  }
  at.push(index);
  return suggestions.map((s) => ({
    ...s,
    start_idx: at[s.start_idx] ?? s.start_idx,
    end_idx: at[s.end_idx] ?? s.end_idx,
  }));
}
