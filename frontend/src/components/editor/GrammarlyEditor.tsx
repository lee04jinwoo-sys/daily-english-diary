import React, { useState, useRef, useEffect } from 'react';
import { SuggestionItem, ReviewResponse, CardType, Essay, SentencePair, ReviewPart, REVIEW_PARTS } from '../../types/essay';
import { SuggestionCard } from './SuggestionCard';
import { CompareTabs } from './CompareTabs';
import { SentenceStudyView } from './SentenceStudyView';
import { WordPopover } from '../common/WordPopover';
import { EssayPromptHeader } from './EssayPromptHeader';
import { EssayFeedback } from './EssayFeedback';
import { BulkGrammarCardsButton } from '../anki/BulkGrammarCardsButton';
import { useWritingTimer, formatDuration, IDLE_LIMIT_MS } from '../../hooks/useWritingTimer';
import { api } from '../../api/client';
import { GrammarCardDraft, correctedSentence, grammarDraft, isGrammarFix } from '../../utils/cardText';
import { trimWord } from '../../utils/words';
import { PairsState, shouldPrefetchSentencePairs } from '../../utils/sentencePairs';
import { 
  Sparkles, 
  BookOpen, 
  CheckCircle, 
  BookmarkPlus, 
  PenLine, 
  Eye, 
  Copy, 
  Check,
  Loader2,
  Timer,
  Pause
} from 'lucide-react';

interface GrammarlyEditorProps {
  essay: Essay;
  onPromptChange: (prompt: string) => void;
  onDateChange: (date: string) => void;
  writingSeconds: number; // where this window's timer for the essay stands; can be ahead of the server
  onWritingSeconds: (essayId: string, seconds: number) => void;
  onRevise: () => void;
  isStarting: boolean; // a new essay or rewrite is being created
  previousErrors?: number | null; // accuracy errors per 100 words of the essay this rewrites
  content: string;
  onContentChange: (content: string) => void;
  onReview: () => void;
  isReviewing: boolean; // this essay's review is running
  reviewBlocked: boolean; // another essay's review is running
  pendingParts: ReviewPart[];
  reviewResult: ReviewResponse | null;
  suggestions: SuggestionItem[];
  onOpenAnkiModal: (cardType: CardType, text: string, context?: string) => void;
  onOpenGrammarModal: (draft: GrammarCardDraft) => void;
  onShowToast: (msg: string) => void;
  ankiConnected: boolean;
  registeredFixIds: ReadonlySet<string>;
  onGrammarRegistered: (fixIds: string[]) => void;
  onSentencePairsLoaded?: (essayId: string, pairs: SentencePair[]) => void;
}

