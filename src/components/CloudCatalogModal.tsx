import React, { useEffect, useState } from 'react';
import {
  X,
  Cloud,
  Check,
  Loader2,
  RefreshCw,
  BookOpen,
  AlertCircle,
  Sparkles,
} from 'lucide-react';
import type { BookId, BookMeta, LessonData } from '../types/lesson';
import {
  fetchCloudBookBundle,
  fetchCloudBooks,
  type CloudBookMeta,
} from '../utils/cloudApi';

interface CloudCatalogModalProps {
  installedBooks: BookMeta[];
  onClose: () => void;
  onApplySelection: (payload: {
    selectedBookIds: BookId[];
    fetchedBundles: Array<{ book: BookMeta; lessons: LessonData[] }>;
  }) => void;
}

export const CloudCatalogModal: React.FC<CloudCatalogModalProps> = ({
  installedBooks,
  onClose,
  onApplySelection,
}) => {
  const [cloudBooks, setCloudBooks] = useState<CloudBookMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const installedIds = new Set(installedBooks.map((b) => b.id));
  const [checkedIds, setCheckedIds] = useState<Set<BookId>>(() => new Set(installedIds));

  const loadList = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchCloudBooks();
      setCloudBooks(list);
      // 若用户当前一本教材都还没加载且云端有教材，默认不强制全选，方便自由勾选
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法连接云端教材库');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadList();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleBook = (id: BookId) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleConfirmSync = async (forceUpdateAll = false) => {
    setSyncing(true);
    setError(null);
    try {
      const targetIds = Array.from(checkedIds);
      const idsToFetch = forceUpdateAll
        ? targetIds
        : targetIds.filter((id) => !installedIds.has(id) || cloudBooks.some((b) => b.id === id));

      const bundles: Array<{ book: BookMeta; lessons: LessonData[] }> = [];
      for (const id of idsToFetch) {
        const res = await fetchCloudBookBundle(id);
        bundles.push({
          book: {
            id: res.book.id,
            shortName: res.book.shortName,
            name: res.book.name,
            enName: res.book.enName,
            totalLessons: res.book.totalLessons,
            description: res.book.description,
            stages: res.book.stages,
          },
          lessons: res.lessons,
        });
      }

      onApplySelection({
        selectedBookIds: targetIds,
        fetchedBundles: bundles,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步云端教材失败');
    } finally {
      setSyncing(false);
    }
  };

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
        {/* 顶栏 */}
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
              <h2 className="font-bold text-base">云端教材库 · 勾选加载</h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                所有教材与音频均托管在云端，按需勾选加载到自己本地即可学习
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadList()}
              disabled={loading || syncing}
              className="p-2 rounded-xl border cursor-pointer hover:opacity-80 disabled:opacity-40"
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
              title="刷新云端教材列表"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl border cursor-pointer hover:opacity-80"
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 内容区 */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
          {error && (
            <div className="p-3.5 rounded-2xl border bg-rose-500/10 border-rose-500/30 text-rose-400 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">{error}</div>
                <div className="mt-1 opacity-80">
                  如果是管理员首次部署，请先进入「后台管理」配置 D1 数据库并发布教材。
                </div>
              </div>
            </div>
          )}

          {loading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-xs" style={{ color: 'var(--text-muted)' }}>
              <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
              <span>正在从云端拉取已发布教材列表...</span>
            </div>
          ) : cloudBooks.length === 0 ? (
            <div
              className="py-14 rounded-2xl border border-dashed flex flex-col items-center justify-center text-center p-6 space-y-2"
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
            >
              <BookOpen className="w-8 h-8 opacity-40" />
              <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                云端暂无已发布的教材
              </div>
              <p className="text-xs max-w-sm">
                请管理员前往左下角（或手机端设置）进入「后台管理」，配置并发布教材课文后，大家即可在这里勾选使用。
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {cloudBooks.map((b) => {
                const checked = checkedIds.has(b.id);
                const alreadyInstalled = installedIds.has(b.id);
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => toggleBook(b.id)}
                    className={`p-4 rounded-2xl border text-left transition cursor-pointer flex flex-col justify-between gap-3 ${
                      checked ? 'ring-2 ring-sky-400/60' : 'hover:opacity-90'
                    }`}
                    style={{
                      backgroundColor: checked ? 'var(--bg-hover)' : 'var(--bg-card)',
                      borderColor: checked ? 'var(--accent)' : 'var(--border-color)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-bold text-sky-400">{b.shortName}</span>
                          {alreadyInstalled && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-400">
                              已加载
                            </span>
                          )}
                        </div>
                        <div className="font-bold text-sm mt-1 truncate">{b.name}</div>
                        <div className="text-[11px] mt-0.5 line-clamp-2" style={{ color: 'var(--text-muted)' }}>
                          {b.description || b.enName || '云端精品英语教材'}
                        </div>
                      </div>

                      <div
                        className={`w-6 h-6 rounded-lg border flex items-center justify-center shrink-0 transition ${
                          checked ? 'text-white border-transparent' : ''
                        }`}
                        style={
                          checked
                            ? { background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }
                            : { borderColor: 'var(--border-strong)' }
                        }
                      >
                        {checked && <Check className="w-4 h-4" />}
                      </div>
                    </div>

                    <div
                      className="pt-2.5 border-t flex items-center justify-between text-[11px]"
                      style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                    >
                      <span>
                        已配置 <strong className="text-emerald-400">{b.readyCount}</strong> / {b.totalLessons} 课
                      </span>
                      <span className={checked ? 'text-sky-400 font-semibold' : ''}>
                        {checked ? '已勾选' : '点击勾选'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 底部确认栏 */}
        <div
          className="px-5 py-3.5 border-t flex items-center justify-between gap-3 shrink-0"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
        >
          <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
            已选 <strong className="text-sky-400">{checkedIds.size}</strong> 本教材
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border text-xs sm:text-sm cursor-pointer"
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
            >
              取消
            </button>
            <button
              type="button"
              disabled={syncing || loading}
              onClick={() => void handleConfirmSync(true)}
              className="px-5 py-2 rounded-xl text-xs sm:text-sm font-bold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-45 shadow-md"
              style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
            >
              {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              <span>{syncing ? '正在同步云端课文...' : '加载选中教材到我的书架'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
