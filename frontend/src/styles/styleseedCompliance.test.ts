import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const frontendRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

const TARGET_FILES = [
  'src/App.tsx',
  'src/components/layout/Header.tsx',
  'src/components/layout/Sidebar.tsx',
  'src/components/editor/CompareTabs.tsx',
  'src/components/editor/EssayPromptHeader.tsx',
  'src/components/editor/GrammarlyEditor.tsx',
  'src/components/editor/SuggestionCard.tsx',
  'src/components/editor/EssayFeedback.tsx',
  'src/components/anki/BulkGrammarCardsButton.tsx',
];

const HEX_COLOR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b/giu;
const HEX_NON_COLOR_CONTEXT = /(?:\b(?:href|id|for|name|target|form|list|xlink:href|aria-[a-z-]+|data-[a-z-]+)\s*=\s*["'{]?|url\(\s*["']?)$/iu;
const ARBITRARY_PX = /(?:\b(?:p|m|gap|space-[xy]|inset|top|right|bottom|left|w|h|min-w|max-w|min-h|max-h)-[^\s"']*\[[^\]]*px\]|\b(?:padding|margin|gap|width|height)\s*:\s*[^;\n]*\b\d+px)/giu;
const FOCUS_REPLACEMENT = /focus-visible|focus:|:focus\b|\bring-\d|\bring\b|outline-offset/u;
const DECORATIVE_EMOJI = /[\u{270D}\u{1F525}\u{2728}\u{1F4D6}\u{1F4A1}\u{1F389}]/gu;

function findHardcodedHex(content: string): string[] {
  const hits: string[] = [];
  for (const match of content.matchAll(HEX_COLOR)) {
    const idx = match.index ?? 0;
    if (HEX_NON_COLOR_CONTEXT.test(content.slice(Math.max(0, idx - 32), idx))) continue;
    hits.push(match[0]);
  }
  return hits;
}

function findBareOutlineNone(content: string): number[] {
  const lines = content.split('\n');
  const hits: number[] = [];
  for (const [index, text] of lines.entries()) {
    if (!/\b(?:outline-none|outline\s*:\s*none)\b/u.test(text)) continue;
    const window = lines.slice(Math.max(0, index - 2), index + 1).join('\n');
    if (!FOCUS_REPLACEMENT.test(window)) hits.push(index + 1);
  }
  return hits;
}

describe('StyleSeed compliance for shell and editor', () => {
  it('sets data-styleseed-recipe="creative-professional" and removes hardcoded hex colors from body in index.html', () => {
    const html = readFileSync(resolve(frontendRoot, 'index.html'), 'utf8');
    expect(html).toContain('data-styleseed-recipe="creative-professional"');
    const bodyMatch = html.match(/<body[^>]*>/u);
    expect(bodyMatch).not.toBeNull();
    expect(findHardcodedHex(bodyMatch![0])).toEqual([]);
  });

  it('imports .styleseed/palette.css and .styleseed/system.css unlayered before @tailwind base in src/index.css', () => {
    const css = readFileSync(resolve(frontendRoot, 'src/index.css'), 'utf8');
    const paletteImportIdx = css.indexOf('@import "../../.styleseed/palette.css";');
    const systemImportIdx = css.indexOf('@import "../../.styleseed/system.css";');
    const tailwindBaseIdx = css.indexOf('@tailwind base;');

    expect(paletteImportIdx).toBeGreaterThanOrEqual(0);
    expect(systemImportIdx).toBeGreaterThanOrEqual(0);
    expect(tailwindBaseIdx).toBeGreaterThan(paletteImportIdx);
    expect(tailwindBaseIdx).toBeGreaterThan(systemImportIdx);
    expect(css).not.toMatch(/@import\s+[^;]*\.styleseed\/[^;]*layer\(/u);
  });

  it('provides src/styles/theme.css with .dark semantic tokens and prefers-reduced-motion handling', () => {
    const themePath = resolve(frontendRoot, 'src/styles/theme.css');
    expect(existsSync(themePath)).toBe(true);
    const themeCss = readFileSync(themePath, 'utf8');
    const darkBlock = themeCss.match(/\.dark\s*\{[\s\S]*?\}/u)?.[0] ?? '';
    for (const token of ['--ss-background', '--ss-surface', '--ss-foreground', '--ss-primary', '--ss-focus']) {
      expect(darkBlock).toContain(token);
    }
    expect(themeCss).toContain('@media (prefers-reduced-motion: reduce)');
  });

  describe.each(TARGET_FILES)('%s', (relPath) => {
    const content = readFileSync(resolve(frontendRoot, relPath), 'utf8');

    it('has zero hardcoded hex colors (SS001)', () => {
      expect(findHardcodedHex(content)).toEqual([]);
    });

    it('has zero arbitrary px spacing/sizing utilities (SS002)', () => {
      expect(content.match(ARBITRARY_PX) ?? []).toEqual([]);
    });

    it('has zero transition-all utilities (SS003)', () => {
      expect(content.match(/\btransition-all\b/gu) ?? []).toEqual([]);
    });

    it('has zero outline-none without focus replacement (SS005)', () => {
      expect(findBareOutlineNone(content)).toEqual([]);
    });

    it('has zero decorative emojis replacing functional UI symbols', () => {
      expect(content.match(DECORATIVE_EMOJI) ?? []).toEqual([]);
    });
  });

  it('removes the unapproved blue-indigo gradient CTA from GrammarlyEditor.tsx', () => {
    const editor = readFileSync(resolve(frontendRoot, 'src/components/editor/GrammarlyEditor.tsx'), 'utf8');
    expect(editor).not.toContain('from-blue-600 to-indigo-600');
  });
});
