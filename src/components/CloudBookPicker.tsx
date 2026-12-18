import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Cloud,
  Check,
  Loader2,
  RefreshCw,
  BookOpen,
  AlertCircle,
  Sparkles,
  ShieldCheck,
  HardDriveDownload,
  Trash2,
} from 'lucide-react';
import type { BookId, BookMeta, LessonData } from '../types/lesson';
import { getLessonsForBook } from '../config/curriculum';
import {
  fetchCloudBookBundle,
  fetchCloudBooks,
  type CloudBookMeta,
} from '../utils/cloudApi';

export interface CloudSelectionApplyPayload {
  selectedBookIds: BookId[];
  fetchedBundles: Array<{ book: BookMeta; lessons: LessonData[] }>;
}

interface CloudBookPickerProps {
  installedBooks: BookMeta[];
  cachedLessons: Record<string, LessonData>;
  onApplySelection: (payload: CloudSelectionApplyPayload) => void;
  onGoAdmin?: () => void;
  onDone?: () => void;
  onCancel?: () => void;
}

export const CloudBookPicker: React.FC<CloudBookPickerProps> = ({
  installedBooks,
  cachedLessons,
  onApplySelection,
  onGoAdmin,
  onDone,
  onCancel,
}) => {
  const [cloudBooks, setCloudBooks] = useState<CloudBookMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncDetail, setSyncDetail] = useState('');
  const [error, setError] = useState<string | null>(null);

  const installedIdSet = useMemo(
    () => new Set(installedBooks.map((b) => b.id)),
    [installedBooks]
  );

  const localLessonCountMap = useMemo(() => {
    const map = new Map<BookId, number>();
    installedBooks.forEach((b) => {
      map.set(b.id, getLessonsForBook(b, cachedLessons).length);
    });
    return map;
  }, [installedBooks, cachedLessons]);

  const [checkedIds, setCheckedIds] = useState<Set<BookId>>(() => new Set(installedIdSet));

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await fetchCloudBooks();
      setCloudBooks(list);
      // 仅保留在云端有效或本地已缓存的 ID
      setCheckedIds((prev) => {
        const next = new Set<BookId>();
        prev.forEach((id) => {
          const cloudMatch = list.find((b) => b.id === id);
          if (!cloudMatch || cloudMatch.readyCount > 0) {
            next.add(id);
          }
        });
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法连接云端教材库');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const availableCloudBooks = useMemo(
    () => cloudBooks.filter((b) => b.readyCount > 0),
    [cloudBooks]
  );

  const toggleBook = (book: CloudBookMeta) => {
    if (book.readyCount <= 0) return;
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(book.id)) next.delete(book.id);
      else next.add(book.id);
      return next;
    });
  };

  const handleSelectAllAvailable = () => {
    setCheckedIds(new Set(availableCloudBooks.map((b) => b.id)));
  };

  const handleClearAll = () => {
    setCheckedIds(new Set());
  };

  const hasChanges = useMemo(() => {
    if (checkedIds.size !== installedIdSet.size) return true;
    for (const id of checkedIds) {
      if (!installedIdSet.has(id)) return true;
    }
    return false;
  }, [checkedIds, installedIdSet]);

  const handleConfirmSync = async () => {
    const targetIds = Array.from(checkedIds);

    if (targetIds.length === 0 && installedIdSet.size > 0) {
      if (
        !window.confirm(
          '取消勾选全部教材将清空本地已缓存的教材与课文（你的学习进度、生词与错题记录仍会保留），确定继续吗？'
        )
      ) {
        return;
      }
      onApplySelection({ selectedBookIds: [], fetchedBundles: [] });
      onDone?.();
      return;
    }

    if (targetIds.length === 0) {
      setError('请至少勾选 1 本有课文的云端教材后再加载到本地');
      return;
    }

    setSyncing(true);
    setError(null);
    try {
      const bundles: Array<{ book: BookMeta; lessons: LessonData[] }> = [];
      for (let i = 0; i < targetIds.length; i++) {
        const id = targetIds[i];
        const meta = cloudBooks.find((b) => b.id === id);
        setSyncDetail(
          `正在下载缓存 (${i + 1}/${targetIds.length})：${meta?.shortName ?? id}...`
        );
        const res = await fetchCloudBookBundle(id);
        const validLessons = (res.lessons ?? []).filter(
          (l) => Array.isArray(l.sentences) && l.sentences.length > 0
        );
        if (validLessons.length > 0) {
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
            lessons: validLessons,
          });
        }
      }

      onApplySelection({
        selectedBookIds: bundles.map((b) => b.book.id),
        fetchedBundles: bundles,
      });
      onDone?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步云端教材失败');
    } finally {
      setSyncing(false);
      setSyncDetail('');
    }
  };

  return (
    <div className="flex flex-col min-h-0 flex-1">
      {/* 顶部工具提示条 */}
      <div
        className="px-4 sm:px-5 py-3 border-b flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
        style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-secondary)' }}
      >
        <span style={{ color: 'var(--text-secondary)' }}>
          勾选需要的教材缓存到本地学习；取消勾选可释放本地缓存
        </span>

        <div className="flex items-center gap-2">
          {availableCloudBooks.length > 0 && (
            <>
              <button
                type="button"
                disabled={syncing}
                onClick={handleSelectAllAvailable}
                className="px-2.5 py-1 rounded-lg border cursor-pointer hover:border-sky-400 hover:text-sky-400 transition"
                style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
              >
                全选 ({availableCloudBooks.length})
              </button>
              {checkedIds.size > 0 && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={handleClearAll}
                  className="px-2.5 py-1 rounded-lg border cursor-pointer hover:border-rose-400 hover:text-rose-400 transition"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                >
                  全部取消
                </button>
              )}
            </>
          )}
          <button
            type="button"
            onClick={() => void loadList()}
            disabled={loading || syncing}
            className="p-1.5 rounded-lg border cursor-pointer hover:opacity-80 disabled:opacity-40"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
            title="刷新云端教材列表"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* 列表内容区 */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
        {error && (
          <div className="p-3.5 rounded-2xl border bg-rose-500/10 border-rose-500/30 text-rose-400 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">{error}</div>
                <div className="mt-0.5 opacity-80">
                  若首次部署尚未初始化云端教材，请管理员进入「云端管理后台」发布教材。
                </div>
              </div>
            </div>
            {onGoAdmin && (
              <button
                type="button"
                onClick={onGoAdmin}
                className="px-3 py-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/10 text-emerald-400 font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer self-start sm:self-center"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>去管理后台</span>
              </button>
            )}
          </div>
        )}

        {syncing && syncDetail && (
          <div className="p-3.5 rounded-2xl border bg-sky-500/10 border-sky-400/30 text-sky-400 text-xs flex items-center gap-2.5">
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <span className="font-medium">{syncDetail}</span>
          </div>
        )}

        {loading ? (
          <div
            className="py-14 flex flex-col items-center justify-center gap-3 text-xs"
            style={{ color: 'var(--text-muted)' }}
          >
            <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
            <span>正在连接云端书城拉取可用教材...</span>
          </div>
        ) : cloudBooks.length === 0 ? (
          <div
            className="py-12 rounded-2xl border border-dashed flex flex-col items-center justify-center text-center p-6 space-y-3"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
          >
            <BookOpen className="w-9 h-9 opacity-45 text-sky-400" />
            <div className="space-y-1">
              <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
                云端书城暂未发布教材
              </div>
              <p className="text-xs max-w-sm leading-relaxed">
                本地未缓存任何教材。请管理员进入「云端管理后台」新建教材或一键导入经典教材发布后，即可在此勾选加载。
              </p>
            </div>
            {onGoAdmin && (
              <button
                type="button"
                onClick={onGoAdmin}
                className="px-4 py-2 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer shadow-md"
                style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
              >
                <ShieldCheck className="w-4 h-4" />
                <span>进入云端管理后台发布教材</span>
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {cloudBooks.map((b) => {
              const isEmptyCloudBook = b.readyCount <= 0;
              const checked = !isEmptyCloudBook && checkedIds.has(b.id);
              const alreadyInstalled = installedIdSet.has(b.id);
              const localCount = localLessonCountMap.get(b.id) ?? 0;
              const hasCloudUpdate = alreadyInstalled && localCount !== b.readyCount;
              const willRemove = alreadyInstalled && !checked;

              return (
                <button
                  key={b.id}
                  type="button"
                  disabled={isEmptyCloudBook || syncing}
                  onClick={() => toggleBook(b)}
                  className={`p-4 rounded-2xl border text-left transition flex flex-col justify-between gap-3 ${
                    isEmptyCloudBook
                      ? 'opacity-50 cursor-not-allowed'
                      : checked
                      ? 'ring-2 ring-sky-400/60 cursor-pointer'
                      : 'hover:opacity-90 cursor-pointer'
                  }`}
                  style={{
                    backgroundColor: checked ? 'var(--bg-hover)' : 'var(--bg-card)',
                    borderColor: willRemove
                      ? 'rgba(244, 63, 94, 0.45)'
                      : checked
                      ? 'var(--accent)'
                      : 'var(--border-color)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-bold text-sky-400">{b.shortName}</span>
                        {alreadyInstalled && !willRemove && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-400">
                            本地已缓存 ({localCount}课)
                          </span>
                        )}
                        {hasCloudUpdate && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-400">
                            云端有更新
                          </span>
                        )}
                        {willRemove && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-500/15 text-rose-400">
                            确认后移出本地
                          </span>
                        )}
                        {isEmptyCloudBook && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-500/20 text-slate-400">
                            筹备中 · 暂无课文
                          </span>
                        )}
                      </div>
                      <div className="font-bold text-sm mt-1 truncate">{b.name}</div>
                      <div
                        className="text-[11px] mt-0.5 line-clamp-2"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {b.description || b.enName || '云端高清原声英语教材'}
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
                    <span className="flex items-center gap-1">
                      <Cloud className="w-3.5 h-3.5 text-sky-400" />
                      <span>
                        云端可用 <strong className="text-emerald-400">{b.readyCount}</strong> 课
                        {b.totalLessons > b.readyCount ? ` / 规划 ${b.totalLessons} 课` : ''}
                      </span>
                    </span>
                    <span className={checked ? 'text-sky-400 font-semibold' : ''}>
                      {isEmptyCloudBook
                        ? '暂不可选'
                        : checked
                        ? alreadyInstalled
                          ? '保留并同步最新'
                          : '已勾选待下载'
                        : '点击勾选'}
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
        className="px-4 sm:px-5 py-3.5 border-t flex flex-wrap items-center justify-between gap-3 shrink-0"
        style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
      >
        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
          已勾选 <strong className="text-sky-400">{checkedIds.size}</strong> 本教材
          {installedIdSet.size > 0 && `（当前本地已缓存 ${installedIdSet.size} 本）`}
        </span>

        <div className="flex items-center gap-2 ml-auto">
          {onCancel && (
            <button
              type="button"
              disabled={syncing}
              onClick={onCancel}
              className="px-4 py-2 rounded-xl border text-xs sm:text-sm cursor-pointer"
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
            >
              取消
            </button>
          )}
          <button
            type="button"
            disabled={syncing || loading || (cloudBooks.length === 0 && installedIdSet.size === 0)}
            onClick={() => void handleConfirmSync()}
            className="px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-45 shadow-md"
            style={{
              background:
                checkedIds.size === 0 && installedIdSet.size > 0
                  ? 'linear-gradient(135deg, #f43f5e 0%, #e11d48 100%)'
                  : 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)',
            }}
          >
            {syncing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : checkedIds.size === 0 && installedIdSet.size > 0 ? (
              <Trash2 className="w-4 h-4" />
            ) : hasChanges ? (
              <HardDriveDownload className="w-4 h-4" />
            ) : (
              <Sparkles className="w-4 h-4" />
            )}
            <span>
              {syncing
                ? '正在同步到本地...'
                : checkedIds.size === 0 && installedIdSet.size > 0
                ? '清空本地已缓存教材'
                : installedIdSet.size === 0
                ? '勾选完毕 · 加载到本地开始学习'
                : hasChanges
                ? '应用勾选并同步到本地'
                : '重新同步最新云端内容'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
