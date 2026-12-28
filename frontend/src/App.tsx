import { useState, useEffect, useRef, useCallback } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { api } from './api/client';
import {
  Essay,
  EssayListItem,
  SuggestionItem,
  ReviewResponse,
  AnkiStatus,
  CardType,
  StatsResponse,
  Topic,
  ReviewPart,
  REVIEW_PARTS,
} from './types/essay';
import { Header, AppView } from './components/layout/Header';
import { Sidebar } from './components/layout/Sidebar';
import { GrammarlyEditor } from './components/editor/GrammarlyEditor';
import { AnkiCardModal } from './components/anki/AnkiCardModal';
import { GrammarCardModal } from './components/anki/GrammarCardModal';
import { GrammarCardDraft } from './utils/cardText';
import { EssaySaver, SaveState } from './utils/essaySaver';
import { localDateString } from './utils/dates';
import { withStringOffsets } from './utils/offsets';
import { DARK_QUERY, ThemePref, loadThemePref, nextThemePref, resolveTheme, saveThemePref } from './utils/theme';
import { EssayCalendar } from './components/calendar/EssayCalendar';
import { StatsDashboard } from './components/stats/StatsDashboard';
import { TopicPicker } from './components/topic/TopicPicker';
import confetti from 'canvas-confetti';

/** The essay on screen. Its text and its review live in one value so they can never belong to two essays. */
interface OpenEssay {
  essay: Essay;
  content: string;
  review: ReviewResponse | null;
  suggestions: SuggestionItem[];
}

/** The review in progress. It is shown only while its own essay is open. */
interface ReviewRun {
  essayId: string;
  /** The parts that have arrived; null until the first one, when the previous review stays visible. */
  partial: ReviewResponse | null;
  waiting: ReviewPart[];
}

