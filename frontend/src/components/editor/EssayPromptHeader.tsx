import React, { useState } from 'react';
import { Essay, ESSAY_TYPE_LABELS, CATEGORY_LABELS } from '../../types/essay';
import { Calendar, RotateCcw } from 'lucide-react';
import { localDateString } from '../../utils/dates';

interface EssayPromptHeaderProps {
  essay: Essay;
  onPromptChange: (prompt: string) => void;
  onDateChange: (date: string) => void;
  previousErrors?: number | null;
}

export const EssayPromptHeader: React.FC<EssayPromptHeaderProps> = ({ essay, onPromptChange, onDateChange, previousErrors }) => {
  const isFree = essay.essay_type === 'free';
  // The date being entered. While it is typed the field passes through real but wrong days (0002-11-05 on the
  // way to 2026-11-05), so it is saved only when the field is left or Enter is pressed.
  const [dateDraft, setDateDraft] = useState<string | null>(null);
  const commitDate = () => {
    setDateDraft(null); // an empty or refused date goes back to the stored one
    if (dateDraft && dateDraft !== essay.date) onDateChange(dateDraft);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center flex-wrap gap-1.5 text-[11px] font-semibold">
        <span className="px-2 py-0.5 rounded bg-ss-chrome/70 text-ss-fg border border-ss-border-subtle whitespace-nowrap">
          {ESSAY_TYPE_LABELS[essay.essay_type]}
        </span>
        <span className="px-2 py-0.5 rounded bg-ss-surface text-ss-muted border border-ss-border-subtle whitespace-nowrap">
          {CATEGORY_LABELS[essay.category]}
        </span>
        <label
          className="inline-flex items-center space-x-1 text-ss-muted font-normal cursor-pointer hover:text-ss-fg transition-colors duration-150"
          title="에세이 날짜 바꾸기 (오늘까지)"
        >
          <Calendar className="w-3 h-3 shrink-0" />
          <input
            type="date"
            aria-label="에세이 날짜"
            value={dateDraft ?? essay.date}
            max={localDateString()}
            onChange={(e) => setDateDraft(e.target.value)}
            onBlur={commitDate}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitDate();
              if (e.key === 'Escape') setDateDraft(null);
            }}
            className="bg-transparent text-[11px] text-ss-muted hover:text-ss-fg cursor-pointer tabular-nums rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
          />
        </label>
        {essay.revision_of && (
          <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded bg-ss-warning-soft text-ss-warning border border-ss-warning-border whitespace-nowrap tabular-nums">
            <RotateCcw className="w-3 h-3 shrink-0" />
            <span>고쳐 쓰기{previousErrors != null ? ` · 이전 100단어당 오류 ${previousErrors.toFixed(1)}` : ''}</span>
          </span>
        )}
      </div>

      {isFree && !essay.is_reviewed ? (
        <textarea
          value={essay.prompt}
          onChange={(e) => onPromptChange(e.target.value)}
          rows={2}
          aria-label="자유 에세이 질문"
          placeholder="내가 답할 질문을 적어주세요 (예: Should chess be considered a sport?)"
          className="w-full text-xl font-serif font-bold text-ss-fg placeholder:text-ss-muted bg-transparent border-b border-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus focus:border-ss-border rounded-sm pb-2 resize-none transition-colors duration-150"
        />
      ) : (
        <h1 className="text-xl font-serif font-bold text-ss-fg leading-snug pb-2">
          {essay.prompt}
        </h1>
      )}
    </div>
  );
};
