import React from 'react';
import { SuggestionItem, CardType } from '../../types/essay';
import { BookmarkPlus, Check, Lightbulb } from 'lucide-react';

interface SuggestionCardProps {
  suggestion: SuggestionItem;
  isActive: boolean;
  onSelect: () => void;
  /** The learner's whole sentence with this fix applied (sentence cards must be complete sentences). */
  sentenceForCard: string;
  onOpenAnkiModal: (cardType: CardType, text: string, context?: string) => void;
  /** Set for grammar fixes: opens the grammar (multiple-choice) card form. */
  onOpenGrammarCard?: () => void;
  /** This fix already has a grammar card in Anki. */
  grammarRegistered?: boolean;
}

export const SuggestionCard: React.FC<SuggestionCardProps> = ({
  suggestion,
  isActive,
  onSelect,
  sentenceForCard,
  onOpenAnkiModal,
  onOpenGrammarCard,
  grammarRegistered,
}) => {
  const getCategoryBadge = () => {
    if (suggestion.tier === 'accuracy') {
      return {
        bg: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60',
        label: '필수 교정',
        dot: 'bg-rose-500',
      };
    }
    if (suggestion.tier === 'idiom') {
      return {
        bg: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
        label: '원어민 표현',
        dot: 'bg-amber-500',
      };
    }
    if (suggestion.tier === 'style') {
      return {
        bg: 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60',
        label: '스타일 팁',
        dot: 'bg-sky-500',
      };
    }

    switch (suggestion.category) {
      case 'Grammar':
      case 'Spelling':
        return {
          bg: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/60',
          label: '필수 교정',
          dot: 'bg-rose-500',
        };
      case 'Vocabulary':
      case 'Natural Expression':
        return {
          bg: 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/60',
          label: '원어민 표현',
          dot: 'bg-amber-500',
        };
      default:
        return {
          bg: 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800/60',
          label: '스타일 팁',
          dot: 'bg-sky-500',
        };
    }
  };

  const badge = getCategoryBadge();

  const getCardStyle = () => {
    if (!isActive) {
      return 'bg-ss-surface hover:bg-ss-surface border-ss-border hover:border-ss-muted';
    }

    const tier = suggestion.tier || 'accuracy';
    if (tier === 'accuracy') {
      return 'bg-rose-50/40 dark:bg-rose-950/25 border-rose-400 dark:border-rose-500/80 shadow-sm ring-2 ring-rose-400/30 dark:ring-rose-500/40';
    }
    if (tier === 'idiom') {
      return 'bg-amber-50/40 dark:bg-amber-950/25 border-amber-400 dark:border-amber-500/80 shadow-sm ring-2 ring-amber-400/30 dark:ring-amber-500/40';
    }
    return 'bg-sky-50/40 dark:bg-sky-950/25 border-sky-400 dark:border-sky-500/80 shadow-sm ring-2 ring-sky-400/30 dark:ring-sky-500/40';
  };

  return (
    <div
      onClick={onSelect}
      className={`p-3.5 rounded-lg border transition-colors duration-150 cursor-pointer ${getCardStyle()}`}
    >
      {/* Category Header */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center space-x-1.5">
          <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-semibold border ${badge.bg}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${badge.dot} mr-1.5`}></span>
            {badge.label}
          </span>
          {suggestion.subcategory && (
            <span className="text-[11px] text-ss-muted font-medium">
              {suggestion.subcategory}
            </span>
          )}
        </div>
      </div>

      {/* Before & After Phrasing */}
      <div className="bg-ss-bg border border-ss-border-subtle rounded-md p-2.5 mb-2.5 space-y-1.5 text-xs">
        <div className="flex items-center space-x-2 text-ss-muted">
          <span className="text-[10px] uppercase font-bold text-ss-muted w-10 shrink-0">원문</span>
          <span className="line-through decoration-rose-400 decoration-1 text-ss-muted font-serif">
            {suggestion.original_phrase}
          </span>
        </div>
        <div className="flex items-center space-x-2 text-ss-success font-semibold">
          <span className="text-[10px] uppercase font-bold text-ss-success w-10 shrink-0">추천</span>
          <span className="text-ss-success font-serif bg-ss-success-soft px-1.5 py-0.5 rounded">
            {suggestion.suggested_phrase}
          </span>
        </div>
      </div>

      {/* Korean Explanation */}
      <div className="flex items-start space-x-2 text-xs text-ss-fg leading-relaxed mb-3 bg-ss-bg p-2.5 rounded-md border border-ss-border-subtle font-sans">
        <Lightbulb className="w-3.5 h-3.5 text-ss-muted shrink-0 mt-0.5" />
        <span>{suggestion.explanation}</span>
      </div>

      {/* Action Buttons */}
      <div className="flex items-center justify-between pt-2 border-t border-ss-border-subtle">
        {/* Anki Export Actions */}
        <div className="flex items-center space-x-1 flex-wrap gap-y-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenAnkiModal('sentence', sentenceForCard, suggestion.explanation);
            }}
            className="flex items-center space-x-1 text-[11px] text-ss-muted hover:text-ss-fg hover:bg-ss-hover px-2 py-1 rounded transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
            title={`교정된 문장을 Anki 문장 덱에 추가: ${sentenceForCard}`}
          >
            <BookmarkPlus className="w-3 h-3 text-ss-primary shrink-0" />
            <span>문장 Anki</span>
          </button>
          
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenAnkiModal('vocab', suggestion.suggested_phrase, suggestion.explanation);
            }}
            className="flex items-center space-x-1 text-[11px] text-ss-muted hover:text-ss-fg hover:bg-ss-hover px-2 py-1 rounded transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
            title="이 표현을 Anki 단어 덱에 추가"
          >
            <BookmarkPlus className="w-3 h-3 text-ss-success shrink-0" />
            <span>단어 Anki</span>
          </button>

          {onOpenGrammarCard && grammarRegistered && (
            <span
              className="flex items-center space-x-1 text-[11px] text-ss-success px-2 py-1"
              title="이미 Anki 문법 카드로 등록되어 있습니다"
            >
              <Check className="w-3 h-3 shrink-0" />
              <span>문법 등록됨</span>
            </span>
          )}
          {onOpenGrammarCard && !grammarRegistered && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenGrammarCard();
              }}
              className="flex items-center space-x-1 text-[11px] text-ss-muted hover:text-ss-accent hover:bg-ss-accent-soft px-2 py-1 rounded transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
              title="빈칸 객관식 문법 카드로 추가 (내가 쓴 형태가 오답 보기)"
            >
              <BookmarkPlus className="w-3 h-3 text-ss-accent shrink-0" />
              <span>문법 Anki</span>
            </button>
          )}
        </div>

      </div>
    </div>
  );
};