export function App() {
  // States
  const [essays, setEssays] = useState<EssayListItem[]>([]);
  const [open, setOpen] = useState<OpenEssay | null>(null);
  const [reviewRun, setReviewRun] = useState<ReviewRun | null>(null);
  const currentEssay = open?.essay ?? null;
  const content = open?.content ?? '';
  // Everything that changes the open essay names the essay it is for; it does nothing if another one is open.
  const updateOpen = useCallback((essayId: string, change: (cur: OpenEssay) => OpenEssay) => {
    setOpen((cur) => (cur && cur.essay.id === essayId ? change(cur) : cur));
  }, []);
  const ownRun = reviewRun && reviewRun.essayId === currentEssay?.id ? reviewRun : null;
  const reviewResult = ownRun?.partial ?? open?.review ?? null;
  const suggestions = ownRun?.partial ? ownRun.partial.suggestions : open?.suggestions ?? NO_SUGGESTIONS;
  const pendingParts = ownRun?.waiting ?? NO_PARTS;

  const [activeView, setActiveView] = useState<AppView>('editor');
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [ankiStatus, setAnkiStatus] = useState<AnkiStatus | null>(null);
  const [streak, setStreak] = useState<number>(0);
  const [stats, setStats] = useState<StatsResponse | null>(null);

  // Theme: 'system' (default) follows the OS setting live; light/dark are explicit choices.
  const [themePref, setThemePref] = useState<ThemePref>(() => loadThemePref());
  const [systemDark, setSystemDark] = useState<boolean>(() => window.matchMedia?.(DARK_QUERY)?.matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(DARK_QUERY);
    if (!mq?.addEventListener) return;
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  const isDarkMode = resolveTheme(themePref, systemDark) === 'dark';
  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDarkMode);
    document.body.classList.toggle('dark', isDarkMode);
  }, [isDarkMode]);
  const cycleTheme = () => {
    const next = nextThemePref(themePref);
    setThemePref(next);
    saveThemePref(next); // only a click stores anything, so 'system' keeps following the OS
  };

  // Toast Notification
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Anki Modal State
  const [ankiModal, setAnkiModal] = useState<{
    isOpen: boolean;
    cardType: CardType;
    text: string;
    context?: string;
  }>({
    isOpen: false,
    cardType: 'sentence',
    text: '',
    context: '',
  });

  const [grammarDraft, setGrammarDraft] = useState<GrammarCardDraft | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3000);
  };

  const refreshAnki = useCallback(async () => {
    try {
      setAnkiStatus(await api.getAnkiStatus());
    } catch {
      // keep the last known status
    }
  }, []);

  const refreshLists = useCallback(async () => {
    void refreshAnki(); // can take seconds when the tunnel is down; nothing here waits for it
    const [listRes, statsRes] = await Promise.allSettled([api.getEssays(), api.getStats()]);
    if (listRes.status === 'fulfilled') {
      setEssays(listRes.value.essays);
      setStreak(listRes.value.streak);
    }
    if (statsRes.status === 'fulfilled') setStats(statsRes.value);
    return listRes.status === 'fulfilled' ? listRes.value.essays : [];
  }, [refreshAnki]);

  // Autosave of the text and the free-topic prompt; the stored review is never touched.
  const saverRef = useRef<EssaySaver | null>(null);
  if (!saverRef.current) {
    saverRef.current = new EssaySaver({
      save: (id, edit, { keepalive, signal }) => api.updateEssay(id, edit, keepalive, signal),
      onState: setSaveState,
      onSaved: () => {
        api.getEssays().then((res) => {
          setEssays(res.essays);
          setStreak(res.streak);
        }).catch(() => {}); // the text is saved; the list catches up at the next refresh
      },
    });
  }
  const saver = saverRef.current;

  useEffect(() => {
    const onClose = (e: Event) => {
      saver.flushOnClose();
      // Saving has been failing: the last request may fail too, so ask before the text is gone.
      if (e.type === 'beforeunload' && saver.hasFailed()) {
        e.preventDefault();
        (e as BeforeUnloadEvent).returnValue = true;
      }
    };
    window.addEventListener('beforeunload', onClose);
    window.addEventListener('pagehide', onClose);
    return () => {
      window.removeEventListener('beforeunload', onClose);
      window.removeEventListener('pagehide', onClose);
    };
  }, [saver]);

  // Writing time counted in this window, by essay: the editor is closed for the calendar and the statistics.
  const writingSecondsRef = useRef(new Map<string, number>());
  const handleWritingSeconds = useCallback((essayId: string, seconds: number) => {
    writingSecondsRef.current.set(essayId, seconds);
  }, []);

  const openRequestRef = useRef(0);
  // Reviews finished in this window, so an essay loaded just before its review was stored still shows it.
  const finishedReviewsRef = useRef(new Map<string, ReviewResponse>());

  const openEssay = useCallback(async (id: string) => {
    const request = ++openRequestRef.current;
    const isLatest = () => openRequestRef.current === request;
    for (const other of saver.unsavedIds()) void saver.flush(other);
    const revision = saver.revision(id);
    const unsaved = saver.unsaved(id);
    const finished = finishedReviewsRef.current.get(id);
    try {
      const essay = await api.getEssay(id);
      let stored = await storedReview(essay);
      if (!isLatest()) return; // another essay was chosen meanwhile
      const newlyFinished = finishedReviewsRef.current.get(id);
      if (newlyFinished && newlyFinished !== finished) {
        stored = { review: newlyFinished, suggestions: newlyFinished.suggestions };
      }
      // Text typed here that the server did not have yet when it answered wins over its answer.
      const typed = { ...unsaved, ...saver.unsaved(id) };
      const typedMeanwhile = saver.revision(id) !== revision;
      const { review } = stored;
      setOpen((cur) => {
        const onScreen = typedMeanwhile && cur?.essay.id === id ? cur : null;
        return {
          essay: { ...essay, is_reviewed: !!review, review, prompt: onScreen?.essay.prompt ?? typed.prompt ?? essay.prompt },
          content: onScreen?.content ?? typed.content ?? essay.content ?? '',
          ...stored,
        };
      });
      setActiveView('editor');
    } catch (e: any) {
      if (isLatest()) showToast(`에세이를 불러오지 못했습니다: ${e.message}`);
    }
  }, [saver]);

  // Initial load: open the most recent essay, or start with a topic if there is none.
  useEffect(() => {
    refreshLists().then((list) => {
      if (openRequestRef.current > 0) return; // an essay was already chosen while the list loaded
      if (list.length > 0) openEssay(list[0].id);
      else setActiveView('topic');
    });
  }, [refreshLists, openEssay]);

  useEffect(() => {
    if (activeView === 'stats') {
      api.getStats().then(setStats).catch(() => {});
    }
  }, [activeView]);

  const handleContentChange = (newContent: string) => {
    if (!currentEssay) return;
    const id = currentEssay.id;
    updateOpen(id, (cur) => ({ ...cur, content: newContent }));
    saver.edit(id, { content: newContent });
  };

  // Corrections of the open essay that already have a grammar card in Anki. Read back from the card tags
  // when an essay opens (so it survives reloads); grows as cards are added here.
  const [registeredFixIds, setRegisteredFixIds] = useState<Set<string>>(new Set());
  const markGrammarRegistered = useCallback((ids: string[]) => {
    setRegisteredFixIds((prev) => new Set([...prev, ...ids]));
  }, []);
  useEffect(() => {
    setRegisteredFixIds(new Set());
  }, [currentEssay?.id]);
  useEffect(() => {
    const id = currentEssay?.id;
    if (!id || !ankiStatus?.connected) return;
    let cancelled = false;
    api.grammarRegistered(id).then((r) => { if (!cancelled) markGrammarRegistered(r.fix_ids); }).catch(() => {});
    return () => { cancelled = true; };
  }, [currentEssay?.id, ankiStatus?.connected, markGrammarRegistered]);

  const handlePromptChange = (prompt: string) => {
    if (!currentEssay) return;
    const id = currentEssay.id;
    updateOpen(id, (cur) => ({ ...cur, essay: { ...cur.essay, prompt } }));
    saver.edit(id, { prompt });
  };

  // The day the essay counts for (calendar, streak). Saved at once; the sidebar and streak are reloaded.
  const handleDateChange = async (date: string) => {
    if (!currentEssay || date === currentEssay.date) return;
    if (date > localDateString()) {
      showToast('미래 날짜로는 바꿀 수 없습니다.');
      return;
    }
    const id = currentEssay.id;
    try {
      const updated = await api.updateEssay(id, { date });
      updateOpen(id, (cur) => ({ ...cur, essay: { ...cur.essay, date: updated.date } }));
      await refreshLists();
      showToast(`날짜를 ${updated.date}로 바꿨습니다.`);
    } catch (e: any) {
      showToast(`날짜 변경 실패: ${e.message}`);
    }
  };

  // Trigger AI Review (the server stores the result on the essay). Everything that arrives belongs to the
  // essay the review was started for, whichever essay is open by then, and never changes any text.
  const handleReview = async () => {
    if (!currentEssay || !content.trim() || reviewRun) return;
    const id = currentEssay.id;
    const text = content;

    let partial: ReviewResponse | null = null;
    let waiting = [...REVIEW_PARTS];
    setReviewRun({ essayId: id, partial, waiting });
    try {
      if (!(await saver.flush(id))) throw new Error('글을 서버에 저장하지 못해 첨삭을 시작하지 않았습니다. 저장된 뒤 다시 눌러주세요.');
      const answer = await api.reviewEssayStream({ essay_id: id, content: text }, (part, data) => {
        if (part === 'corrections') data = { ...data, suggestions: withStringOffsets(text, data.suggestions || []) };
        // Parts are shown as they arrive; the first one replaces the previous review.
        partial = mergeReviewPart(partial ?? emptyReview(id, text), part, data);
        waiting = waiting.filter((p) => p !== part);
        setReviewRun({ essayId: id, partial, waiting });
      });
      const res = localReview(answer);
      finishedReviewsRef.current.set(id, res);
      updateOpen(id, (cur) => ({
        ...cur,
        essay: { ...cur.essay, is_reviewed: true, review: res },
        review: res,
        suggestions: res.suggestions,
      }));
      setReviewRun(null);
      await refreshLists();

      confetti({ particleCount: 80, spread: 70, origin: { y: 0.7 } });
      showToast(res.metrics ? `첨삭 완료 · 100단어당 오류 ${res.metrics.errors_per_100.toFixed(1)}` : '첨삭 완료');
    } catch (e: any) {
      // A failed review is not saved: the essay shows again what it had before. Only when the connection broke
      // at the very end can the server have a new review, so its review (never its text) is read once more.
      setReviewRun(null);
      try {
        const stored = await storedReview(await api.getEssay(id));
        const { review } = stored;
        updateOpen(id, (cur) => ({ ...cur, essay: { ...cur.essay, is_reviewed: !!review, review }, ...stored }));
      } catch {
        // keep whatever is on screen
      }
      alert(`첨삭 처리 중 오류가 발생했습니다: ${e.message}`);
    }
  };

  // One new essay or rewrite per click, however long the server takes.
  const startingRef = useRef(false);
  const [isStarting, setIsStarting] = useState(false);
  const startOnce = async (start: () => Promise<void>) => {
    if (startingRef.current) return;
    startingRef.current = true;
    setIsStarting(true);
    try {
      await start();
    } finally {
      startingRef.current = false;
      setIsStarting(false);
    }
  };

  const handleStartEssay = (topic: Topic | null, customPrompt?: string) => startOnce(async () => {
    try {
      const essay = topic
        ? await api.createEssay({ prompt: topic.prompt, essay_type: topic.type, category: topic.category, topic_id: topic.id })
        : await api.createEssay({ prompt: customPrompt || '', essay_type: 'free', category: 'free' });
      await refreshLists();
      await openEssay(essay.id);
    } catch (e: any) {
      alert(`에세이를 만들지 못했습니다: ${e.message}`);
    }
  });

  const handleRevise = () => startOnce(async () => {
    if (!currentEssay) return;
    try {
      // The server copies its own text, so the last edits have to be there first.
      if (!(await saver.flush(currentEssay.id))) throw new Error('마지막에 쓴 내용을 아직 저장하지 못했습니다. 저장된 뒤 다시 눌러주세요.');
      const revised = await api.reviseEssay(currentEssay.id);
      await refreshLists();
      await openEssay(revised.id);
      showToast('같은 주제로 고쳐 쓰기를 시작합니다. 이전 첨삭은 그대로 남아 있습니다.');
    } catch (e: any) {
      alert(`고쳐 쓰기를 시작하지 못했습니다: ${e.message}`);
    }
  });

  const handleDeleteEssay = async (id: string) => {
    try {
      await api.deleteEssay(id);
      saver.forget(id);
      const list = await refreshLists();
      if (currentEssay?.id === id) {
        if (list.length > 0) await openEssay(list[0].id);
        else {
          setOpen(null);
          setActiveView('topic');
        }
      }
      showToast('에세이가 삭제되었습니다.');
    } catch (e: any) {
      alert(`삭제 오류: ${e.message}`);
    }
  };

  const handleToggleComplete = async (id?: string) => {
    const targetId = id || currentEssay?.id;
    if (!targetId) return;
    try {
      const updated = await api.toggleEssayComplete(targetId);
      updateOpen(targetId, (cur) => ({ ...cur, essay: { ...cur.essay, is_completed: updated.is_completed } }));
      setEssays((prev) => prev.map((e) => (e.id === targetId ? { ...e, is_completed: updated.is_completed } : e)));
      showToast(updated.is_completed ? '학습 완료로 표시되었습니다.' : '학습 완료가 해제되었습니다.');
    } catch (e: any) {
      showToast(`완료 상태 변경 실패: ${e.message}`);
    }
  };

  const handleSelectDate = (date: string) => {
    const onDate = essays.find((e) => e.date === date);
    if (onDate) openEssay(onDate.id);
    else showToast(`${date}에 쓴 에세이가 없습니다.`);
  };

  const handleOpenAnkiModal = (cardType: CardType, text: string, context?: string) => {
    setAnkiModal({ isOpen: true, cardType, text, context });
  };

  const previousErrors = currentEssay?.revision_of
    ? essays.find((e) => e.id === currentEssay.revision_of)?.metrics?.errors_per_100 ?? null
    : null;

  return (
    <div className="min-h-screen bg-ss-bg text-ss-fg flex flex-col font-sans transition-colors duration-150">
      {/* Toast Alert */}
      {toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-16 right-8 z-50 bg-ss-fg text-ss-surface border border-ss-border text-xs font-semibold px-4 py-2.5 rounded-lg shadow-sm flex items-center space-x-2"
        >
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{toastMessage}</span>
        </div>
      )}

      <Header
        ankiStatus={ankiStatus}
        onRefreshAnki={refreshAnki}
        saveState={saveState}
        onRetrySave={() => saver.retryNow()}
        onNewEssay={() => setActiveView('topic')}
        activeView={activeView}
        onViewChange={(v) => setActiveView(v === 'editor' && !currentEssay ? 'topic' : v)}
        streak={streak}
        themePref={themePref}
        isDarkMode={isDarkMode}
        onCycleTheme={cycleTheme}
        isCompleted={currentEssay?.is_completed ?? false}
        onToggleComplete={currentEssay ? () => handleToggleComplete() : undefined}
      />

      <div className="flex-1 flex overflow-hidden">
        <Sidebar
          essays={essays}
          currentEssayId={currentEssay?.id ?? null}
          onSelectEssay={openEssay}
          onDeleteEssay={handleDeleteEssay}
          onToggleComplete={handleToggleComplete}
          streak={streak}
        />

        {activeView === 'topic' && <TopicPicker onStart={handleStartEssay} isStarting={isStarting} />}

        {activeView === 'editor' && currentEssay && (
          <GrammarlyEditor
            key={currentEssay.id}
            essay={currentEssay}
            onPromptChange={handlePromptChange}
            onDateChange={handleDateChange}
            writingSeconds={writingSecondsRef.current.get(currentEssay.id) ?? 0}
            onWritingSeconds={handleWritingSeconds}
            onRevise={handleRevise}
            isStarting={isStarting}
            previousErrors={previousErrors}
            content={content}
            onContentChange={handleContentChange}
            onReview={handleReview}
            isReviewing={!!ownRun}
            reviewBlocked={!!reviewRun && !ownRun}
            pendingParts={pendingParts}
            reviewResult={reviewResult}
            suggestions={suggestions}
            onOpenAnkiModal={handleOpenAnkiModal}
            onOpenGrammarModal={setGrammarDraft}
            onShowToast={showToast}
            ankiConnected={!!ankiStatus?.connected}
            registeredFixIds={registeredFixIds}
            onGrammarRegistered={markGrammarRegistered}
            onSentencePairsLoaded={(loadedEssayId, pairs) => {
              updateOpen(loadedEssayId, (cur) => (
                cur.review ? { ...cur, review: { ...cur.review, sentence_pairs: pairs } } : cur
              ));
            }}
          />
        )}

        {activeView === 'calendar' && (
          <EssayCalendar
            stats={stats}
            onSelectDate={handleSelectDate}
            currentDate={currentEssay?.date ?? ''}
          />
        )}

        {activeView === 'stats' && (
          <StatsDashboard stats={stats} onOpenAnkiModal={handleOpenAnkiModal} />
        )}
      </div>

      <GrammarCardModal
        draft={grammarDraft}
        onClose={() => setGrammarDraft(null)}
        ankiStatus={ankiStatus}
        onCardAdded={showToast}
        essayId={currentEssay?.id}
        onRegistered={(fixId) => markGrammarRegistered([fixId])}
      />

      {/* Anki Card Preview & Edit Modal */}
      <AnkiCardModal
        isOpen={ankiModal.isOpen}
        onClose={() => setAnkiModal((prev) => ({ ...prev, isOpen: false }))}
        cardType={ankiModal.cardType}
        initialText={ankiModal.text}
        context={ankiModal.context}
        ankiStatus={ankiStatus}
        onCardAdded={(msg) => {
          showToast(msg);
          refreshLists();
        }}
      />
    </div>
  );
}

