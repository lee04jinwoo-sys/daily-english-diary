import React, { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { EssayListItem, ESSAY_TYPE_LABELS } from '../../types/essay';
import { errorDelta, wordsPerMinute } from '../../utils/essaySummary';
import {
  Search,
  Trash2,
  CheckCircle2,
  Check,
  RotateCcw,
  Flame
} from 'lucide-react';

interface SidebarProps {
  essays: EssayListItem[];
  currentEssayId: string | null;
  onSelectEssay: (id: string) => void;
  onDeleteEssay: (id: string) => void;
  onToggleComplete?: (id: string) => void;
  streak: number;
}

export const Sidebar: React.FC<SidebarProps> = ({
  essays,
  currentEssayId,
  onSelectEssay,
  onDeleteEssay,
  onToggleComplete,
  streak,
}) => {
  const [searchQuery, setSearchQuery] = useState('');

  // The list has only the start of each text; the server looks through all of it.
  const [bodyMatches, setBodyMatches] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setBodyMatches(new Set());
    const q = searchQuery.trim();
    if (!q) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api.searchEssays(q).then((ids) => { if (!cancelled) setBodyMatches(new Set(ids)); }).catch(() => {});
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const filteredEssays = essays.filter((e) => {
    const q = searchQuery.trim().toLowerCase();
    return (
      bodyMatches.has(e.id) ||
      e.date.includes(q) ||
      e.prompt.toLowerCase().includes(q) ||
      (e.preview && e.preview.toLowerCase().includes(q))
    );
  });

  return (
    <aside className="w-72 border-r border-ss-border-subtle bg-ss-chrome/35 flex flex-col h-[calc(100vh-3.5rem)] select-none transition-colors duration-150">
      {/* Search & Header */}
      <div className="p-3 border-b border-ss-border-subtle space-y-2">
        <div className="flex items-center justify-between text-xs text-ss-muted font-medium px-1">
          <span className="whitespace-nowrap tabular-nums">에세이 목록 ({essays.length})</span>
          <span className="inline-flex items-center space-x-1 text-[11px] text-ss-warning bg-ss-warning-soft px-2 py-0.5 rounded font-semibold border border-ss-warning-border whitespace-nowrap tabular-nums">
            <Flame className="w-3 h-3 text-ss-warning shrink-0" />
            <span>{streak}일 스트릭</span>
          </span>
        </div>
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-ss-muted absolute left-2.5 top-2.5 pointer-events-none" />
          <input
            type="text"
            aria-label="주제·본문 검색"
            placeholder="주제·본문 검색..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full h-8 pl-8 pr-3 bg-ss-surface border border-ss-border rounded-md text-xs placeholder:text-ss-muted text-ss-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus focus-visible:border-ss-primary transition-colors duration-150"
          />
        </div>
      </div>

      {/* Essay List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {filteredEssays.length === 0 ? (
          <div className="text-center py-10 px-4 text-xs text-ss-muted whitespace-pre-line">
            {searchQuery ? '일치하는 에세이가 없습니다.' : '아직 에세이가 없습니다.\n첫 주제를 골라보세요!'}
          </div>
        ) : (
          filteredEssays.map((essay) => {
            const isSelected = essay.id === currentEssayId;
            const delta = errorDelta(essay, essays);
            const wpm = wordsPerMinute(essay.word_count, essay.writing_seconds);
            return (
              <div
                key={essay.id}
                onClick={() => onSelectEssay(essay.id)}
                className={`group relative p-2.5 rounded-md text-left transition-colors duration-150 cursor-pointer border ${
                  isSelected
                    ? 'bg-ss-surface border-ss-border border-l-2 border-l-ss-primary'
                    : 'border-transparent hover:bg-ss-hover text-ss-muted hover:text-ss-fg'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center space-x-1.5 text-[11px] text-ss-muted min-w-0">
                    <span className="font-semibold text-ss-fg whitespace-nowrap tabular-nums">{essay.date}</span>
                    <span className="px-1.5 py-0.5 rounded bg-ss-chrome text-ss-fg text-[10px] whitespace-nowrap">
                      {ESSAY_TYPE_LABELS[essay.essay_type]}
                    </span>
                    {essay.revision_of && (
                      <RotateCcw className="w-3 h-3 text-ss-warning shrink-0" aria-label="고쳐 쓴 에세이" />
                    )}
                    {essay.is_completed && (
                      <span className="text-[10px] bg-ss-success-soft text-ss-success px-1 rounded border border-ss-success-border flex items-center" title="학습 완료">
                        <Check className="w-2.5 h-2.5" />
                      </span>
                    )}
                  </div>
                  <div className="flex items-center space-x-1 shrink-0">
                    {essay.metrics ? (
                      <span className="inline-flex items-center space-x-1 text-[10px] tabular-nums whitespace-nowrap text-ss-muted">
                        <span title="100단어당 문법 오류">오류 {essay.metrics.errors_per_100.toFixed(1)}</span>
                        {delta != null && delta !== 0 && (
                          <span
                            className={delta < 0 ? 'text-ss-success' : 'text-ss-danger'}
                            title={essay.revision_of ? '원본 대비 (100단어당 오류)' : '직전 첨삭 대비 (100단어당 오류)'}
                          >
                            {delta < 0 ? '▼' : '▲'}
                            {Math.abs(delta).toFixed(1)}
                          </span>
                        )}
                      </span>
                    ) : (
                      <span className="text-[10px] text-ss-muted whitespace-nowrap">미첨삭</span>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleComplete?.(essay.id);
                      }}
                      className={`p-0.5 rounded transition-opacity duration-150 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus ${
                        essay.is_completed
                          ? 'text-ss-success'
                          : 'text-ss-muted hover:text-ss-success opacity-0 group-hover:opacity-100'
                      }`}
                      title={essay.is_completed ? '완료 취소' : '완료로 표시'}
                      aria-label={essay.is_completed ? '학습 완료 취소' : '학습 완료로 표시'}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="text-xs font-medium text-ss-fg mt-1 line-clamp-2 font-serif">
                  {essay.prompt}
                </div>

                {essay.metrics && (
                  <div className="flex items-center gap-x-2 mt-1.5 text-[10px] tabular-nums whitespace-nowrap text-ss-muted">
                    <span title="검증된 교정 기준">오류 없는 문장 {essay.metrics.clean_sentence_pct}%</span>
                    {essay.metrics.awkward > 0 && <span title="참고용">어색한 표현 {essay.metrics.awkward}</span>}
                  </div>
                )}

                <div className="flex items-center justify-between text-[10px] text-ss-muted mt-1.5">
                  <span className="tabular-nums whitespace-nowrap">
                    {essay.word_count} 단어
                    {essay.writing_seconds > 0 && ` · ${Math.max(1, Math.round(essay.writing_seconds / 60))}분`}
                    {wpm != null && ` · ${wpm} wpm`}
                    {essay.correction_count > 0 && ` · 교정 ${essay.correction_count}(문법 ${essay.grammar_count})`}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirm('이 에세이를 삭제할까요? 첨삭 기록도 함께 지워집니다. (Anki 카드는 지워지지 않습니다)')) {
                        onDeleteEssay(essay.id);
                      }
                    }}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-ss-danger p-1 rounded transition-opacity duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
                    title="에세이 삭제"
                    aria-label="에세이 삭제"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