export const GrammarlyEditor: React.FC<GrammarlyEditorProps> = ({
  essay,
  onPromptChange,
  onDateChange,
  writingSeconds,
  onWritingSeconds,
  onRevise,
  isStarting,
  previousErrors,
  content,
  onContentChange,
  onReview,
  isReviewing,
  reviewBlocked,
  pendingParts,
  reviewResult,
  suggestions,
  onOpenAnkiModal,
  onOpenGrammarModal,
  onShowToast,
  ankiConnected,
  registeredFixIds,
  onGrammarRegistered,
  onSentencePairsLoaded,
}) => {
  const essayId = essay.id;
  const timer = useWritingTimer(essay.id, essay.writing_seconds, Math.max(essay.writing_seconds, writingSeconds), onWritingSeconds);

  const [activeSuggestionId, setActiveSuggestionId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'editor' | 'sentence' | 'native'>('editor');
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;
  const onSentencePairsLoadedRef = useRef(onSentencePairsLoaded);
  onSentencePairsLoadedRef.current = onSentencePairsLoaded;

  // Sentence pairs are prefetched in the background as soon as a review is ready.
  const [lazyPairs, setLazyPairs] = useState<SentencePair[] | null>(null);
  const [pairsState, setPairsState] = useState<PairsState>('idle');
  const pairsRequestSeqRef = useRef(0);
  const storedPairs = reviewResult?.sentence_pairs || [];
  const sentencePairs = storedPairs.length > 0 ? storedPairs : lazyPairs || [];

  useEffect(() => {
    return () => {
      pairsRequestSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    pairsRequestSeqRef.current += 1;
    setLazyPairs(null);
    setPairsState('idle');
  }, [reviewResult]);

  useEffect(() => {
    // During a review nothing is saved yet, so there is nothing to build pairs from.
    if (
      !shouldPrefetchSentencePairs({
        hasReview: Boolean(reviewResult),
        isReviewing,
        storedCount: storedPairs.length,
        hasLazyPairs: Boolean(lazyPairs),
        pairsState,
      })
    ) {
      return;
    }
    const seq = ++pairsRequestSeqRef.current;
    setPairsState('loading');
    api.getSentencePairs(essay.id)
      .then((pairs) => {
        if (pairsRequestSeqRef.current !== seq) return;
        setLazyPairs(pairs);
        setPairsState('idle');
        if (pairs.length > 0) onSentencePairsLoadedRef.current?.(essay.id, pairs);
      })
      .catch((e) => {
        if (pairsRequestSeqRef.current !== seq) return;
        setPairsState('error');
        if (activeTabRef.current === 'sentence') {
          onShowToast(`문장별 대조를 만들지 못했습니다: ${e.message}`);
        }
      });
  }, [reviewResult, isReviewing, storedPairs.length, lazyPairs, pairsState, essay.id, onShowToast]);
  const [isEditMode, setIsEditMode] = useState<boolean>(true);
  const [copied, setCopied] = useState<string | null>(null);
  const [savingVocabIndex, setSavingVocabIndex] = useState<number | null>(null);
  // Expressions that are in Anki, by their text: another review brings other expressions at the same places.
  const [savedVocab, setSavedVocab] = useState<ReadonlySet<string>>(new Set());
  const isVocabSaved = (expression: string) =>
    savedVocab.has(expression.toLowerCase()) || savedVocab.has(normalizeVocabPlaceholder(expression).toLowerCase());

  // Word Popover State for Tab 3
  const [popoverState, setPopoverState] = useState<{
    word: string;
    context: string;
    position: { x: number; y: number } | null;
  }>({
    word: '',
    context: '',
    position: null,
  });

  const suggestionListRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
  const mustFixPer100 = (() => {
    if (!reviewResult) return '0';
    const words = reviewResult.original_text.trim().split(/\s+/).filter(Boolean).length || 1;
    const mustFix = (reviewResult.suggestions || []).filter((s) => (s.tier || 'accuracy') === 'accuracy').length;
    return ((mustFix / words) * 100).toFixed(1);
  })();

  // Cross-check Key Expressions against Anki
  useEffect(() => {
    if (!reviewResult?.key_expressions || reviewResult.key_expressions.length === 0) return;
    const words = reviewResult.key_expressions.map((k) => normalizeVocabPlaceholder(k.expression));
    api.checkExistingCards({ sentences: [], words })
      .then((res) => {
        if (res.existing_words && res.existing_words.length > 0) {
          setSavedVocab((prev) => new Set([...prev, ...res.existing_words.map((w) => w.toLowerCase())]));
        }
      })
      .catch(() => {});
  }, [reviewResult?.key_expressions, essayId]);

  const handleCopy = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(null), 2000);
  };

  // Prevent macOS double space turning into period
  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === ' ' && textareaRef.current) {
      const { selectionStart: selStart, selectionEnd } = textareaRef.current;
      // With a selection the space replaces it, as in any text field.
      if (selStart === selectionEnd && selStart > 0 && content[selStart - 1] === ' ') {
        e.preventDefault();
        timer.markActivity();
        const newContent = content.slice(0, selStart) + ' ' + content.slice(selStart);
        onContentChange(newContent);
        setTimeout(() => {
          if (textareaRef.current) {
            textareaRef.current.selectionStart = selStart + 1;
            textareaRef.current.selectionEnd = selStart + 1;
          }
        }, 0);
      }
    }
  };

  const normalizeVocabPlaceholder = (word: string): string => {
    if (!word) return '';
    if (/^\s*(doing|someone|somebody|something)\s*$/i.test(word)) return word.trim(); // the word itself, not a slot (same rule as the server)
    let res = word
      .replace(/~\s*-?ing\b/gi, 'V-ing')
      .replace(/~\s*동사원형\b/gi, 'V')
      .replace(/~\s*원형\b/gi, 'V')
      .replace(/\bdoing\s+(something|sth)\b/gi, 'V-ing')
      .replace(/\bdoing\b/gi, 'V-ing')
      .replace(/~\b/g, 'A');

    const placeholders = ['A', 'B', 'C'];
    let placeholderIdx = 0;
    res = res.replace(/\b(someone|somebody|sb|sbd|something|sth)\b/gi, () => {
      if (placeholderIdx < placeholders.length) {
        return placeholders[placeholderIdx++];
      }
      return 'A';
    });
    return res.trim();
  };

  const handleDirectAddVocab = async (k: any, idx: number) => {
    setSavingVocabIndex(idx);
    const normalizedWord = normalizeVocabPlaceholder(k.expression);
    const isAlreadySaved = isVocabSaved(k.expression);

    try {
      if (isAlreadySaved) {
        onShowToast(`'${normalizedWord}'은(는) 이미 Anki에 있습니다.`);
      } else {
        // Add to Anki
        const res = await api.addVocabCard({
          word: normalizedWord,
          meaning: k.meaning,
          pos: k.pos || 'idiom',
          synonyms: k.synonyms || '',
          example: k.example || '',
          explanation: k.explanation || '',
        });
        if (res.success) {
          setSavedVocab((prev) => new Set(prev).add(normalizedWord.toLowerCase()));
          onShowToast(res.duplicate ? '이미 Anki에 등록된 표현입니다.' : `'${normalizedWord}' Anki 단어 카드가 저장되었습니다.`);
        } else {
          onShowToast('서버 Anki에 연결되어 있지 않습니다 (상단 Anki 상태 확인)');
        }
      }
    } catch (e: any) {
      onShowToast(`Anki 처리 실패: ${e.message}`);
    } finally {
      setSavingVocabIndex(null);
    }
  };

  const handleWordClickNative = (word: string, context: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const clean = trimWord(word);
    if (!clean || clean.length < 2) return;
    setPopoverState({
      word: clean,
      context,
      position: { x: e.clientX, y: e.clientY },
    });
  };

  const renderInteractiveNativeText = (text: string) => {
    if (!text) return null;
    const tokens = text.split(/(\s+)/);
    return (
      <span>
        {tokens.map((token, idx) => {
          if (/^\s+$/.test(token)) {
            return token;
          }
          const clean = trimWord(token);
          return (
            <span
              key={idx}
              onClick={(e) => handleWordClickNative(clean, text, e)}
              className="hover:bg-ss-accent-soft hover:text-ss-accent rounded-xs cursor-pointer transition-colors duration-150"
              title="단어 사전 & Anki 등록"
            >
              {token}
            </span>
          );
        })}
      </span>
    );
  };

  // Auto-resize textarea height to fit content
  useEffect(() => {
    if (isEditMode && textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = `${Math.max(280, textareaRef.current.scrollHeight)}px`;
    }
  }, [content, isEditMode]);

  // When a new review arrives, switch to review mode to show clean highlights. A review is recognised by its
  // text and corrections: sentence pairs that load later belong to the same review and must not close the
  // editor. Nor may a review close it over text that was changed while the review was running.
  const waitingForCorrections = pendingParts.includes('corrections');
  const reviewKey = reviewResult ? JSON.stringify([reviewResult.original_text, suggestions.map((s) => s.id)]) : '';
  const isFirstReviewRef = useRef(true);
  useEffect(() => {
    const isFirst = isFirstReviewRef.current;
    isFirstReviewRef.current = false;
    if (waitingForCorrections) return;
    if (!isFirst && reviewResult && content !== reviewResult.original_text) return;
    setIsEditMode(!(reviewResult && suggestions.length > 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewKey, waitingForCorrections]);

  // Filtered suggestions for side panel (strictly matching current content)
  // Corrections are a record of what was wrong: they are never applied to the text or hidden.
  // Highlights appear only where the original phrase is still in the text.
  const pendingSuggestions = suggestions.filter((s) => content.includes(s.original_phrase));

  // The learner's whole sentence (as reviewed) with one fix applied, for sentence cards.
  const sentenceForCard = (sg: SuggestionItem): string => correctedSentence(reviewResult?.original_text || '', sg);

  // Render Clean Interactive Document with Grammarly Highlights
  const renderInteractiveDocument = () => {
    if (!content.trim()) {
      return (
        <div 
          onClick={() => setIsEditMode(true)}
          className="text-ss-muted font-serif italic py-10 cursor-text"
        >
          아직 작성한 내용이 없습니다. 클릭하여 에세이를 써보세요.
        </div>
      );
    }

    if (pendingSuggestions.length === 0) {
      return (
        <div className="font-serif text-base text-ss-fg leading-7 whitespace-pre-wrap">
          {content}
        </div>
      );
    }

    // Sort valid suggestions - STRICT VERIFICATION OF CONTENT SLICE!
    const validSuggestions = pendingSuggestions
      .filter((s) => (
        s.start_idx >= 0 &&
        s.end_idx > s.start_idx &&
        s.end_idx <= content.length &&
        content.slice(s.start_idx, s.end_idx) === s.original_phrase
      ))
      .sort((a, b) => a.start_idx - b.start_idx);

    if (validSuggestions.length === 0) {
      return (
        <div className="font-serif text-base text-ss-fg leading-7 whitespace-pre-wrap">
          {content}
        </div>
      );
    }

    const elements: React.ReactNode[] = [];
    let lastIndex = 0;

    validSuggestions.forEach((s) => {
      if (s.start_idx < lastIndex) return;

      if (s.start_idx > lastIndex) {
        elements.push(
          <span key={`text-${lastIndex}`}>
            {content.slice(lastIndex, s.start_idx)}
          </span>
        );
      }

      const isSelected = activeSuggestionId === s.id;
      const tier = s.tier || (
        s.category?.toLowerCase().startsWith('spell') || s.category?.toLowerCase().startsWith('gramm')
          ? 'accuracy'
          : s.category?.toLowerCase().includes('vocab') || s.category?.toLowerCase().includes('natural') || s.category?.toLowerCase().includes('idiom')
          ? 'idiom'
          : 'style'
      );

      let highlightClass = 'highlight-accuracy';
      let activeRingClass = 'ring-2 ring-rose-500/80 ring-offset-1 ring-offset-ss-surface bg-rose-100/70 dark:bg-rose-950/70';

      if (tier === 'idiom') {
        highlightClass = 'highlight-idiom';
        activeRingClass = 'ring-2 ring-amber-500/80 ring-offset-1 ring-offset-ss-surface bg-amber-100/70 dark:bg-amber-950/70';
      } else if (tier === 'style') {
        highlightClass = 'highlight-style';
        activeRingClass = 'ring-2 ring-sky-500/80 ring-offset-1 ring-offset-ss-surface bg-sky-100/70 dark:bg-sky-950/70';
      }

      elements.push(
        <span
          key={`highlight-${s.id}`}
          id={`highlight-${s.id}`}
          onClick={(e) => {
            e.stopPropagation();
            setActiveSuggestionId(s.id);
            const cardEl = document.getElementById(`suggestion-card-${s.id}`);
            if (cardEl) {
              cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
          }}
          className={`${highlightClass} ${isSelected ? `${activeRingClass} font-semibold` : ''} inline cursor-pointer`}
          title={`[${tier === 'accuracy' ? '필수 교정' : tier === 'idiom' ? '원어민 표현' : '스타일 팁'}] ${s.suggested_phrase} - ${s.explanation}`}
        >
          {content.slice(s.start_idx, s.end_idx)}
        </span>
      );

      lastIndex = s.end_idx;
    });

    if (lastIndex < content.length) {
      elements.push(
        <span key={`text-end`}>
          {content.slice(lastIndex)}
        </span>
      );
    }

    return (
      <div className="font-serif text-base text-ss-fg leading-7 whitespace-pre-wrap select-text">
        {elements}
      </div>
    );
  };

  return (
    <div className="flex-1 flex flex-col h-[calc(100vh-3.5rem)] overflow-hidden transition-colors duration-150">
      {/* Editor Top Bar: Tabs & Stats & Review Action - SOLID FLEX NO-WRAP */}
      <div className="h-14 px-6 bg-ss-surface border-b border-ss-border-subtle flex items-center justify-between transition-colors duration-150 shrink-0 z-10">
        <CompareTabs
          activeTab={activeTab}
          onTabChange={setActiveTab}
        />

        <div className="flex items-center space-x-3 shrink-0">
          <span
            className={`h-8 flex items-center space-x-1.5 text-xs font-medium tabular-nums whitespace-nowrap px-2.5 rounded-md border ${
              timer.isRunning
                ? 'text-ss-accent bg-ss-accent-soft border-ss-accent-border'
                : 'text-ss-muted bg-transparent border-transparent'
            }`}
            title={`타자를 치는 동안만 잽니다. ${IDLE_LIMIT_MS / 60000}분 동안 입력이 없으면 멈추고, 다시 치면 이어서 잽니다.`}
          >
            {timer.isRunning ? <Timer className="w-3.5 h-3.5 shrink-0" /> : <Pause className="w-3.5 h-3.5 shrink-0" />}
            <span>{formatDuration(timer.seconds)}</span>
            {!timer.isRunning && (
              <span className="font-sans">
                {timer.hasStarted ? '멈춤' : wordCount > 0 ? '기록 없음 · 입력하면 시작' : '입력하면 시작'}
              </span>
            )}
          </span>
          <span className="text-xs text-ss-muted font-medium font-sans tabular-nums whitespace-nowrap">
            {wordCount} words
          </span>

          {reviewResult && (
            <button
              type="button"
              onClick={() => {
                setActiveTab('editor');
                setTimeout(() => document.getElementById('essay-feedback')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
              }}
              className="h-8 flex items-center space-x-1.5 px-2.5 bg-ss-success-soft border border-ss-success-border text-ss-success hover:bg-ss-hover rounded-md text-xs font-semibold transition-colors duration-150 whitespace-nowrap tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
              title="첨삭 당시 기준, 100단어당 필수 교정(명백한 오류) 수. 클릭하면 피드백으로 이동합니다."
            >
              <Sparkles className="w-3.5 h-3.5 text-ss-success shrink-0" />
              <span>필수 교정 {mustFixPer100} / 100단어</span>
              <span className="opacity-75">· 피드백 보기 ↓</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setIsEditMode(false);
              onReview();
            }}
            disabled={isReviewing || reviewBlocked || !content.trim()}
            className="h-8 flex items-center space-x-1.5 px-3.5 bg-ss-primary hover:bg-ss-primary-hover text-ss-primary-fg text-xs font-semibold rounded-md transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus focus-visible:ring-offset-1 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <Sparkles className={`w-3.5 h-3.5 shrink-0 ${isReviewing ? 'animate-spin' : ''}`} />
            <span>
              {isReviewing ? `AI 첨삭 중... (${REVIEW_PARTS.length - pendingParts.length}/${REVIEW_PARTS.length})` : reviewBlocked ? '다른 에세이 첨삭 중...' : 'AI 첨삭 받기'}
            </span>
          </button>
        </div>
      </div>

      {/* 1. Tab: Editor & Grammarly Suggestions */}
      {activeTab === 'editor' && (
        <div className="flex-1 flex overflow-hidden">
          {/* Left: Scrollable Paper Page Container */}
          <div className="flex-1 overflow-y-auto px-8 py-6 max-w-3xl mx-auto w-full space-y-5 pb-20">
            <EssayPromptHeader essay={essay} onPromptChange={onPromptChange} onDateChange={onDateChange} previousErrors={previousErrors} />

            {/* Editor Canvas Box */}
            <div className="w-full bg-ss-surface rounded-lg border border-ss-border p-6 flex flex-col transition-colors duration-150">
              {/* Header inside canvas: Mode indicator and Toggle */}
              <div className="flex items-center justify-between pb-3 mb-4 border-b border-ss-border-subtle">
                <div className="text-xs font-medium text-ss-muted flex items-center space-x-1.5">
                  {isEditMode ? (
                    <>
                      <PenLine className="w-3.5 h-3.5 text-ss-primary shrink-0" />
                      <span>직접 작성/수정 모드</span>
                    </>
                  ) : (
                    <div className="flex items-center space-x-3 flex-wrap gap-y-1">
                      <div className="flex items-center space-x-1.5">
                        <Eye className="w-3.5 h-3.5 text-ss-primary shrink-0" />
                        <span>
                          인라인 첨삭 하이라이트 뷰 {pendingSuggestions.length > 0 && `(${pendingSuggestions.length}곳)`}
                        </span>
                      </div>
                      {pendingSuggestions.length > 0 && (
                        <div className="hidden sm:flex items-center space-x-2.5 pl-2.5 border-l border-ss-border text-[11px]">
                          <span className="inline-flex items-center space-x-1 text-rose-700 dark:text-rose-300">
                            <span className="w-2 h-2 rounded-full bg-rose-500"></span>
                            <span>필수 교정</span>
                          </span>
                          <span className="inline-flex items-center space-x-1 text-amber-800 dark:text-amber-300">
                            <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                            <span>원어민 표현</span>
                          </span>
                          <span className="inline-flex items-center space-x-1 text-sky-700 dark:text-sky-300">
                            <span className="w-2 h-2 rounded-full bg-sky-500"></span>
                            <span>스타일 팁</span>
                          </span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setIsEditMode((prev) => !prev)}
                  className={`h-8 flex items-center space-x-1.5 px-3 rounded-md text-xs font-semibold transition-colors duration-150 border whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus ${
                    isEditMode
                      ? 'bg-ss-accent-soft text-ss-accent border-ss-accent-border hover:bg-ss-hover'
                      : 'bg-ss-chrome/60 text-ss-fg border-ss-border hover:bg-ss-hover'
                  }`}
                >
                  {isEditMode ? (
                    <>
                      <Eye className="w-3.5 h-3.5 shrink-0" />
                      <span>첨삭 하이라이트 보기</span>
                    </>
                  ) : (
                    <>
                      <PenLine className="w-3.5 h-3.5 shrink-0" />
                      <span>텍스트 직접 편집</span>
                    </>
                  )}
                </button>
              </div>

              {/* Document Text */}
              {isEditMode ? (
                <textarea
                  ref={textareaRef}
                  value={content}
                  aria-label="에세이 본문 편집기"
                  onChange={(e) => {
                    timer.markActivity();
                    onContentChange(e.target.value);
                  }}
                  onKeyDown={handleTextareaKeyDown}
                  spellCheck={true}
                  placeholder="위 질문에 대한 내 입장을 영어로 써보세요. 분량은 자유입니다.&#10;&#10;다 쓰면 상단의 [AI 첨삭 받기]를 눌러 문법 수치, 논증 피드백, 인라인 교정을 받으세요."
                  className="w-full min-h-72 bg-transparent resize-none font-serif text-base text-ss-fg leading-7 placeholder:text-ss-muted placeholder:font-sans selection:bg-ss-warning-soft overflow-hidden rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus/30"
                  autoFocus
                />
              ) : (
                <div 
                  className="w-full min-h-72 cursor-text"
                  onDoubleClick={() => setIsEditMode(true)}
                >
                  {renderInteractiveDocument()}
                </div>
              )}
            </div>

            {/* AI Review Summary / Feedback & Key Expressions */}
            {reviewResult && (
              <div className="space-y-4 pt-2">
                <EssayFeedback review={reviewResult} pendingParts={pendingParts.length === REVIEW_PARTS.length ? [] : pendingParts} onRevise={onRevise} isStarting={isStarting} onOpenAnkiModal={onOpenAnkiModal} onOpenGrammarModal={onOpenGrammarModal} />

                {/* Key Expressions Extracted */}
                {reviewResult.key_expressions && reviewResult.key_expressions.length > 0 && (
                  <div className="bg-ss-surface rounded-lg border border-ss-border p-5">
                    <div className="text-xs font-semibold text-ss-fg flex items-center justify-between mb-3.5">
                      <span className="flex items-center space-x-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-ss-primary shrink-0" />
                        <span>다음 에세이에 쓸 논증 표현 (Key Expressions)</span>
                      </span>
                      <span className="text-[11px] text-ss-muted font-normal">
                        클릭하여 Anki 단어 카드에 등록
                      </span>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {reviewResult.key_expressions.map((k, idx) => (
                        <div
                          key={idx}
                          className="bg-ss-bg border border-ss-border-subtle hover:border-ss-success-border p-3 rounded-md flex items-start justify-between group transition-colors duration-150"
                        >
                          <div className="space-y-1 pr-2">
                            <div className="flex items-center space-x-2 flex-wrap gap-y-1">
                              <span className="text-xs font-semibold text-ss-fg font-serif">
                                {normalizeVocabPlaceholder(k.expression)}
                              </span>
                              {k.pos && (
                                <span className="text-[10px] px-1.5 py-0.5 bg-ss-success-soft border border-ss-success-border text-ss-success rounded font-mono">
                                  {k.pos}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-ss-muted font-sans">
                              {k.meaning}
                            </div>
                            {k.synonyms && (
                              <div className="text-[10px] text-ss-muted">
                                유의어: {k.synonyms}
                              </div>
                            )}
                            {k.example && (
                              <div className="text-[10px] text-ss-muted italic">
                                "{k.example}"
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDirectAddVocab(k, idx)}
                            disabled={savingVocabIndex === idx}
                            aria-label={isVocabSaved(k.expression) ? `${k.expression} 이미 Anki에 있음` : `${k.expression} Anki 단어장에 저장`}
                            className={`p-1.5 rounded-md text-xs font-medium transition-colors duration-150 shrink-0 flex items-center space-x-1 border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus ${
                              isVocabSaved(k.expression)
                                ? 'bg-ss-success-soft text-ss-success border-ss-success-border'
                                : 'bg-ss-surface text-ss-muted hover:text-ss-success hover:bg-ss-success-soft border-ss-border'
                            }`}
                            title={isVocabSaved(k.expression) ? '이미 Anki에 있음' : 'Anki 단어장에 원클릭 저장'}
                          >
                            {savingVocabIndex === idx ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-ss-success" />
                            ) : isVocabSaved(k.expression) ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <BookmarkPlus className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right: Grammarly Suggestions Side Panel with Pending / Applied Tabs */}
          <div 
            ref={suggestionListRef}
            className="w-96 border-l border-ss-border-subtle bg-ss-chrome/35 overflow-y-auto p-4 flex flex-col space-y-3 transition-colors duration-150"
          >
            <div className="pb-2 border-b border-ss-border-subtle">
              <div className="text-xs font-semibold text-ss-fg tabular-nums">교정 기록 ({suggestions.length})</div>
              <div className="text-[11px] text-ss-muted mt-0.5">
                원문은 그대로 남습니다. 고쳐 쓰기에서 직접 다시 써 보세요.
              </div>
              {reviewResult && (
                <BulkGrammarCardsButton
                  originalText={reviewResult.original_text}
                  suggestions={suggestions}
                  patterns={reviewResult.recurring_patterns}
                  essayId={essay.id}
                  registeredFixIds={registeredFixIds}
                  onRegistered={onGrammarRegistered}
                  ankiConnected={ankiConnected}
                  disabled={isReviewing}
                  onShowToast={onShowToast}
                />
              )}
            </div>

            {suggestions.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-ss-muted space-y-2">
                <CheckCircle className="w-8 h-8 text-ss-success opacity-80" />
                <div className="text-xs font-medium text-ss-fg">
                  {pendingParts.includes('corrections')
                    ? '문장별로 교정을 찾고 검증하는 중입니다...'
                    : reviewResult ? '교정할 부분이 없습니다.' : '에세이 작성 후 [AI 첨삭 받기]를 눌러보세요.'}
                </div>
              </div>
            ) : (
              suggestions.map((item) => (
                <div key={item.id} id={`suggestion-card-${item.id}`}>
                  <SuggestionCard
                    suggestion={item}
                    isActive={activeSuggestionId === item.id}
                    onSelect={() => {
                      setActiveSuggestionId(item.id);
                      document.getElementById(`highlight-${item.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }}
                    sentenceForCard={sentenceForCard(item)}
                    onOpenAnkiModal={onOpenAnkiModal}
                    onOpenGrammarCard={isGrammarFix(item) ? () => onOpenGrammarModal(grammarDraft(reviewResult?.original_text || '', suggestions, item)) : undefined}
                    grammarRegistered={!!item.id && registeredFixIds.has(item.id)}
                  />
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* 2. Tab: Sentence Study View (Shadowing Player Style 1:1) */}
      {activeTab === 'sentence' && (
        <div className="flex-1 overflow-y-auto px-10 py-6 max-w-4xl mx-auto w-full">
          {pairsState === 'error' && reviewResult ? (
            <div className="flex flex-col items-center justify-center py-24 space-y-3">
              <div className="text-xs text-ss-danger">문장별 대조를 만들지 못했습니다.</div>
              <button
                type="button"
                onClick={() => setPairsState('idle')}
                className="h-8 px-3 text-xs font-semibold rounded-md border border-ss-border text-ss-fg hover:bg-ss-hover transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
              >
                다시 시도
              </button>
            </div>
          ) : sentencePairs.length === 0 && (isReviewing || (reviewResult && !lazyPairs)) ? (
            <div className="flex flex-col items-center justify-center py-24 text-ss-muted space-y-3">
              <Loader2 className="w-6 h-6 animate-spin" />
              <div className="text-xs">{isReviewing ? '첨삭이 끝나면 문장별 대조를 만듭니다...' : '문장별 대조를 만드는 중입니다 (처음 한 번만)...'}</div>
            </div>
          ) : (
          <SentenceStudyView
            sentencePairs={sentencePairs}
            essayId={essayId}
            onShowToast={onShowToast}
          />
          )}
        </div>
      )}

      {/* 3. Tab: Native Paraphrase Complete Story */}
      {activeTab === 'native' && (
        <div className="flex-1 overflow-y-auto px-10 py-6 max-w-3xl mx-auto w-full pb-20">
          {popoverState.position && (
            <WordPopover
              word={popoverState.word}
              context={popoverState.context}
              position={popoverState.position}
              onClose={() => setPopoverState({ word: '', context: '', position: null })}
              onShowToast={onShowToast}
            />
          )}

          <div className="bg-ss-surface rounded-lg border border-ss-border p-8 space-y-6">
            <div className="flex items-center justify-between pb-4 border-b border-ss-border-subtle">
              <div>
                <h3 className="text-base font-bold text-ss-fg flex items-center space-x-2">
                  <BookOpen className="w-4 h-4 text-ss-accent shrink-0" />
                  <span>C1+ Upgraded Version (같은 논지, 한 단계 위)</span>
                </h3>
                <p className="text-xs text-ss-muted mt-0.5">
                  단어를 클릭하면 팝업 사전이 뜨며, 버튼 클릭 시 Anki로 즉시 저장됩니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => handleCopy(reviewResult?.upgraded_text || '', 'native')}
                className="h-8 flex items-center space-x-1.5 text-xs font-medium text-ss-accent hover:bg-ss-accent-soft border border-ss-accent-border px-3 rounded-md transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
              >
                {copied === 'native' ? <Check className="w-3.5 h-3.5 text-ss-success shrink-0" /> : <Copy className="w-3.5 h-3.5 shrink-0" />}
                <span>{copied === 'native' ? '복사됨' : '본문 복사'}</span>
              </button>
            </div>
            <div className="font-serif text-base text-ss-fg leading-7 whitespace-pre-wrap selection:bg-ss-accent-soft">
              {reviewResult?.upgraded_text
                ? renderInteractiveNativeText(reviewResult.upgraded_text)
                : '아직 업그레이드 버전이 없습니다. [AI 첨삭 받기]를 먼저 실행해주세요.'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