/** An essay's stored review and its corrections, with the positions JavaScript uses. */
async function storedReview(essay: Essay): Promise<{ review: ReviewResponse | null; suggestions: SuggestionItem[] }> {
  if (!essay.review) return { review: null, suggestions: NO_SUGGESTIONS };
  const saved = await api.getEssaySuggestions(essay.id);
  return { review: localReview(essay.review), suggestions: withStringOffsets(essay.review.original_text, saved || []) };
}

function localReview(review: ReviewResponse): ReviewResponse {
  return { ...review, suggestions: withStringOffsets(review.original_text, review.suggestions || []) };
}

const NO_SUGGESTIONS: SuggestionItem[] = [];
const NO_PARTS: ReviewPart[] = [];

function emptyReview(essayId: string, content: string): ReviewResponse {
  return {
    essay_id: essayId,
    original_text: content,
    corrected_text: content,
    upgraded_text: '',
    overall_feedback: '',
    metrics: null,
    argument: { thesis: '', strongest_point: '', weakest_point: '', missing_counterargument: '', paragraph_comments: [] },
    revision_focus: [],
    recurring_patterns: [],
    suggestions: [],
    sentence_pairs: [],
    key_expressions: [],
  };
}

function mergeReviewPart(review: ReviewResponse, part: ReviewPart, data: any): ReviewResponse {
  switch (part) {
    case 'feedback':
    case 'corrections':
      return { ...review, ...data };
    default:
      return review;
  }
}

export default App;
