import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  Play,
  BookOpen,
  Award,
  Sparkles,
  CheckCircle2,
  Trophy,
  Cloud,
  RefreshCw,
  Trash2,
  Volume2,
} from 'lucide-react';
import { findBookMeta, getLessonsForBook, makeLessonKey } from '../config/curriculum';
import { getBookProgressSummary, getLessonProgressSummary } from '../utils/progressStats';
import {
  CloudBookPicker,
  type CloudSelectionApplyPayload,
} from '../components/CloudBookPicker';
import type { BookId, BookMeta, LessonData, LessonProgress, StudioMode } from '../types/lesson';

type StudyStatusFilter = 'all' | 'todo' | 'learning' | 'done';

interface LibraryPageProps {
  books: BookMeta[];
  activeBook: BookId;
  onChangeBook: (bookId: BookId) => void;
  progressMap: Record<string, LessonProgress>;
  speakingBestScores: Record<string, number>;
  customLessons: Record<string, LessonData>;
  syncingBookId?: BookId | null;
  onStartLesson: (lesson: LessonData, mode?: StudioMode) => void;
  onOpenCloudCatalog: () => void;
  onApplyCloudSelection: (payload: CloudSelectionApplyPayload) => void;
  onSyncBookFromCloud: (bookId: BookId) => void;
  onUnloadLocalBook: (bookId: BookId) => void;
  onGoAdmin: () => void;
}

