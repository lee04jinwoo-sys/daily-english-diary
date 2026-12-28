// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('canvas-confetti', () => ({ default: () => {} }));

import { makeEssay, makeReview, makeSuggestion } from './test/fakeServer';
import { button, click, closePage, edit, editor, openApp, pass, pick, promptBox, screenText, setupApp, type } from './test/app';

const ctx = setupApp();
const twoEssays = () => ctx.server.add(makeEssay('A', 'Text of A.'), makeEssay('B', 'Text of B.'));
const contentPatches = (id: string) => ctx.server.patches.filter((p) => p.id === id && p.body.content !== undefined);

describe('a review and the essay it was started for', () => {
  it('switching to another essay during a review leaves both texts alone', async () => {
    twoEssays();
    await openApp();
    click('AI 첨삭 받기');
    await pass(100);
    pick('Prompt B');
    await pass(100);
    expect(editor()!.value).toBe('Text of B.');

    ctx.server.sendPart('feedback', { overall_feedback: 'Feedback for A' });
    await pass(10);
    expect(screenText()).not.toContain('Feedback for A');
    ctx.server.finishReview(makeReview('A', 'Text of A.', [makeSuggestion('Text of A.', 'Text', 'The text')]));
    await pass(500);

    expect(editor()!.value).toBe('Text of B.');
    expect(screenText()).not.toContain('Feedback for A');
    type('Text of B. and more');
    await pass(3000);
    expect(ctx.server.get('A').content).toBe('Text of A.');
    expect(ctx.server.get('B').content).toBe('Text of B. and more');

    // The finished review is there when its essay is opened again.
    pick('Prompt A');
    await pass(100);
    expect(screenText()).toContain('Feedback for A');
  });

  it('a failed review does not show up on another essay', async () => {
    ctx.server.add(makeEssay('A', 'Text of A.', { is_reviewed: true, review: makeReview('A', 'Text of A.') }), makeEssay('B', 'Text of B.'));
    await openApp();
    click('AI 첨삭 받기');
    await pass(100);
    pick('Prompt B');
    await pass(100);
    ctx.server.failReview('model down');
    await pass(500);
    expect(ctx.alerts.join()).toContain('model down');
    expect(editor()!.value).toBe('Text of B.');
    expect(screenText()).not.toContain('Feedback for A');
  });

  it('coming back to the essay during its review shows the parts that have arrived', async () => {
    twoEssays();
    await openApp();
    click('AI 첨삭 받기');
    await pass(100);
    pick('Prompt B');
    await pass(100);
    expect(button(/다른 에세이 첨삭 중/)!.disabled).toBe(true); // one review at a time
    ctx.server.sendPart('feedback', { overall_feedback: 'Feedback for A' });
    await pass(10);
    pick('Prompt A');
    await pass(100);
    expect(screenText()).toContain('Feedback for A');
    expect(screenText()).toContain('AI 첨삭 중... (1/2)');
  });

  it('text typed during the review stays on screen and on the server', async () => {
    twoEssays();
    await openApp();
    click('AI 첨삭 받기');
    await pass(100);
    click('텍스트 직접 편집');
    type('Text of A. A paragraph written while waiting.');
    ctx.server.sendPart('corrections', { suggestions: [makeSuggestion('Text of A.', 'Text', 'The text')] });
    await pass(100);
    type('Text of A. A paragraph written while waiting. Still typing.');
    ctx.server.finishReview(makeReview('A', 'Text of A.', [makeSuggestion('Text of A.', 'Text', 'The text')]));
    await pass(3000);
    expect(editor()!.value).toBe('Text of A. A paragraph written while waiting. Still typing.');
    expect(ctx.server.get('A').content).toBe('Text of A. A paragraph written while waiting. Still typing.');
    expect(ctx.server.get('A').review!.original_text).toBe('Text of A.');
  });

  it('text typed during a review that fails is kept', async () => {
    twoEssays();
    await openApp();
    click('AI 첨삭 받기');
    await pass(100);
    click('텍스트 직접 편집');
    type('Text of A. More.');
    ctx.server.failReview('model down');
    await pass(50);
    expect(editor()!.value).toBe('Text of A. More.');
    await pass(3000);
    expect(ctx.server.get('A').content).toBe('Text of A. More.');
  });

  it('sentence pairs that load later do not close the text editor', async () => {
    const text = 'I has a dog.';
    ctx.server.add(makeEssay('A', text, { is_reviewed: true, review: makeReview('A', text, [makeSuggestion(text, 'has', 'have')]) }));
    const release = ctx.server.hold('POST', '/essays/A/sentence-pairs');
    await openApp();
    expect(editor()).toBeNull(); // a reviewed essay opens with its highlights
    click('텍스트 직접 편집');
    release();
    await pass(200);
    expect(editor()).not.toBeNull();
  });

  it('a new review of unchanged text still switches to the highlights', async () => {
    const text = 'I has a dog.';
    ctx.server.add(makeEssay('A', text));
    await openApp();
    click('AI 첨삭 받기');
    await pass(100);
    ctx.server.sendPart('feedback', { overall_feedback: 'f' });
    await pass(50);
    expect(editor()).toBeNull();
    ctx.server.finishReview(makeReview('A', text, [makeSuggestion(text, 'has', 'have')]));
    await pass(200);
    expect(editor()).toBeNull();
    expect(document.querySelector('.highlight-accuracy')!.textContent).toBe('has');
  });

  it('the last edit is on the server before the review starts', async () => {
    twoEssays();
    await openApp();
    type('Text of A. Last edit.');
    const release = ctx.server.hold('PATCH', '/essays/A');
    click('AI 첨삭 받기');
    await pass(100);
    expect(ctx.server.reviewing).toBeNull();
    release();
    await pass(100);
    expect(ctx.server.reviewing).toEqual({ essayId: 'A', content: 'Text of A. Last edit.' });
    expect(ctx.server.get('A').content).toBe('Text of A. Last edit.');
  });

  it('does not start when the text cannot be saved, and keeps the text', async () => {
    twoEssays();
    await openApp();
    ctx.server.patchFailure = 500;
    type('Text of A. Last edit.');
    click('AI 첨삭 받기');
    await pass(100);
    expect(ctx.alerts[0]).toContain('저장하지 못해');
    expect(ctx.server.reviewing).toBeNull();
    expect(editor()!.value).toBe('Text of A. Last edit.');
    ctx.server.patchFailure = null;
    await pass(3000);
    expect(ctx.server.get('A').content).toBe('Text of A. Last edit.');
  });
});

