/** A clicked word without the punctuation around it. Inside, hyphens and apostrophes are part of the word (well-known, don't). */
export function trimWord(token: string): string {
  return token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}