export const LibraryPage: React.FC<LibraryPageProps> = ({
  books,
  activeBook,
  onChangeBook,
  progressMap,
  speakingBestScores,
  customLessons,
  syncingBookId,
  onStartLesson,
  onOpenCloudCatalog,
  onApplyCloudSelection,
  onSyncBookFromCloud,
  onUnloadLocalBook,
  onGoAdmin,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StudyStatusFilter>('all');
  const [activeUnit, setActiveUnit] = useState<number | 'all'>('all');

  useEffect(() => {
    setActiveUnit('all');
    setSearchQuery('');
    setStatusFilter('all');
  }, [activeBook]);

  // ==================== 空书架状态：未勾选云端教材前绝不显示假教材或空壳课 ====================
  if (books.length === 0) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">我的教材书架</h1>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            你的本地书架目前为空。请先从下方云端书城勾选需要学习的教材缓存到本地
          </p>
        </div>

        <div className="glass-panel rounded-3xl overflow-hidden flex flex-col">
          <div
            className="px-5 py-4 border-b flex items-center gap-2.5"
            style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
          >
            <Cloud className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="font-bold text-base">云端教材库 · 勾选加载到本地</h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                勾选后自动拉取课文与云端音频配置，随时可取消勾选释放本地缓存
              </p>
            </div>
          </div>
          <CloudBookPicker
            installedBooks={books}
            cachedLessons={customLessons}
            onApplySelection={onApplyCloudSelection}
            onGoAdmin={onGoAdmin}
          />
        </div>
      </div>
    );
  }

  const bookMeta = findBookMeta(books, activeBook);
  const bookLessons = getLessonsForBook(bookMeta, customLessons);
  const activeBookStats = getBookProgressSummary(
    bookMeta,
    customLessons,
    progressMap,
    speakingBestScores
  );

  // 只展示确实含有已缓存课文的阶段分组
  const populatedStages = useMemo(() => {
    return bookMeta.stages.filter((stage) =>
      bookLessons.some((l) => l.id >= stage.range[0] && l.id <= stage.range[1])
    );
  }, [bookMeta.stages, bookLessons]);

  const visibleLessons = useMemo(() => {
    return bookLessons.filter((lesson) => {
      const key = makeLessonKey(lesson.bookId, lesson.id);
      const prog = getLessonProgressSummary(key, progressMap, speakingBestScores);

      if (statusFilter === 'todo' && prog.isStarted) return false;
      if (statusFilter === 'learning' && (!prog.isStarted || prog.isCompleted)) return false;
      if (statusFilter === 'done' && !prog.isCompleted) return false;

      if (activeUnit !== 'all') {
        const st = populatedStages.find((s) => s.unit === activeUnit);
        if (st && (lesson.id < st.range[0] || lesson.id > st.range[1])) {
          return false;
        }
      }

      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return (
          String(lesson.id).includes(q) ||
          lesson.title.toLowerCase().includes(q) ||
          lesson.zhTitle.toLowerCase().includes(q)
        );
      }

      return true;
    });
  }, [bookLessons, progressMap, speakingBestScores, statusFilter, activeUnit, populatedStages, searchQuery]);

  const isSyncingThisBook = syncingBookId === bookMeta.id;

  return (
    <div className="space-y-6">
      {/* 标题与云端书城操作入口 */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">我的教材书架</h1>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            仅展示你已从云端勾选并缓存到本地的教材与课文，随时可同步最新云端内容或增删教材
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isSyncingThisBook}
            onClick={() => onSyncBookFromCloud(bookMeta.id)}
            className="px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:border-sky-400 hover:text-sky-400 transition disabled:opacity-50"
            style={{
              backgroundColor: 'var(--bg-card)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
            title="从云端拉取当前教材的最新课文与原声配置（保留学习进度）"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-sky-400 ${isSyncingThisBook ? 'animate-spin' : ''}`} />
            <span>{isSyncingThisBook ? '同步中...' : '同步云端更新'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenCloudCatalog}
            className="px-4 py-2.5 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer shadow-md"
            style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
          >
            <Cloud className="w-4 h-4" />
            <span>云端书城 · 勾选教材</span>
          </button>
        </div>
      </div>

      {/* 已缓存本地教材书架 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
        {books.map((b) => {
          const isAct = b.id === bookMeta.id;
          const bStats = getBookProgressSummary(b, customLessons, progressMap, speakingBestScores);

          return (
            <div
              key={b.id}
              onClick={() => onChangeBook(b.id)}
              className={`p-3 sm:p-4 rounded-2xl border text-left transition cursor-pointer relative group ${
                isAct ? 'ring-2 ring-sky-400/60' : 'hover:opacity-90'
              }`}
              style={{
                backgroundColor: isAct ? 'var(--bg-hover)' : 'var(--bg-card)',
                borderColor: isAct ? 'var(--accent)' : 'var(--border-color)',
              }}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-xs font-bold text-sky-400 truncate">{b.shortName}</span>
                <div className="flex items-center gap-1 shrink-0">
                  <span className="text-[11px] font-mono-code text-emerald-400">
                    {bStats.readyCount} 课已缓存
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUnloadLocalBook(b.id);
                    }}
                    className="p-1 rounded-lg opacity-45 hover:opacity-100 hover:bg-rose-500/15 hover:text-rose-400 transition cursor-pointer"
                    title="从本地书架移出此教材缓存（保留学习记录）"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="mt-1.5 font-bold text-sm truncate">{b.name}</div>
              <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                {b.description || b.enName || '云端同步教材'}
              </div>

              {/* 教材级学习进度条 */}
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <span style={{ color: 'var(--text-muted)' }}>
                    {bStats.completedLessons > 0
                      ? `已通关 ${bStats.completedLessons}/${bStats.readyCount} 课`
                      : bStats.startedLessons > 0
                      ? `在学 ${bStats.startedLessons}/${bStats.readyCount} 课`
                      : '尚未开始'}
                  </span>
                  <span
                    className={`font-mono-code font-bold ${
                      bStats.averagePercent >= 100
                        ? 'text-emerald-400'
                        : bStats.averagePercent > 0
                        ? 'text-sky-400'
                        : ''
                    }`}
                    style={
                      bStats.averagePercent === 0 ? { color: 'var(--text-muted)' } : undefined
                    }
                  >
                    {bStats.averagePercent}%
                  </span>
                </div>
                <div
                  className="h-1.5 rounded-full overflow-hidden"
                  style={{ backgroundColor: 'var(--bg-secondary)' }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${bStats.averagePercent}%`,
                      background:
                        bStats.averagePercent >= 100
                          ? 'linear-gradient(90deg, #10b981 0%, #34d399 100%)'
                          : 'linear-gradient(90deg, #0ea5e9 0%, #10b981 100%)',
                    }}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 当前教材成就进度总览条 */}
      <div
        className="p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
      >
        <div className="flex items-center gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'rgba(16, 185, 129, 0.14)' }}
          >
            <Trophy className="w-5 h-5 text-emerald-400" />
          </div>
          <div>
            <div className="text-sm font-bold flex items-center gap-2">
              <span>{bookMeta.name} · 学习进度</span>
              <span className="text-xs font-mono-code px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400">
                {activeBookStats.averagePercent}%
              </span>
            </div>
            <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              已通关 <strong className="text-emerald-400">{activeBookStats.completedLessons}</strong> 课 · 进行中{' '}
              <strong className="text-sky-400">
                {Math.max(0, activeBookStats.startedLessons - activeBookStats.completedLessons)}
              </strong>{' '}
              课 · 本地已缓存 {activeBookStats.readyCount} 课
            </div>
          </div>
        </div>

        <div className="sm:w-64 space-y-1">
          <div
            className="h-2.5 rounded-full overflow-hidden"
            style={{ backgroundColor: 'var(--bg-secondary)' }}
          >
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${activeBookStats.averagePercent}%`,
                background: 'linear-gradient(90deg, #0ea5e9 0%, #10b981 100%)',
              }}
            />
          </div>
          <div className="text-[11px] text-right" style={{ color: 'var(--text-muted)' }}>
            完成每课「预热 · 盲听 · 盲写 · 复读」四步即点亮通关
          </div>
        </div>
      </div>

      {/* 学习状态筛选与搜索 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex items-center gap-1 p-1 rounded-xl border overflow-x-auto no-scrollbar"
          style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
        >
          {(
            [
              { id: 'all', label: `全部 (${bookLessons.length})` },
              {
                id: 'learning',
                label: `学习中 (${Math.max(0, activeBookStats.startedLessons - activeBookStats.completedLessons)})`,
              },
              {
                id: 'todo',
                label: `未开始 (${Math.max(0, activeBookStats.readyCount - activeBookStats.startedLessons)})`,
              },
              { id: 'done', label: `已通关 (${activeBookStats.completedLessons})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition ${
                statusFilter === tab.id ? 'text-white' : ''
              }`}
              style={
                statusFilter === tab.id
                  ? { backgroundColor: 'var(--accent)' }
                  : { color: 'var(--text-secondary)' }
              }
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative flex-1 min-w-52 max-w-xs">
          <Search
            className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--text-muted)' }}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={`搜索 ${bookMeta.shortName} 课号或标题...`}
            className="w-full pl-9 pr-3 py-2 rounded-xl border text-xs outline-none"
            style={{
              backgroundColor: 'var(--bg-card)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-primary)',
            }}
          />
        </div>
      </div>

      {/* 阶段 Unit 快捷筛选（仅当存在超过 1 个有效单元时显示） */}
      {populatedStages.length > 1 && !searchQuery.trim() && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setActiveUnit('all')}
            className={`px-3 py-1.5 rounded-xl border text-xs font-medium cursor-pointer transition ${
              activeUnit === 'all' ? 'text-white' : ''
            }`}
            style={
              activeUnit === 'all'
                ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)' }
                : {
                    backgroundColor: 'var(--bg-card)',
                    borderColor: 'var(--border-color)',
                    color: 'var(--text-secondary)',
                  }
            }
          >
            全部单元
          </button>
          {populatedStages.map((s) => (
            <button
              key={s.unit}
              type="button"
              onClick={() => setActiveUnit(s.unit)}
              className={`px-3 py-1.5 rounded-xl border text-xs font-medium cursor-pointer transition ${
                activeUnit === s.unit ? 'text-white' : ''
              }`}
              style={
                activeUnit === s.unit
                  ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)' }
                  : {
                      backgroundColor: 'var(--bg-card)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-secondary)',
                    }
              }
            >
              {s.name} (L{s.range[0]}–{s.range[1]})
            </button>
          ))}
        </div>
      )}

      {/* 已缓存课文卡片列表 */}
      {visibleLessons.length === 0 ? (
        <div
          className="glass-panel rounded-2xl p-10 text-center text-xs space-y-2"
          style={{ color: 'var(--text-muted)' }}
        >
          <div>当前筛选条件下没有匹配的课文</div>
          <button
            type="button"
            onClick={() => {
              setStatusFilter('all');
              setActiveUnit('all');
              setSearchQuery('');
            }}
            className="text-sky-400 font-semibold cursor-pointer"
          >
            重置筛选条件
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {visibleLessons.map((lesson) => {
            const key = makeLessonKey(lesson.bookId, lesson.id);
            const bestSpeak = speakingBestScores[key];
            const lProg = getLessonProgressSummary(key, progressMap, speakingBestScores);
            const hasCloudAudio = lesson.sentences.some((s) => Boolean(s.audioUrl));

            return (
              <div
                key={key}
                onClick={() => onStartLesson(lesson, 'warmup')}
                className="glass-panel rounded-2xl p-4 flex flex-col justify-between cursor-pointer transition hover:-translate-y-0.5 group"
                style={
                  lProg.isCompleted ? { borderColor: 'rgba(16, 185, 129, 0.45)' } : undefined
                }
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className="px-2 py-0.5 rounded-md text-[11px] font-bold font-mono-code"
                        style={{
                          backgroundColor: 'rgba(56,189,248,0.16)',
                          color: 'var(--accent)',
                        }}
                      >
                        Lesson {String(lesson.id).padStart(2, '0')}
                      </span>
                      {lProg.isCompleted && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/15 text-emerald-400">
                          <CheckCircle2 className="w-3 h-3" />
                          已通关
                        </span>
                      )}
                      {hasCloudAudio && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-sky-500/10 text-sky-400">
                          <Volume2 className="w-2.5 h-2.5" />
                          原声
                        </span>
                      )}
                    </div>

                    <Play className="w-4 h-4 text-sky-400 opacity-75 group-hover:opacity-100 transition shrink-0" />
                  </div>

                  <h3 className="mt-2.5 font-bold text-base group-hover:text-sky-400 transition">
                    {lesson.title}
                  </h3>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    {lesson.zhTitle}
                  </p>

                  {/* 单篇课文四步进度条与点亮徽章 */}
                  <div className="mt-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1">
                        {(
                          [
                            { id: 'warmup', tag: '预热' },
                            { id: 'listen', tag: '盲听' },
                            { id: 'dictation', tag: '盲写' },
                            { id: 'shadowing', tag: '复读' },
                          ] as const
                        ).map((st) => {
                          const ok = lProg.steps[st.id];
                          return (
                            <span
                              key={st.id}
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold transition"
                              style={{
                                backgroundColor: ok
                                  ? 'rgba(16, 185, 129, 0.16)'
                                  : 'var(--bg-secondary)',
                                color: ok ? '#34d399' : 'var(--text-muted)',
                              }}
                            >
                              {st.tag}
                            </span>
                          );
                        })}
                      </div>
                      <span
                        className={`text-[11px] font-mono-code font-bold ${
                          lProg.isCompleted
                            ? 'text-emerald-400'
                            : lProg.isStarted
                            ? 'text-sky-400'
                            : ''
                        }`}
                        style={!lProg.isStarted ? { color: 'var(--text-muted)' } : undefined}
                      >
                        {lProg.percent}%
                      </span>
                    </div>
                    <div
                      className="h-1.5 rounded-full overflow-hidden"
                      style={{ backgroundColor: 'var(--bg-secondary)' }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{
                          width: `${lProg.percent}%`,
                          background: lProg.isCompleted
                            ? 'linear-gradient(90deg, #10b981 0%, #34d399 100%)'
                            : 'linear-gradient(90deg, #0ea5e9 0%, #10b981 100%)',
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div
                  className="mt-3.5 pt-3 border-t flex items-center justify-between text-[11px]"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                >
                  <span className="flex items-center gap-1">
                    <BookOpen className="w-3.5 h-3.5 text-sky-400" />
                    {lesson.sentences.length} 句
                  </span>
                  <div className="flex items-center gap-2">
                    {bestSpeak ? (
                      <span className="text-emerald-400 flex items-center gap-0.5 font-semibold">
                        <Award className="w-3.5 h-3.5" />
                        口语 {bestSpeak}分
                      </span>
                    ) : lProg.isCompleted ? (
                      <span className="text-emerald-400 font-semibold">复习巩固</span>
                    ) : (
                      <span className="flex items-center gap-0.5 text-sky-400 font-medium">
                        <Sparkles className="w-3 h-3" />
                        {lProg.isStarted ? '继续学习' : '立即开练'}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