describe('autosave', () => {
  it('switching essays within the pause saves both, each under its own id', async () => {
    twoEssays();
    await openApp();
    type('Text of A. LAST EDIT');
    pick('Prompt B');
    await pass(50);
    type('Text of B. x');
    await pass(3000);
    expect(ctx.server.get('A').content).toBe('Text of A. LAST EDIT');
    expect(ctx.server.get('B').content).toBe('Text of B. x');
  });

  it('keys typed while the next essay is still loading go to the essay on screen', async () => {
    twoEssays();
    await openApp();
    const release = ctx.server.hold('GET', '/essays/B');
    pick('Prompt B');
    await pass(50);
    type('Text of A. typed while B loads');
    release();
    await pass(50);
    expect(editor()!.value).toBe('Text of B.');
    await pass(3000);
    expect(ctx.server.get('A').content).toBe('Text of A. typed while B loads');
    expect(ctx.server.get('B').content).toBe('Text of B.');
  });

  it('a prompt edit survives typing in the body right after it', async () => {
    twoEssays();
    await openApp();
    edit(promptBox()!, 'Prompt A edited');
    await pass(300);
    type('Text of A. body');
    await pass(3000);
    expect(ctx.server.get('A').prompt).toBe('Prompt A edited');
    expect(ctx.server.get('A').content).toBe('Text of A. body');
  });

  it('marking the essay complete does not put back an older prompt', async () => {
    twoEssays();
    await openApp();
    edit(promptBox()!, 'Prompt A edited');
    click('학습 완료');
    await pass(3000);
    expect(promptBox()!.value).toBe('Prompt A edited');
    expect(ctx.server.get('A').prompt).toBe('Prompt A edited');
  });

  it('closing the tab during the pause sends the last edits', async () => {
    twoEssays();
    await openApp();
    edit(promptBox()!, 'Prompt A edited');
    type('Text of A. closing now');
    expect(await closePage()).toBe(false);
    expect(ctx.server.get('A').content).toBe('Text of A. closing now');
    expect(ctx.server.get('A').prompt).toBe('Prompt A edited');
    expect(ctx.server.patches.at(-1)!.keepalive).toBe(true);
    expect(ctx.server.patches).toHaveLength(1);
  });

  it('closing the tab while a save is on its way sends the newest text', async () => {
    twoEssays();
    await openApp();
    ctx.server.hold('PATCH', '/essays/A');
    type('Text of A. one');
    await pass(1300);
    type('Text of A. one two');
    await closePage();
    expect(contentPatches('A').at(-1)).toMatchObject({ body: { content: 'Text of A. one two' }, keepalive: true });
  });

  it('a long burst without a pause is saved on the way', async () => {
    twoEssays();
    await openApp();
    for (let i = 1; i <= 100; i++) {
      type('Text of A. ' + 'x'.repeat(i));
      await pass(60);
    }
    expect(ctx.server.get('A').content.length).toBeGreaterThan(80);
  });

  it('an older save cannot arrive after a newer one', async () => {
    twoEssays();
    await openApp();
    const release = ctx.server.hold('PATCH', '/essays/A');
    type('Text of A. one');
    await pass(1300);
    type('Text of A. one two');
    await pass(3000);
    expect(contentPatches('A')).toHaveLength(1);
    release();
    await pass(100);
    expect(contentPatches('A').map((p) => p.body.content)).toEqual(['Text of A. one', 'Text of A. one two']);
  });

  it('starting a rewrite copies the text including the last edit', async () => {
    ctx.server.add(makeEssay('A', 'Text of A.', { is_reviewed: true, review: makeReview('A', 'Text of A.') }));
    await openApp();
    type('Text of A. LAST EDIT');
    click('같은 주제로 고쳐 쓰기');
    await pass(200);
    const copy = [...ctx.server.essays.values()].find((e) => e.revision_of === 'A')!;
    expect(copy.content).toBe('Text of A. LAST EDIT');
    expect(ctx.server.get('A').content).toBe('Text of A. LAST EDIT');
    expect(editor()!.value).toBe('Text of A. LAST EDIT');
    // The copy is a separate essay: typing in it leaves the original as it was.
    type('Rewritten.');
    await pass(3000);
    expect(ctx.server.get(copy.id).content).toBe('Rewritten.');
    expect(ctx.server.get('A').content).toBe('Text of A. LAST EDIT');
  });
});

