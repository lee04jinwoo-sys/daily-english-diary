// @vitest-environment jsdom
import { fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('canvas-confetti', () => ({ default: () => {} }));

import { makeEssay, makeReview, makeSuggestion } from './test/fakeServer';
import { button, click, edit, editor, openApp, pass, pick, screenText, setupApp, type } from './test/app';
import { ReviewResponse } from './types/essay';

const ctx = setupApp();
const TEXT = 'I has a dog. He like cats.';
const HAS = makeSuggestion(TEXT, 'has', 'have');
const LIKE = makeSuggestion(TEXT, 'like', 'likes');
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const expression = (e: string) => ({ expression: e, meaning: '뜻', pos: 'v', synonyms: '', example: '', explanation: '' });

function reviewed(id: string, text = TEXT, suggestions = [HAS, LIKE], over: Partial<ReviewResponse> = {}) {
  const e = makeEssay(id, text, { is_reviewed: true, review: makeReview(id, text, suggestions, over) });
  ctx.server.add(e);
  return e;
}
const bodies = (path: string) => ctx.server.requests.filter((r) => r.path === path).map((r) => r.body);
const cardFields = () => [...document.querySelectorAll('form textarea')].map((t) => (t as HTMLTextAreaElement).value);
const submit = () => fireEvent.submit(document.querySelector('form')!);
/** Answers requests to one path by hand, in any order. */
function manual(path: string) {
  const waiting: { body: any; answer: (body: unknown, status?: number) => void }[] = [];
  ctx.server.routes.push((_, p, body) => (p === path
    ? new Promise<Response>((resolve) => { waiting.push({ body, answer: (b, status) => resolve(json(b, status)) }); })
    : undefined));
  return waiting;
}

describe('corrections and highlights', () => {
  it('are found after an emoji, on opening and when a review ends', async () => {
    const text = 'Hi 😀! I has a dog.';
    const start = [...text].join('').indexOf('has') - 1; // the server counts the emoji as one character
    const s = makeSuggestion(text, 'has', 'have', { start_idx: start, end_idx: start + 3 });
    reviewed('A', text, [s]);
    ctx.server.add(makeEssay('B', text));
    await openApp();
    expect(document.querySelector('.highlight-accuracy')!.textContent).toBe('has');
    pick('Prompt B');
    await pass(50);
    click('AI 첨삭 받기');
    await pass(50);
    ctx.server.sendPart('corrections', { suggestions: [s] });
    await pass(50);
    expect(document.querySelector('.highlight-accuracy')!.textContent).toBe('has');
    ctx.server.finishReview(makeReview('B', text, [s]));
    await pass(50);
    expect(document.querySelector('.highlight-accuracy')!.textContent).toBe('has');
  });
});

describe('typing', () => {
  it('a space typed over a selected word is left to the browser; a second space stays a space', async () => {
    ctx.server.add(makeEssay('A', 'one two  '));
    await openApp();
    const el = editor()!;
    el.setSelectionRange(4, 7);
    expect(fireEvent.keyDown(el, { key: ' ' })).toBe(true); // not prevented
    expect(el.value).toBe('one two  ');
    el.setSelectionRange(8, 8);
    expect(fireEvent.keyDown(el, { key: ' ' })).toBe(false);
    expect(editor()!.value).toBe('one two   ');
  });

  it('the writing time goes on where it was after a look at the calendar', async () => {
    ctx.server.add(makeEssay('A', 'Text.', { writing_seconds: 10 }));
    await openApp();
    type('Text. a');
    await pass(100_000);
    expect(ctx.server.get('A').writing_seconds).toBeGreaterThanOrEqual(100);
    click(/캘린더/);
    await pass(100);
    click('에세이');
    await pass(100);
    type('Text. a b');
    await pass(60_000);
    click(/캘린더/);
    await pass(100);
    expect(ctx.server.get('A').writing_seconds).toBeGreaterThanOrEqual(168);
  });
});

describe('the sentence tab', () => {
  const tab = () => click(/문장별 1:1/);

  it('offers no unchecked sentences while a review is running', async () => {
    ctx.server.add(makeEssay('A', TEXT));
    await openApp();
    click('AI 첨삭 받기');
    await pass(50);
    tab();
    ctx.server.sendPart('feedback', { upgraded_text: 'I have a dog. He likes cats.' });
    await pass(50);
    expect(button(/Anki 등록|교정본 Anki/)).toBeUndefined();
    expect(screenText()).toContain('첨삭이 끝나면');
    ctx.server.finishReview(makeReview('A', TEXT, [HAS]));
    await pass(100);
    expect(screenText()).toContain('Pair sentence.');
  });

  it('asks for a review when there is none', async () => {
    ctx.server.add(makeEssay('A', TEXT));
    await openApp();
    tab();
    expect(screenText()).toContain('를 실행해주세요');
  });
});

describe('the word popup', () => {
  const lookUp = async (word: string) => {
    click(/C1\+/);
    fireEvent.click([...document.querySelectorAll('span[title^="단어 사전"]')].find((s) => s.textContent!.includes(word))!);
    await pass(50);
  };

  it('looks up the word as written and does not save an error message as its meaning', async () => {
    reviewed('A', TEXT, [HAS], { upgraded_text: 'A well-known dog can do something.' });
    let failing = true;
    ctx.server.routes.push((_, p, body) => (p === '/dict/lookup'
      ? failing ? json({ detail: 'lookup down' }, 500) : json({ word: body.word, phonetic: '', pos: '', meaning: '', explanation: '', synonyms: '', example: '' })
      : p === '/anki/add-vocab' ? json({ success: true }) : undefined));
    await openApp();
    await lookUp('well-known');
    expect(bodies('/dict/lookup')).toEqual([{ word: 'well-known', context: 'A well-known dog can do something.' }]);
    expect(screenText()).toContain('lookup down');
    expect(button(/단어장에 저장/)!.disabled).toBe(true);
    failing = false;
    fireEvent.mouseDown(document.body);
    await lookUp('something');
    expect(button(/단어장에 저장/)!.disabled).toBe(false); // no meaning found: Anki Manager writes one
    click(/단어장에 저장/);
    await pass(50);
    expect(bodies('/anki/add-vocab')).toMatchObject([{ word: 'something', meaning: '' }]);
  });
});

describe('key expressions', () => {
  it('of a new review are not marked as saved because the old ones were', async () => {
    reviewed('A', TEXT, [HAS], { key_expressions: [expression('take part in'), expression('something')] });
    ctx.server.routes.push((_, p) => (p === '/anki/add-vocab' ? json({ success: true }) : undefined));
    await openApp();
    const mark = (e: string) => document.querySelector(`button[aria-label^="${e} "]`)!;
    expect(screenText()).toContain('something'); // not "A"
    fireEvent.click(mark('take part in'));
    await pass(50);
    expect(mark('take part in').getAttribute('aria-label')).toContain('이미 Anki에 있음');
    click('AI 첨삭 받기');
    await pass(50);
    ctx.server.finishReview(makeReview('A', TEXT, [HAS], { key_expressions: [expression('give up'), expression('take part in')] }));
    await pass(50);
    expect(mark('give up').getAttribute('aria-label')).toContain('저장');
    expect(mark('take part in').getAttribute('aria-label')).toContain('이미 Anki에 있음');
  });
});

describe('sentence cards', () => {
  const example = { original: 'has', suggested: 'have', explanation: '설명' };
  const stats = (examples: object[]) => ({
    total_essays: 1, current_streak: 0, max_streak: 0, total_words: 1, avg_nci: 0, category_counts: {}, daily_activity: {},
    top_subcategories: [{ category: 'Grammar', subcategory: '수일치', count: 2, examples }],
  });

  it('from the statistics hold the whole sentence, and are not offered without one', async () => {
    ctx.server.add(makeEssay('A', TEXT));
    ctx.server.routes.push((_, p) => (p === '/stats'
      ? json(stats([{ ...example, sentence: 'I have a dog.' }, { ...example, sentence: '' }])) : undefined));
    const previews = manual('/anki/preview');
    await openApp();
    click('학습 분석');
    await pass(50);
    expect([...document.querySelectorAll('button')].filter((b) => /Anki 카드로 만들기/.test(b.textContent!))).toHaveLength(1);
    click(/Anki 카드로 만들기/);
    await pass(50);
    expect(previews[0].body).toMatchObject({ card_type: 'sentence', text: 'I have a dog.' });
  });

  it('from a recurring pattern hold the corrected sentence, not only the fix', async () => {
    const pattern = { pattern: '수일치', count: 2, examples: ['has', 'like'], fix: 'have', tip: 't' };
    reviewed('A', TEXT, [HAS, LIKE], { recurring_patterns: [pattern] });
    const previews = manual('/anki/preview');
    await openApp();
    click('Anki 카드');
    await pass(50);
    expect(previews[0].body.text).toBe('I have a dog.');
  });

  it('are not filled with the late preview of a card that was closed', async () => {
    reviewed('A');
    const previews = manual('/anki/preview');
    await openApp();
    const open = (i: number) => fireEvent.click([...document.querySelectorAll('[id^="suggestion-card-"]')][i]
      .querySelector('button[title*="문장"]') ?? [...document.querySelectorAll('[id^="suggestion-card-"]')][i].querySelectorAll('button')[0]);
    open(0);
    await pass(20);
    click('취소');
    open(1);
    await pass(20);
    expect(previews).toHaveLength(2);
    previews[1].answer({ card_type: 'sentence', deck_name: 'd', model_name: 'm', front: 'Second.', meaning: '둘' });
    await pass(20);
    previews[0].answer({ card_type: 'sentence', deck_name: 'd', model_name: 'm', front: 'First.', meaning: '하나' });
    await pass(20);
    expect(cardFields()[0]).toBe('Second.');
  });
});

describe('the grammar card form', () => {
  const card = (sentence: string) => ({ cards: { 0: { sentence, translation: '번역', distractors: ['x', 'y'] } }, rejected: {} });

  async function openForm() {
    reviewed('A');
    ctx.server.routes.push((_, p) => (p === '/anki/add-grammar' ? json({ success: true }) : undefined));
    const checks = manual('/anki/prepare-grammar-cards');
    await openApp();
    const forms = () => [...document.querySelectorAll('[id^="suggestion-card-"] button')].filter((b) => /문법/.test(b.textContent!));
    return { checks, open: (i: number) => fireEvent.click(forms()[i]) };
  }

  it('shows a sentence that the check replaced before registering it', async () => {
    const { checks, open } = await openForm();
    open(0);
    await pass(20);
    checks[0].answer(card('You have a cat.'));
    await pass(20);
    expect(cardFields()[0]).toBe('You have a cat.');
    edit(document.querySelector('form textarea')!, 'We have a bird.');
    submit();
    await pass(20);
    checks[1].answer(card('They have a horse.'));
    await pass(20);
    expect(bodies('/anki/add-grammar')).toEqual([]);
    expect(cardFields()[0]).toBe('They have a horse.');
    expect(screenText()).toContain('한 번 더');
    submit();
    await pass(20);
    expect(bodies('/anki/add-grammar')).toMatchObject([{ sentence: 'They have a horse.', answer: 'have', mistake: 'has' }]);
  });

  it('ignores the late check of a card that was closed', async () => {
    const { checks, open } = await openForm();
    open(0);
    await pass(20);
    click('취소');
    open(1);
    await pass(20);
    checks[0].answer(card('You have a cat.'));
    await pass(20);
    expect(cardFields()[0]).toBe('He likes cats.');
    expect(screenText()).toContain('검사하는 중'); // the newer check is still running
    checks[1].answer(card('She likes tea.'));
    await pass(20);
    expect(cardFields()[0]).toBe('She likes tea.');
  });

  it('registers nothing when it is closed during the check', async () => {
    const { checks, open } = await openForm();
    open(0);
    await pass(20);
    checks[0].answer({ cards: {}, rejected: { 0: 'no' } });
    await pass(20);
    submit();
    await pass(20);
    click('취소');
    checks[1].answer(card('I have a dog.'));
    await pass(20);
    expect(bodies('/anki/add-grammar')).toEqual([]);
  });
});

describe('starting essays', () => {
  it('does not wait for a slow Anki and makes one copy for two clicks', async () => {
    reviewed('A');
    const status = manual('/anki/status');
    await openApp();
    expect(document.querySelector('h1')!.textContent).toBe('Prompt A');
    const release = ctx.server.hold('POST', '/essays/A/revise');
    click('같은 주제로 고쳐 쓰기');
    await pass(20);
    expect(button('같은 주제로 고쳐 쓰기')!.disabled).toBe(true);
    click('같은 주제로 고쳐 쓰기');
    release();
    await pass(50);
    expect(ctx.server.essays.size).toBe(2);
    expect(editor()).not.toBeNull(); // the copy is open although Anki has not answered
    expect(status.length).toBeGreaterThan(0);
  });

  it('makes one essay for two clicks on a topic', async () => {
    await openApp();
    await pass(50);
    const release = ctx.server.hold('POST', '/essays');
    click('이 주제로 쓰기');
    await pass(20);
    expect(button('이 주제로 쓰기')!.disabled).toBe(true);
    release();
    await pass(50);
    expect(ctx.server.essays.size).toBe(1);
  });

  it('rechecks the Anki status with the header button', async () => {
    ctx.server.add(makeEssay('A', TEXT));
    let connected = false;
    ctx.server.routes.push((_, p) => (p === '/anki/status'
      ? json({ connected, anki_url: '', sentence_deck: '', vocab_deck: '', available_decks: [] }) : undefined));
    await openApp();
    connected = true;
    click('터널 끊김');
    await pass(50);
    expect(button('터널 끊김')).toBeUndefined();
  });
});

describe('the sidebar search', () => {
  it('finds words beyond the preview through the server', async () => {
    ctx.server.add(makeEssay('A', 'word '.repeat(40) + 'zebra'), makeEssay('B', 'Text of B.'));
    ctx.server.routes.push((_, p) => (p === '/essays/search' ? json(['A']) : undefined));
    await openApp();
    edit(document.querySelector('input[aria-label="주제·본문 검색"]')!, 'zebra');
    await pass(400);
    const list = document.querySelector('aside')!.textContent!;
    expect(list).toContain('Prompt A');
    expect(list).not.toContain('Prompt B');
    expect(ctx.server.requests.some((r) => r.path === '/essays/search?q=zebra')).toBe(true);
  });
});
