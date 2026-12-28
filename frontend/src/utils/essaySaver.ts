/** Text fields of an essay that are saved while typing. */
export interface EssayEdit {
  content?: string;
  prompt?: string;
}

/** What the header shows: 'failed' stays until the text really reached the server. */
export type SaveState = 'saved' | 'pending' | 'saving' | 'failed';

export interface SaveOptions {
  keepalive: boolean;
  signal: AbortSignal;
}

export interface EssaySaverOptions {
  save: (essayId: string, edit: EssayEdit, options: SaveOptions) => Promise<unknown>;
  onState?: (state: SaveState) => void;
  onSaved?: (essayId: string) => void;
}

/** Typing pause after which the text is saved, and the longest wait while typing without a pause. */
export const SAVE_DELAY_MS = 1200;
export const SAVE_MAX_WAIT_MS = 5000;
/** A request without an answer counts as failed after this time. */
export const SAVE_TIMEOUT_MS = 20000;
/** Waits before the next automatic try; the last one repeats. */
export const RETRY_DELAYS_MS = [2000, 5000, 10000, 30000];

interface Attempt {
  edit: EssayEdit;
  seq: number;
  keepalive: boolean;
  controller: AbortController;
  /** Set when the page is closing and everything was sent again: this attempt's outcome no longer counts. */
  replaced: boolean;
  done: Promise<boolean>;
}

interface Entry {
  /** Edits not sent yet (only the latest value of each field). */
  pending: EssayEdit | null;
  attempt: Attempt | null;
  /** Counts edits; savedSeq is the last edit known to be on the server. */
  seq: number;
  savedSeq: number;
  failures: number;
  /** The server has no such essay: no automatic retries, but the text is still not saved. */
  missing: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  waitingSince: number;
}

/**
 * Saves essay text in the background. Every edit is kept under the id of the essay it was typed in, so a
 * save can never carry one essay's text to another, and switching essays cannot drop an edit. One request
 * per essay runs at a time (an older text cannot arrive after a newer one); a failed save keeps the text
 * and is tried again with whatever is the latest text by then.
 */
export class EssaySaver {
  private entries = new Map<string, Entry>();
  private state: SaveState = 'saved';

  constructor(private readonly options: EssaySaverOptions) {}

  edit(essayId: string, edit: EssayEdit): void {
    const e = this.entry(essayId);
    if (!e.pending) e.waitingSince = Date.now();
    e.pending = { ...e.pending, ...edit };
    e.seq += 1;
    const leftOfMaxWait = Math.max(0, e.waitingSince + SAVE_MAX_WAIT_MS - Date.now());
    this.schedule(essayId, e, e.failures > 0 ? SAVE_DELAY_MS : Math.min(SAVE_DELAY_MS, leftOfMaxWait));
    this.publish();
  }

  /** Sends the essay's edits now; true when every edit made before this call is on the server. */
  async flush(essayId: string): Promise<boolean> {
    const e = this.entries.get(essayId);
    if (!e) return true;
    const target = e.seq;
    while (e.savedSeq < target) {
      const attempt = e.attempt ?? this.send(essayId, e, false);
      if (!attempt) return false;
      const ok = await attempt.done;
      if (!ok && e.savedSeq < target && !e.attempt) return false;
    }
    return true;
  }

  /** Tries every unsaved essay now. */
  retryNow(): void {
    for (const id of this.entries.keys()) void this.flush(id);
  }

  /** The page is closing: send everything the server has not confirmed, with requests that outlive the page. */
  flushOnClose(): void {
    for (const [id, e] of this.entries) {
      if (!e.pending && (!e.attempt || e.attempt.keepalive)) continue;
      const old = e.attempt;
      if (old) {
        e.pending = { ...old.edit, ...e.pending };
        old.replaced = true;
        old.controller.abort();
        e.attempt = null;
      }
      this.send(id, e, true);
    }
  }

  /** The essay's edits that are not known to be on the server, sent or not. */
  unsaved(essayId: string): EssayEdit | null {
    const e = this.entries.get(essayId);
    if (!e || (!e.pending && !e.attempt)) return null;
    return { ...e.attempt?.edit, ...e.pending };
  }

  unsavedIds(): string[] {
    return [...this.entries].filter(([, e]) => e.pending || e.attempt).map(([id]) => id);
  }

  hasFailed(): boolean {
    return this.state === 'failed';
  }

  /** Changes with every edit of the essay. */
  revision(essayId: string): number {
    return this.entries.get(essayId)?.seq ?? 0;
  }

  /** The essay was deleted here: drop its edits. */
  forget(essayId: string): void {
    const e = this.entries.get(essayId);
    if (!e) return;
    if (e.timer) clearTimeout(e.timer);
    if (e.attempt) e.attempt.replaced = true;
    e.attempt = null;
    e.pending = null;
    this.entries.delete(essayId);
    this.publish();
  }

  private entry(essayId: string): Entry {
    let e = this.entries.get(essayId);
    if (!e) {
      e = {
        pending: null, attempt: null, seq: 0, savedSeq: 0, failures: 0, missing: false,
        timer: null, waitingSince: 0,
      };
      this.entries.set(essayId, e);
    }
    return e;
  }

  private schedule(essayId: string, e: Entry, delay: number): void {
    if (e.timer) clearTimeout(e.timer);
    e.timer = setTimeout(() => {
      e.timer = null;
      if (!e.attempt) this.send(essayId, e, false); // else the running attempt sends the rest when it ends
    }, delay);
  }

  private send(essayId: string, e: Entry, keepalive: boolean): Attempt | null {
    if (!e.pending) return null;
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    const attempt: Attempt = {
      edit: e.pending, seq: e.seq, keepalive, controller: new AbortController(), replaced: false,
      done: Promise.resolve(false),
    };
    e.pending = null;
    e.attempt = attempt;
    attempt.done = this.run(essayId, e, attempt);
    this.publish();
    return attempt;
  }

  private async run(essayId: string, e: Entry, attempt: Attempt): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let error: any = null;
    try {
      await Promise.race([
        this.options.save(essayId, attempt.edit, { keepalive: attempt.keepalive, signal: attempt.controller.signal }),
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            attempt.controller.abort();
            reject(new Error('save timed out'));
          }, SAVE_TIMEOUT_MS);
        }),
      ]);
    } catch (err) {
      error = err ?? new Error('save failed');
    } finally {
      clearTimeout(timeout);
    }
    if (attempt.replaced) return false;
    e.attempt = null;
    if (error) {
      console.error('Auto-save error:', error);
      e.pending = { ...attempt.edit, ...e.pending }; // edits made meanwhile win
      e.failures += 1;
      e.missing = error.status === 404;
      if (!e.missing && !e.timer) {
        this.schedule(essayId, e, RETRY_DELAYS_MS[Math.min(e.failures, RETRY_DELAYS_MS.length) - 1]);
      }
      this.publish();
      return false;
    }
    e.savedSeq = attempt.seq;
    e.failures = 0;
    e.missing = false;
    if (e.pending && !e.timer) this.schedule(essayId, e, 0);
    this.publish();
    this.options.onSaved?.(essayId);
    return true;
  }

  private publish(): void {
    const all = [...this.entries.values()];
    const next: SaveState =
      all.some((e) => e.failures > 0) ? 'failed'
      : all.some((e) => e.attempt) ? 'saving'
      : all.some((e) => e.pending) ? 'pending'
      : 'saved';
    if (next === this.state) return;
    this.state = next;
    this.options.onState?.(next);
  }
}
