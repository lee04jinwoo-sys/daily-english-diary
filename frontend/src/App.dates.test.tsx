// @vitest-environment jsdom
import { fireEvent } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('canvas-confetti', () => ({ default: () => {} }));

import { makeEssay, makeReview } from './test/fakeServer';
import { click, edit, openApp, pass, screenText, setupApp } from './test/app';

const ctx = setupApp();
const dateField = () => document.querySelector<HTMLInputElement>('input[type="date"]')!;
const datePatches = () => ctx.server.patches.filter((p) => p.body.date !== undefined).map((p) => p.body.date);

describe('the day of an essay', () => {
  beforeEach(() => { vi.setSystemTime(new Date(2026, 11, 23, 23, 30)); }); // late evening on the user's clock

  it("is the user's local day for new essays, rewrites and the streak", async () => {
    ctx.server.add(makeEssay('A', 'Text of A.', { is_reviewed: true, review: makeReview('A', 'Text of A.') }));
    await openApp();
    click('같은 주제로 고쳐 쓰기');
    await pass(100);
    click('새 에세이');
    await pass(100);
    click('이 주제로 쓰기');
    await pass(100);
    const sent = ctx.server.requests;
    expect(sent.find((r) => r.method === 'POST' && r.path === '/essays')!.body.date).toBe('2026-12-23');
    expect(sent.some((r) => r.path === '/essays/A/revise?today=2026-12-23')).toBe(true);
    expect(sent.some((r) => r.path === '/essays?today=2026-12-23')).toBe(true);
    expect(sent.some((r) => r.path === '/stats?today=2026-12-23')).toBe(true);
  });

  it('is saved once, when the field is left, not for every digit on the way', async () => {
    ctx.server.add(makeEssay('A', 'Text of A.'));
    await openApp();
    for (const typed of ['0002-12-05', '0020-12-05', '0202-12-05', '2025-12-05']) {
      edit(dateField(), typed);
      await pass(50);
      expect(dateField().value).toBe(typed);
    }
    expect(datePatches()).toEqual([]);
    fireEvent.blur(dateField());
    await pass(50);
    expect(datePatches()).toEqual(['2025-12-05']);
    expect(dateField().value).toBe('2025-12-05');
  });

  it('is saved with Enter, and goes back when cleared or in the future', async () => {
    ctx.server.add(makeEssay('A', 'Text of A.'));
    await openApp();
    edit(dateField(), '2026-12-20');
    fireEvent.keyDown(dateField(), { key: 'Enter' });
    await pass(50);
    expect(datePatches()).toEqual(['2026-12-20']);
    edit(dateField(), '');
    fireEvent.blur(dateField());
    edit(dateField(), '2026-12-24');
    fireEvent.blur(dateField());
    await pass(50);
    expect(datePatches()).toEqual(['2026-12-20']);
    expect(dateField().value).toBe('2026-12-20');
    expect(screenText()).toContain('미래 날짜로는');
  });

  it('is today in the calendar in the evening too', async () => {
    ctx.server.add(makeEssay('A', 'Text of A.'));
    await openApp();
    click(/캘린더/);
    await pass(50);
    const today = [...document.querySelectorAll('span.bg-stone-900')].map((s) => s.textContent);
    expect(today).toEqual(['23']);
  });
});
