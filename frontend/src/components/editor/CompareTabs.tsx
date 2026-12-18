import React from 'react';
import { PenLine, Columns2, BookOpen } from 'lucide-react';

interface CompareTabsProps {
  activeTab: 'editor' | 'sentence' | 'native';
  onTabChange: (tab: 'editor' | 'sentence' | 'native') => void;
}

export const CompareTabs: React.FC<CompareTabsProps> = ({
  activeTab,
  onTabChange,
}) => {
  const tabClass = (isActive: boolean) =>
    `h-8 inline-flex items-center space-x-1.5 px-3 rounded text-xs transition-colors duration-150 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ss-focus ${
      isActive
        ? 'bg-ss-surface text-ss-fg border border-ss-border-subtle font-semibold'
        : 'border border-transparent text-ss-muted hover:text-ss-fg'
    }`;

  return (
    <div
      role="tablist"
      aria-label="에세이 보기 모드"
      className="flex items-center space-x-1 p-0.5 bg-ss-chrome/70 rounded-md border border-ss-border-subtle"
    >
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === 'editor'}
        onClick={() => onTabChange('editor')}
        className={tabClass(activeTab === 'editor')}
      >
        <PenLine className="w-3.5 h-3.5 shrink-0" />
        <span>작성 & 첨삭</span>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={activeTab === 'sentence'}
        onClick={() => onTabChange('sentence')}
        className={tabClass(activeTab === 'sentence')}
      >
        <Columns2 className="w-3.5 h-3.5 shrink-0" />
        <span>문장별 1:1 학습 & Anki</span>
      </button>

      <button
        type="button"
        role="tab"
        aria-selected={activeTab === 'native'}
        onClick={() => onTabChange('native')}
        className={tabClass(activeTab === 'native')}
      >
        <BookOpen className="w-3.5 h-3.5 shrink-0" />
        <span>C1+ 업그레이드 버전</span>
      </button>
    </div>
  );
};
