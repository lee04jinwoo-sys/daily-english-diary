import {
  Essay,
  EssayListResponse,
  EssayType,
  EssayCategory,
  Topic,
  ReviewResponse,
  ReviewPart,
  SentencePair,
  SuggestionItem,
  AnkiStatus,
  AnkiActionResponse,
  CardPreviewRequest,
  CardPreviewResponse,
  StatsResponse
} from '../types/essay';
import { localDateString } from '../utils/dates';

const API_BASE = '/api';

/** A request the server refused; `status` tells a missing essay (404) from a server that is down. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

// Browsers refuse keepalive requests whose bodies are larger than 64 KiB in total.
const KEEPALIVE_MAX_BYTES = 60 * 1024;

async function fetchJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${url}`, {
    headers: {
      'Content-Type': 'application/json',
      ...options?.headers,
    },
    ...options,
  });

  if (!res.ok) {
    let errorMsg = `HTTP error ${res.status}`;
    try {
      const errData = await res.json();
      if (errData.detail) errorMsg = errData.detail;
    } catch {
      // fallback
    }
    throw new ApiError(errorMsg, res.status);
  }

  return res.json();
}

export const api = {
  // Essays
  // `today` / `date`: the day on the user's clock. The server may run in another time zone, where a new day
  // begins hours earlier or later.
  getEssays: () => fetchJson<EssayListResponse>(`/essays?today=${localDateString()}`),
  // Ids of the essays whose whole text contains the query (the list itself only has a short preview).
  searchEssays: (query: string) => fetchJson<string[]>(`/essays/search?q=${encodeURIComponent(query)}`),
  getEssay: (id: string) => fetchJson<Essay>(`/essays/${id}`),
  createEssay: (data: { prompt: string; essay_type: EssayType; category?: EssayCategory; topic_id?: string | null }) =>
    fetchJson<Essay>('/essays', {
      method: 'POST',
      body: JSON.stringify({ ...data, date: localDateString() }),
    }),
  updateEssay: (
    id: string,
    data: { content?: string; prompt?: string; writing_seconds?: number; date?: string },
    keepalive = false,
    signal?: AbortSignal,
  ) => {
    const body = JSON.stringify(data);
    return fetchJson<Essay>(`/essays/${id}`, {
      method: 'PATCH',
      body,
      keepalive: keepalive && new Blob([body]).size <= KEEPALIVE_MAX_BYTES,
      signal,
    });
  },
  reviseEssay: (id: string) =>
    fetchJson<Essay>(`/essays/${id}/revise?today=${localDateString()}`, { method: 'POST' }),
  deleteEssay: (id: string) =>
    fetchJson<{ success: boolean }>(`/essays/${id}`, { method: 'DELETE' }),
  toggleEssayComplete: (id: string) =>
    fetchJson<Essay>(`/essays/${id}/toggle-complete`, { method: 'PATCH' }),
  getEssaySuggestions: (id: string) =>
    fetchJson<SuggestionItem[]>(`/essays/${id}/suggestions`),

  getSentencePairs: (id: string) =>
    fetchJson<SentencePair[]>(`/essays/${id}/sentence-pairs`, { method: 'POST' }),

  // Topics
  suggestTopic: (exclude: string[] = []) =>
    fetchJson<Topic>(`/topics/suggest${exclude.length ? `?exclude=${encodeURIComponent(exclude.join(','))}` : ''}`),

  // Review
  reviewEssay: (data: { essay_id: string; content: string }) =>
    fetchJson<ReviewResponse>('/review', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Streamed review: onPart is called as each part arrives; resolves with the saved review.
  reviewEssayStream: async (
    data: { essay_id: string; content: string },
    onPart: (part: ReviewPart, payload: any) => void,
  ): Promise<ReviewResponse> => {
    const controller = new AbortController();
    const res = await fetch(`${API_BASE}/review/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
      signal: controller.signal,
    });
    if (!res.ok || !res.body) {
      let errorMsg = `HTTP error ${res.status}`;
      try {
        const errData = await res.json();
        if (errData.detail) errorMsg = errData.detail;
      } catch {
        // fallback
      }
      throw new Error(errorMsg);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let review: ReviewResponse | null = null;
    const CHUNK_TIMEOUT_MS = 150000; // the Claude CLI review takes ~100s in total

    const readWithTimeout = async (): Promise<ReadableStreamReadResult<Uint8Array>> => {
      let timer: any;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error('첨삭 응답 시간이 초과되었습니다. 잠시 후 다시 시도해주세요.'));
        }, CHUNK_TIMEOUT_MS);
      });
      try {
        return await Promise.race([reader.read(), timeoutPromise]);
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      for (;;) {
        const { value, done } = await readWithTimeout();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.event === 'error') throw new Error(msg.detail);
          if (msg.event === 'done') review = msg.data;
          else onPart(msg.event as ReviewPart, msg.data);
        }
      }
    } finally {
      reader.releaseLock();
    }
    if (!review) throw new Error('첨삭 응답이 중간에 끊겼습니다. 다시 시도해주세요.');
    return review;
  },

  // Dictionary lookup for word popover
  lookupWord: (word: string, context: string = '') =>
    fetchJson<{
      word: string;
      phonetic: string;
      pos: string;
      meaning: string;
      explanation: string;
      synonyms: string;
      example: string;
    }>('/dict/lookup', {
      method: 'POST',
      body: JSON.stringify({ word, context }),
    }),

  // Anki
  getAnkiStatus: () => fetchJson<AnkiStatus>('/anki/status'),
  previewAnkiCard: (req: CardPreviewRequest) =>
    fetchJson<CardPreviewResponse>('/anki/preview', {
      method: 'POST',
      body: JSON.stringify(req),
    }),
  addSentenceCard: (data: {
    sentence: string;
    translation?: string;
  }) =>
    fetchJson<AnkiActionResponse>('/anki/add-sentence', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  // Deletes a card this app just created; the server refuses anything it did not make or that was studied.
  undoAnkiCard: (noteId: number) =>
    fetchJson<AnkiActionResponse>('/anki/undo-card', {
      method: 'POST',
      body: JSON.stringify({ note_id: noteId }),
    }),
  // New example sentences for grammar fixes that share a sentence with another fix (id -> sentence).
  similarSentences: (items: { id: string; answer: string; mistake: string; sentence: string }[]) =>
    fetchJson<{ sentences: Record<string, string> }>('/anki/similar-sentences', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  // essay_id / fix_id become tags on the card, so which fixes already have one can be read back from Anki.
  grammarRegistered: (essayId: string) =>
    fetchJson<{ fix_ids: string[] }>(`/anki/grammar-registered/${encodeURIComponent(essayId)}`),
  // Sonnet fixes errors outside the blank, translates, and checks both; only `cards` may be added.
  prepareGrammarCards: (items: { id: string; sentence: string; answer: string; mistake: string }[]) =>
    fetchJson<{ cards: Record<string, { sentence: string; translation: string; distractors: string[] }>; rejected: Record<string, string> }>(
      '/anki/prepare-grammar-cards',
      { method: 'POST', body: JSON.stringify({ items }) },
    ),
  addGrammarCard: (data: { sentence: string; answer: string; mistake: string; essay_id?: string; fix_id?: string; translation?: string; distractors?: string[] }) =>
    fetchJson<AnkiActionResponse>('/anki/add-grammar', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  addVocabCard: (data: {
    word: string;
    meaning?: string;
    pos?: string;
    synonyms?: string;
    example?: string;
    explanation?: string;
  }) =>
    fetchJson<AnkiActionResponse>('/anki/add-vocab', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  // Stats
  getStats: () => fetchJson<StatsResponse>(`/stats?today=${localDateString()}`),

  // Anki card existence check
  checkExistingCards: (data: { sentences: string[]; words: string[] }) =>
    fetchJson<{ existing_sentences: string[]; existing_words: string[] }>('/anki/check-existing', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};
