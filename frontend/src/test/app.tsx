import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { App } from '../App';
import { FakeServer } from './fakeServer';

/** Call at the top of a test file (jsdom): fresh fake server, fake clock and browser stubs for every test. */
export function setupApp() {
  const ctx = { server: new FakeServer(), alerts: [] as string[] };
  beforeEach(() => {
    vi.useFakeTimers();
    ctx.server = new FakeServer().install();
    ctx.alerts = [];
    vi.stubGlobal('alert', (m: string) => { ctx.alerts.push(m); });
    vi.stubGlobal('confirm', () => true);
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
    Element.prototype.scrollIntoView = () => {};
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  return ctx;
}

/** Lets `ms` of time pass with everything that happens in it. */
export const pass = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

export async function openApp() {
  render(<App />);
  await pass(10);
}

export const editor = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="에세이 본문 편집기"]');
export const promptBox = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="자유 에세이 질문"]');
export const edit = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
export const type = (value: string) => edit(editor()!, value);
export const button = (name: string | RegExp) =>
  [...document.querySelectorAll('button')].find((b) => (typeof name === 'string' ? b.textContent!.trim() === name : name.test(b.textContent!)));
export const click = (name: string | RegExp) => {
  const b = button(name);
  if (!b) throw new Error(`no button ${name}; have: ${[...document.querySelectorAll('button')].map((x) => x.textContent).join(' | ')}`);
  fireEvent.click(b);
};
/** Clicks an essay in the sidebar by its prompt. */
export const pick = (prompt: string) => {
  const row = [...document.querySelectorAll('aside div.cursor-pointer')].find((el) => el.textContent!.includes(prompt));
  if (!row) throw new Error(`no essay "${prompt}" in the sidebar`);
  fireEvent.click(row);
};
export const screenText = () => document.body.textContent ?? '';
/** The browser fires these when the tab closes; nothing of the page runs after them. Returns whether it asked first. */
export const closePage = async () => {
  const before = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(before);
  window.dispatchEvent(new Event('pagehide'));
  for (let i = 0; i < 20; i++) await Promise.resolve();
  return before.defaultPrevented;
};
