import { vi } from 'vitest';
import { Essay, ReviewResponse, SentencePair, SuggestionItem } from '../types/essay';

/** An in-memory stand-in for the backend behind `fetch`, so tests run the real client code in real event order. */
export interface PatchLog {
  id: string;
  body: Partial<Essay>;
  keepalive: boolean;
}

export function makeEssay(id: string, content: string, over: Partial<Essay> = {}): Essay {
  return {
    id, date: '2026-12-01', topic_id: null, prompt: `Prompt ${id}`, essay_type: 'free', category: 'free', content,
    word_count: 3, revision_of: null, is_reviewed: false, is_completed: false, overall_band: null, writing_seconds: 0,
    review: null, created_at: id, updated_at: id, ...over,
  };
}

export function makeSuggestion(text: string, original: string, suggested: string, over: Partial<SuggestionItem> = {}): SuggestionItem {
  const start = text.indexOf(original);
  return {
    id: `fix-${original.replace(/\W+/g, '')}`, original_phrase: original, suggested_phrase: suggested, category: 'Grammar',
    subcategory: '수일치', tier: 'accuracy', explanation: '설명', start_idx: start, end_idx: start + original.length, ...over,
  };
}

export function makeReview(essayId: string, text: string, suggestions: SuggestionItem[] = [], over: Partial<ReviewResponse> = {}): ReviewResponse {
  return {
    essay_id: essayId, original_text: text, corrected_text: text, upgraded_text: 'Upgraded text.',
    overall_feedback: `Feedback for ${essayId}`,
    metrics: { words: 3, sentences: 1, accuracy_errors: 0, errors_per_100: 0, clean_sentences: 1, clean_sentence_pct: 100, awkward: 0 },
    argument: { thesis: '', strongest_point: '', weakest_point: '', missing_counterargument: '', paragraph_comments: [] },
    revision_focus: [], recurring_patterns: [], suggestions, sentence_pairs: [], key_expressions: [], ...over,
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export class FakeServer {
  essays = new Map<string, Essay>();
  patches: PatchLog[] = [];
  requests: { method: string; path: string; body: any }[] = [];
  /** 'down' = the connection is refused, a number = that HTTP status for every PATCH. */
  patchFailure: 'down' | number | null = null;
  /** Overrides: return a Response to answer instead of the default behaviour. */
  routes: ((method: string, path: string, body: any) => Response | Promise<Response> | undefined)[] = [];
  pairs: SentencePair[] = [{ id: 'S1', index: 1, original: 'x.', corrected: 'Pair sentence.', native: '', translation: '번역', explanation: '', vocab: [] }];
  private held: { match: (method: string, path: string) => boolean; gate: Promise<void> }[] = [];
  private stream: { essayId: string; content: string; controller: ReadableStreamDefaultController<Uint8Array> } | null = null;

  add(...list: Essay[]): this {
    for (const e of list) this.essays.set(e.id, e);
    return this;
  }

  install(): this {
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => this.handle(url, init));
    return this;
  }

  get(id: string): Essay {
    return this.essays.get(id)!;
  }

  /** Requests that match wait until the returned function is called; their answer is computed on arrival. */
  hold(method: string, path: string | RegExp): () => void {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const entry = { match: (m: string, p: string) => m === method && (typeof path === 'string' ? p === path : path.test(p)), gate };
    this.held.push(entry);
    return () => {
      this.held = this.held.filter((h) => h !== entry);
      release();
    };
  }

  get reviewing(): { essayId: string; content: string } | null {
    return this.stream && { essayId: this.stream.essayId, content: this.stream.content };
  }

  sendPart(event: 'feedback' | 'corrections', data: Partial<ReviewResponse>): void {
    this.line({ event, data });
  }

  /** The review is stored (the essay's text is left alone, like the real server) and then sent. */
  finishReview(review: ReviewResponse): void {
    const e = this.get(review.essay_id);
    this.essays.set(e.id, { ...e, is_reviewed: true, review });
    this.line({ event: 'done', data: review });
    this.stream!.controller.close();
    this.stream = null;
  }

  failReview(detail: string): void {
    this.line({ event: 'error', detail });
    this.stream!.controller.close();
    this.stream = null;
  }

  private line(msg: unknown): void {
    this.stream!.controller.enqueue(new TextEncoder().encode(JSON.stringify(msg) + '\n'));
  }

  private async handle(url: string, init: RequestInit = {}): Promise<Response> {
    const method = init.method ?? 'GET';
    const path = url.replace(/^\/api/, '').replace(/\?.*$/, '');
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    this.requests.push({ method, path: url.replace(/^\/api/, ''), body });
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    const aborted = new Promise<never>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });
    const answer = (async () => {
      const response = await this.answer(method, path, body, !!init.keepalive);
      const gates = this.held.filter((h) => h.match(method, path)).map((h) => h.gate);
      await Promise.all(gates);
      return response;
    })();
    return Promise.race([answer, aborted]);
  }

  private async answer(method: string, path: string, body: any, keepalive: boolean): Promise<Response> {
    for (const route of this.routes) {
      const custom = await route(method, path, body);
      if (custom) return custom;
    }
    const [, root, id, action] = path.split('/');
    if (root === 'essays') {
      if (!id) {
        if (method === 'POST') {
          const e = makeEssay(`new${this.essays.size + 1}`, '', body);
          this.essays.set(e.id, e);
          return json(e);
        }
        const list = [...this.essays.values()].map((e) => ({ ...e, preview: e.content.slice(0, 80), metrics: null, correction_count: 0, grammar_count: 0 }));
        return json({ essays: list, total_count: list.length, streak: 0 });
      }
      const e = this.essays.get(id);
      if (method === 'PATCH' && !action) {
        this.patches.push({ id, body, keepalive });
        if (this.patchFailure === 'down') throw new TypeError('Failed to fetch');
        if (this.patchFailure) return json({ detail: 'server error' }, this.patchFailure);
      }
      if (!e) return json({ detail: 'not found' }, 404);
      if (method === 'DELETE') { this.essays.delete(id); return json({ success: true }); }
      if (action === 'suggestions') return json(e.review?.suggestions ?? []);
      if (action === 'sentence-pairs') return json(this.pairs);
      if (action === 'toggle-complete') {
        this.essays.set(id, { ...e, is_completed: !e.is_completed });
        return json(this.get(id));
      }
      if (action === 'revise') {
        const copy = makeEssay(`${id}-rev${this.essays.size}`, e.content, { prompt: e.prompt, revision_of: id });
        this.essays.set(copy.id, copy);
        return json(copy);
      }
      if (method === 'PATCH') {
        const seconds = Math.max(e.writing_seconds, body.writing_seconds ?? 0);
        this.essays.set(id, { ...e, ...body, writing_seconds: seconds });
      }
      return json(this.get(id));
    }
    if (path === '/review/stream') {
      return new Response(new ReadableStream<Uint8Array>({
        start: (controller) => { this.stream = { essayId: body.essay_id, content: body.content, controller }; },
      }));
    }
    if (path === '/stats') return json(null);
    if (path === '/anki/status') return json({ connected: false, anki_url: '', sentence_deck: '', vocab_deck: '', available_decks: [] });
    if (path === '/anki/check-existing') return json({ existing_sentences: [], existing_words: [] });
    if (path.startsWith('/anki/grammar-registered/')) return json({ fix_ids: [] });
    if (path === '/topics/suggest') return json({ id: 't1', category: 'ielts', type: 'agree_disagree', prompt: 'Topic one?' });
    return json({ detail: `no fake for ${method} ${path}` }, 500);
  }
}