describe('a save that fails', () => {
  it('is never shown as saved, and is retried with the newest text', async () => {
    twoEssays();
    await openApp();
    expect(screenText()).toContain('저장됨');
    ctx.server.patchFailure = 500;
    type('Text of A. one');
    expect(screenText()).not.toContain('저장됨');
    await pass(1300);
    expect(screenText()).toContain('저장 안 됨');
    type('Text of A. one two');
    await pass(1300);
    expect(screenText()).toContain('저장 안 됨');
    expect(screenText()).not.toContain('저장됨');
    ctx.server.patchFailure = null;
    await pass(31000);
    expect(ctx.server.get('A').content).toBe('Text of A. one two');
    expect(screenText()).toContain('저장됨');
  });

  it('is retried for its own essay after a switch', async () => {
    twoEssays();
    await openApp();
    ctx.server.patchFailure = 'down';
    type('Text of A. offline words');
    await pass(1300);
    pick('Prompt B');
    await pass(100);
    expect(screenText()).toContain('저장 안 됨');

    // Back on A the unsaved words are still there, not the server's older text.
    pick('Prompt A');
    await pass(100);
    expect(editor()!.value).toBe('Text of A. offline words');
    pick('Prompt B');
    await pass(100);
    ctx.server.patchFailure = null;
    await pass(31000);
    expect(ctx.server.get('A').content).toBe('Text of A. offline words');
    expect(ctx.server.get('B').content).toBe('Text of B.');
    expect(screenText()).toContain('저장됨');
  });

  it('asks before the tab closes', async () => {
    twoEssays();
    await openApp();
    ctx.server.patchFailure = 'down';
    type('Text of A. offline words');
    await pass(1300);
    expect(await closePage()).toBe(true);
  });

  it('stops retrying an essay that no longer exists but does not call it saved', async () => {
    twoEssays();
    await openApp();
    ctx.server.essays.delete('A');
    type('Text of A. one');
    await pass(120000);
    expect(contentPatches('A')).toHaveLength(1);
    expect(screenText()).toContain('저장 안 됨');
    expect(editor()!.value).toBe('Text of A. one');
  });

  it('a request without an answer counts as failed and is sent again', async () => {
    twoEssays();
    await openApp();
    const release = ctx.server.hold('PATCH', '/essays/A');
    type('Text of A. one');
    await pass(22000);
    expect(screenText()).toContain('저장 안 됨');
    release();
    await pass(5000);
    expect(screenText()).toContain('저장됨');
  });
});

describe('opening essays', () => {
  it('the essay clicked last wins when the answers arrive out of order', async () => {
    const reviewed = (id: string, text: string) =>
      makeEssay(id, text, { is_reviewed: true, review: makeReview(id, text, [makeSuggestion(text, 'Text', `Text${id}`)]) });
    ctx.server.add(reviewed('A', 'Text of A.'), reviewed('B', 'Text of B.'), reviewed('C', 'Text of C.'));
    await openApp();
    const releaseB = ctx.server.hold('GET', '/essays/B');
    const releaseCSuggestions = ctx.server.hold('GET', '/essays/C/suggestions');
    pick('Prompt B');
    await pass(20);
    pick('Prompt C');
    await pass(20);
    releaseCSuggestions();
    await pass(20);
    releaseB();
    await pass(200);
    expect(document.querySelector('h1')!.textContent).toBe('Prompt C');
    expect(screenText()).toContain('Feedback for C');
    expect(screenText()).not.toContain('Feedback for B');
  });
});
