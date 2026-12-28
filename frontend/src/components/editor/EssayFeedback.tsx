import React from 'react';
import { ReviewResponse, CardType, RecurringPattern, ReviewPart } from '../../types/essay';
import { GrammarCardDraft, cardSentence, grammarDraft, isGrammarFix } from '../../utils/cardText';
import { MessageSquare, Target, RotateCcw, Scale, Repeat, BookmarkPlus, Loader2, Lightbulb } from 'lucide-react';

interface EssayFeedbackProps {
  review: ReviewResponse;
  pendingParts?: ReviewPart[];
  onRevise: () => void;
  isStarting?: boolean; // a new essay or rewrite is being created
  onOpenAnkiModal: (cardType: CardType, text: string, context?: string) => void;
  onOpenGrammarModal: (draft: GrammarCardDraft) => void;
}

const PART_LABELS: Record<ReviewPart, string> = {
  feedback: '총평·내용 피드백',
  corrections: '교정·문법 수치',
};

export const EssayFeedback: React.FC<EssayFeedbackProps> = ({ review, pendingParts = [], onRevise, isStarting = false, onOpenAnkiModal, onOpenGrammarModal }) => {
  const { argument } = review;
  const isPending = (part: ReviewPart) => pendingParts.includes(part);
  const metrics = isPending('corrections') ? null : review.metrics ?? null;
  const patterns = review.recurring_patterns || [];

  // Card front = the learner's own sentence, corrected; null when there is no complete sentence to show.
  const cardTextFor = (p: RecurringPattern): string | null => {
    const pair = (review.sentence_pairs || []).find((sp) => p.examples.some((ex) => sp.original.includes(ex)));
    if (pair?.corrected) return pair.corrected;
    for (const s of review.suggestions || []) {
      if (!p.examples.includes(s.original_phrase)) continue;
      const card = cardSentence(review.original_text, review.suggestions, s);
      if ('sentence' in card) return card.sentence;
    }
    return null;
  };
  // A pattern's grammar card comes from the first grammar fix that corrected one of its examples.
  const grammarFixFor = (p: RecurringPattern) =>
    (review.suggestions || []).find((s) => isGrammarFix(s) && p.examples.some((ex) => ex.includes(s.original_phrase) || s.original_phrase.includes(ex)));
  const argumentRows = [
    { label: '입장(Thesis)', value: argument.thesis },
    { label: '가장 강한 부분', value: argument.strongest_point },
    { label: '가장 약한 논거', value: argument.weakest_point },
    { label: '다뤄야 할 반론', value: argument.missing_counterargument },
  ].filter((r) => r.value);

  return (
    <div id="essay-feedback" className="space-y-4 scroll-mt-4">
      {pendingParts.length > 0 && (
        <div className="flex items-center space-x-2 text-xs text-ss-fg bg-ss-chrome/60 border border-ss-border rounded-md px-3 py-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>아직 오는 중: {pendingParts.map((p) => PART_LABELS[p]).join(' · ')}</span>
        </div>
      )}

      {/* Grammar numbers, counted from the verified corrections */}
      <div className="bg-ss-surface rounded-lg border border-ss-border p-4">
        <div className="flex items-center space-x-1.5 text-xs text-ss-muted mb-3">
          <Scale className="w-3.5 h-3.5 shrink-0" />
          <span>문법 (검증된 교정 기준)</span>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-ss-bg border border-ss-border-subtle rounded-md p-3">
            <div className="text-[11px] text-ss-muted">100단어당 오류</div>
            <div className="text-xl font-bold tabular-nums whitespace-nowrap text-ss-fg mt-1">
              {metrics ? metrics.errors_per_100.toFixed(1) : '…'}
            </div>
            {metrics && (
              <div className="text-[10px] text-ss-muted mt-1 tabular-nums whitespace-nowrap">
                {metrics.accuracy_errors}개 / {metrics.words}단어
              </div>
            )}
          </div>
          <div className="bg-ss-bg border border-ss-border-subtle rounded-md p-3">
            <div className="text-[11px] text-ss-muted">오류 없는 문장</div>
            <div className="text-xl font-bold tabular-nums whitespace-nowrap text-ss-fg mt-1">
              {metrics ? `${metrics.clean_sentence_pct}%` : '…'}
            </div>
            {metrics && (
              <div className="text-[10px] text-ss-muted mt-1 tabular-nums whitespace-nowrap">
                {metrics.clean_sentences} / {metrics.sentences}문장
              </div>
            )}
          </div>
          <div className="bg-ss-bg border border-ss-border-subtle rounded-md p-3">
            <div className="text-[11px] text-ss-muted">어색한 표현</div>
            <div className="text-xl font-bold tabular-nums whitespace-nowrap text-ss-muted mt-1">
              {metrics ? metrics.awkward : '…'}
            </div>
            <div className="text-[10px] text-ss-muted mt-1">참고 (수치에 안 넣음)</div>
          </div>
        </div>
      </div>

      {/* Overall feedback */}
      {review.overall_feedback && (
        <div className="bg-ss-warning-soft border border-ss-warning-border rounded-lg p-5">
          <div className="flex items-center space-x-2 text-xs font-semibold text-ss-warning mb-2">
            <MessageSquare className="w-4 h-4 text-ss-warning shrink-0" />
            <span>총평</span>
          </div>
          <p className="text-xs text-ss-fg leading-relaxed">{review.overall_feedback}</p>
        </div>
      )}

      {/* Recurring patterns */}
      {patterns.length > 0 && (
        <div className="bg-ss-surface rounded-lg border border-ss-danger-border p-5 space-y-3">
          <div className="flex items-center space-x-1.5 text-xs font-semibold text-ss-fg">
            <Repeat className="w-3.5 h-3.5 text-ss-danger shrink-0" />
            <span>반복되는 패턴 (다음 글 체크리스트)</span>
          </div>
          {patterns.map((p, i) => (
            <div key={i} className="bg-ss-danger-soft border border-ss-danger-border rounded-md p-3 space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                <span className="text-xs font-semibold text-ss-fg">{p.pattern}</span>
                <span className="shrink-0 text-[11px] font-bold tabular-nums whitespace-nowrap text-ss-danger">×{p.count}</span>
              </div>
              {p.examples.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {p.examples.map((ex, j) => (
                    <span key={j} className="text-[11px] font-serif line-through text-ss-danger opacity-85">{ex}</span>
                  ))}
                </div>
              )}
              {p.fix && (
                <div className="text-xs font-serif text-ss-success font-semibold">→ {p.fix}</div>
              )}
              <div className="flex items-end justify-between gap-2">
                {p.tip && (
                  <p className="flex items-start space-x-1.5 text-[11px] text-ss-muted leading-relaxed">
                    <Lightbulb className="w-3.5 h-3.5 text-ss-muted shrink-0 mt-0.5" />
                    <span>{p.tip}</span>
                  </p>
                )}
                <div className="shrink-0 flex items-center gap-1">
                {grammarFixFor(p) && (
                  <button
                    type="button"
                    onClick={() => onOpenGrammarModal(grammarDraft(review.original_text, review.suggestions || [], grammarFixFor(p)!))}
                    className="flex items-center space-x-1 text-[11px] font-semibold text-ss-accent hover:bg-ss-accent-soft px-2 py-1 rounded transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
                  >
                    <BookmarkPlus className="w-3.5 h-3.5 shrink-0" />
                    <span>문법 카드</span>
                  </button>
                )}
                {cardTextFor(p) && <button
                  type="button"
                  onClick={() => onOpenAnkiModal('sentence', cardTextFor(p)!, p.tip)}
                  className="shrink-0 flex items-center space-x-1 text-[11px] font-semibold text-ss-primary hover:bg-ss-hover px-2 py-1 rounded transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
                >
                  <BookmarkPlus className="w-3.5 h-3.5 shrink-0" />
                  <span>Anki 카드</span>
                </button>}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Revision focus */}
      <div className="bg-ss-surface border border-ss-border border-l-4 border-l-ss-primary rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center space-x-1.5 text-xs font-semibold text-ss-fg">
            <RotateCcw className="w-3.5 h-3.5 text-ss-primary shrink-0" />
            <span>고쳐 쓸 때 집중할 것</span>
          </div>
          <button
            type="button"
            onClick={onRevise}
            disabled={isStarting}
            className="disabled:opacity-50 h-8 flex items-center space-x-1.5 px-3 bg-ss-primary hover:bg-ss-primary-hover text-ss-primary-fg text-xs font-semibold rounded-md transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
          >
            <RotateCcw className="w-3.5 h-3.5 shrink-0" />
            <span>같은 주제로 고쳐 쓰기</span>
          </button>
        </div>
        {review.revision_focus.length > 0 && (
          <ol className="list-decimal list-inside space-y-1 text-xs text-ss-fg">
            {review.revision_focus.map((f, i) => (
              <li key={i} className="leading-relaxed">{f}</li>
            ))}
          </ol>
        )}
      </div>
      {/* Argument */}
      {(argumentRows.length > 0 || argument.paragraph_comments.length > 0) && (
        <div className="bg-ss-surface rounded-lg border border-ss-border p-5 space-y-3">
          <div className="flex items-center space-x-1.5 text-xs font-semibold text-ss-fg">
            <Target className="w-3.5 h-3.5 text-ss-primary shrink-0" />
            <span>내용 피드백</span>
          </div>
          <dl className="space-y-2.5">
            {argumentRows.map((r) => (
              <div key={r.label} className="text-xs">
                <dt className="font-semibold text-ss-muted text-[11px]">{r.label}</dt>
                <dd className="text-ss-fg leading-relaxed mt-0.5">{r.value}</dd>
              </div>
            ))}
          </dl>
          {argument.paragraph_comments.length > 0 && (
            <div className="pt-2 border-t border-ss-border-subtle space-y-1.5">
              {argument.paragraph_comments.map((c, i) => (
                <div key={i} className="text-xs flex items-start space-x-2">
                  <span className="shrink-0 font-mono text-[10px] px-1.5 py-0.5 rounded bg-ss-chrome text-ss-fg tabular-nums">
                    ¶{c.paragraph}
                  </span>
                  <span className="text-ss-fg leading-relaxed">{c.comment}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
