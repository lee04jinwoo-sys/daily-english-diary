import React, { useState } from 'react';
import { AnkiStatus } from '../../types/essay';
import { 
  Calendar as CalendarIcon, 
  AlertCircle,
  CheckCircle2, 
  Clock,
  RefreshCw, 
  Zap, 
  Plus, 
  BarChart3, 
  BookOpen, 
  Flame,
  PenLine,
  Sun,
  Moon,
  Monitor
} from 'lucide-react';
import { ThemePref } from '../../utils/theme';
import { SaveState } from '../../utils/essaySaver';

export type AppView = 'topic' | 'editor' | 'calendar' | 'stats';

const THEME_TITLES: Record<ThemePref, string> = {
  system: '테마: 시스템 설정 따름 (클릭하면 라이트)',
  light: '테마: 라이트 (클릭하면 다크)',
  dark: '테마: 다크 (클릭하면 시스템 설정)',
};

interface HeaderProps {
  ankiStatus: AnkiStatus | null;
  onRefreshAnki: () => unknown;
  saveState: SaveState;
  onRetrySave: () => void;
  onNewEssay: () => void;
  activeView: AppView;
  onViewChange: (view: AppView) => void;
  streak: number;
  themePref: ThemePref;
  isDarkMode: boolean;
  onCycleTheme: () => void;
  isCompleted?: boolean;
  onToggleComplete?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  ankiStatus,
  onRefreshAnki,
  saveState,
  onRetrySave,
  onNewEssay,
  activeView,
  onViewChange,
  streak,
  themePref,
  isDarkMode,
  onCycleTheme,
  isCompleted = false,
  onToggleComplete,
}) => {
  const [isCheckingAnki, setIsCheckingAnki] = useState(false);

  // Anki runs on the Oracle server; the button only re-checks the connection.
  const handleRecheckAnki = async () => {
    setIsCheckingAnki(true);
    try {
      await onRefreshAnki();
    } finally {
      setIsCheckingAnki(false);
    }
  };
  const ankiDownText =
    ankiStatus?.reason === 'anki_down'
      ? { label: '서버 Anki 꺼짐', title: 'Anki Manager는 응답하지만 서버의 Anki가 응답하지 않습니다. 클릭해서 다시 확인' }
      : { label: '터널 끊김', title: '오라클 서버로 가는 SSH 터널(Projects/infra/anki_tunnel)에 연결할 수 없습니다. 클릭해서 다시 확인' };

  return (
    <header className="h-14 border-b border-ss-border-subtle bg-ss-surface/95 backdrop-blur px-4 sm:px-6 flex items-center justify-between sticky top-0 z-20 transition-colors duration-150">
      {/* Left: Brand & Navigation */}
      <div className="flex items-center space-x-4 sm:space-x-6 min-w-0">
        <button
          type="button"
          onClick={() => onViewChange('editor')}
          className="flex items-center space-x-2 shrink-0 rounded-md px-1 py-1 text-left transition-colors duration-150 hover:bg-ss-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
        >
          <PenLine className="w-4 h-4 text-ss-primary shrink-0" />
          <span className="font-serif font-semibold text-base text-ss-fg tracking-tight whitespace-nowrap">
            Daily English Essay
          </span>
        </button>

        {/* View Tabs */}
        <nav aria-label="주요 화면" className="flex items-center bg-ss-chrome/70 border border-ss-border-subtle p-0.5 rounded-md text-xs font-medium text-ss-muted shrink-0">
          <button
            type="button"
            onClick={() => onViewChange('editor')}
            className={`h-8 flex items-center space-x-1.5 px-3 rounded text-xs whitespace-nowrap transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus ${
              activeView === 'editor' || activeView === 'topic'
                ? 'bg-ss-surface text-ss-fg border border-ss-border-subtle font-semibold'
                : 'border border-transparent hover:text-ss-fg'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span>에세이</span>
          </button>
          <button
            type="button"
            onClick={() => onViewChange('calendar')}
            className={`h-8 flex items-center space-x-1.5 px-3 rounded text-xs whitespace-nowrap transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus ${
              activeView === 'calendar'
                ? 'bg-ss-surface text-ss-fg border border-ss-border-subtle font-semibold'
                : 'border border-transparent hover:text-ss-fg'
            }`}
          >
            <CalendarIcon className="w-3.5 h-3.5 shrink-0" />
            <span>캘린더 & 스트릭</span>
          </button>
          <button
            type="button"
            onClick={() => onViewChange('stats')}
            className={`h-8 flex items-center space-x-1.5 px-3 rounded text-xs whitespace-nowrap transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus ${
              activeView === 'stats'
                ? 'bg-ss-surface text-ss-fg border border-ss-border-subtle font-semibold'
                : 'border border-transparent hover:text-ss-fg'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5 shrink-0" />
            <span>학습 분석</span>
          </button>
        </nav>
      </div>

      {/* Right: Streak, Auto-save, Anki, Dark Mode Toggle, New Essay */}
      <div className="flex items-center space-x-2.5 sm:space-x-3 shrink-0">
        {/* Streak Counter */}
        <button
          type="button"
          className="h-8 flex items-center space-x-1.5 px-2.5 rounded-md bg-ss-warning-soft border border-ss-warning-border text-ss-warning text-xs font-semibold cursor-pointer hover:bg-ss-hover transition-colors duration-150 whitespace-nowrap tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
          onClick={() => onViewChange('calendar')}
          title="연속 작성 스트릭"
        >
          <Flame className="w-3.5 h-3.5 text-ss-warning shrink-0" />
          <span>{streak}일 연속</span>
        </button>

        {/* Auto-save status */}
        <div className="flex items-center space-x-1 text-xs text-ss-muted min-w-16 whitespace-nowrap">
          {saveState === 'failed' ? (
            <button
              type="button"
              role="alert"
              onClick={onRetrySave}
              title="서버에 저장하지 못했습니다. 쓴 글은 이 창에 남아 있고 자동으로 다시 시도합니다. 저장될 때까지 창을 닫지 마세요. 클릭하면 바로 다시 시도합니다."
              className="h-8 flex items-center space-x-1 px-2 rounded-md bg-ss-danger-soft border border-ss-danger-border text-ss-danger font-semibold hover:bg-ss-hover transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
            >
              <AlertCircle className="w-3 h-3 shrink-0" />
              <span>저장 안 됨 · 다시 시도</span>
            </button>
          ) : saveState === 'pending' ? (
            <span className="flex items-center space-x-1 text-ss-muted">
              <Clock className="w-3 h-3 shrink-0" />
              <span>저장 대기</span>
            </span>
          ) : saveState === 'saving' ? (
            <span className="flex items-center space-x-1 text-ss-warning">
              <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
              <span>저장 중..</span>
            </span>
          ) : (
            <span className="flex items-center space-x-1 text-ss-success">
              <CheckCircle2 className="w-3 h-3 shrink-0" />
              <span>저장됨</span>
            </span>
          )}
        </div>

        {/* Essay Completion Toggle */}
        {onToggleComplete && (
          <button
            type="button"
            onClick={onToggleComplete}
            className={`h-8 flex items-center space-x-1.5 px-2.5 rounded-md text-xs font-semibold transition-colors duration-150 border whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus ${
              isCompleted
                ? 'bg-ss-success-soft text-ss-success border-ss-success-border'
                : 'bg-ss-surface text-ss-muted hover:text-ss-fg hover:bg-ss-hover border-ss-border'
            }`}
            title={isCompleted ? '학습 완료 해제' : '이 에세이 학습 완료로 표시'}
          >
            <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${isCompleted ? 'text-ss-success' : 'text-ss-muted'}`} />
            <span>{isCompleted ? '학습 완료됨' : '학습 완료'}</span>
          </button>
        )}

        {/* Anki Connection Pill */}
        <div className="flex items-center space-x-1.5">
          {ankiStatus?.connected ? (
            <div 
              className="h-8 flex items-center space-x-1.5 px-2.5 rounded-md bg-ss-surface border border-ss-border-subtle text-ss-fg text-xs font-medium cursor-default whitespace-nowrap"
              title="AnkiConnect 연결됨 (문장/단어 카드 추가 가능)"
            >
              <span className="w-2 h-2 rounded-full bg-ss-success shrink-0"></span>
              <span>Anki 연동됨</span>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleRecheckAnki}
              disabled={isCheckingAnki}
              className="h-8 flex items-center space-x-1.5 px-2.5 rounded-md bg-ss-chrome/60 hover:bg-ss-hover border border-ss-border text-ss-muted hover:text-ss-fg text-xs font-medium transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus disabled:opacity-50"
              title={ankiDownText.title}
            >
              <Zap className={`w-3 h-3 text-ss-muted shrink-0 ${isCheckingAnki ? 'animate-spin' : ''}`} />
              <span>{isCheckingAnki ? '확인 중...' : ankiDownText.label}</span>
            </button>
          )}
        </div>

        {/* Theme: system (follows macOS) -> light -> dark */}
        <button
          type="button"
          onClick={onCycleTheme}
          className="h-8 w-8 inline-flex items-center justify-center rounded-md bg-ss-chrome/60 hover:bg-ss-hover text-ss-fg border border-ss-border-subtle transition-colors duration-150 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus"
          title={THEME_TITLES[themePref]}
          aria-label={THEME_TITLES[themePref]}
        >
          {themePref === 'system' ? (
            <Monitor className="w-4 h-4 text-ss-fg" />
          ) : isDarkMode ? (
            <Moon className="w-4 h-4 text-ss-warning" />
          ) : (
            <Sun className="w-4 h-4 text-ss-warning" />
          )}
        </button>

        {/* New Essay Button */}
        <button
          type="button"
          onClick={onNewEssay}
          className="h-8 flex items-center space-x-1.5 px-3 bg-ss-primary hover:bg-ss-primary-hover text-ss-primary-fg text-xs font-semibold rounded-md transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus focus-visible:ring-offset-1"
        >
          <Plus className="w-3.5 h-3.5 shrink-0" />
          <span>새 에세이</span>
        </button>
      </div>
    </header>
  );
};
