import React, { useEffect } from 'react';
import { X, Cloud } from 'lucide-react';
import type { BookMeta, LessonData } from '../types/lesson';
import {
  CloudBookPicker,
  type CloudSelectionApplyPayload,
} from './CloudBookPicker';

interface CloudCatalogModalProps {
  installedBooks: BookMeta[];
  cachedLessons: Record<string, LessonData>;
  onClose: () => void;
  onGoAdmin?: () => void;
  onApplySelection: (payload: CloudSelectionApplyPayload) => void;
}

export const CloudCatalogModal: React.FC<CloudCatalogModalProps> = ({
  installedBooks,
  cachedLessons,
  onClose,
  onGoAdmin,
  onApplySelection,
}) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-md p-0 sm:p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] rounded-t-3xl sm:rounded-3xl border shadow-2xl overflow-hidden flex flex-col pb-safe"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderColor: 'var(--border-strong)',
          color: 'var(--text-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="px-5 py-4 border-b flex items-center justify-between gap-3 shrink-0"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center text-white shrink-0"
              style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
            >
              <Cloud className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-bold text-base">云端书城 · 勾选管理本地教材</h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                只有勾选并下载的教材才会缓存在本地显示，随时可增删或同步云端更新
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl border cursor-pointer hover:opacity-80"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <CloudBookPicker
          installedBooks={installedBooks}
          cachedLessons={cachedLessons}
          onApplySelection={onApplySelection}
          onGoAdmin={() => {
            onClose();
            onGoAdmin?.();
          }}
          onDone={onClose}
          onCancel={onClose}
        />
      </div>
    </div>
  );
};
