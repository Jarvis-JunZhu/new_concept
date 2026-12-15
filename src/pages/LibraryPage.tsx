import React, { useEffect, useState } from 'react';
import {
  Search,
  Plus,
  Play,
  BookOpen,
  Award,
  Sparkles,
  FilePlus2,
  Pencil,
  Settings2,
  BookPlus,
  CheckCircle2,
  Trophy,
  Cloud,
} from 'lucide-react';
import { findBookMeta, getLessonsForBook, makeLessonKey } from '../config/curriculum';
import { getBookProgressSummary, getLessonProgressSummary } from '../utils/progressStats';
import type { BookId, BookMeta, LessonData, LessonProgress, StudioMode } from '../types/lesson';

interface LibraryPageProps {
  books: BookMeta[];
  activeBook: BookId;
  onChangeBook: (bookId: BookId) => void;
  progressMap: Record<string, LessonProgress>;
  speakingBestScores: Record<string, number>;
  customLessons: Record<string, LessonData>;
  onStartLesson: (lesson: LessonData, mode?: StudioMode) => void;
  onOpenImport: (bookId: BookId, lessonId?: number) => void;
  onEditLesson: (lesson: LessonData) => void;
  onOpenBookConfig: (book?: BookMeta) => void;
  onOpenCloudCatalog: () => void;
}

export const LibraryPage: React.FC<LibraryPageProps> = ({
  books,
  activeBook,
  onChangeBook,
  progressMap,
  speakingBestScores,
  customLessons,
  onStartLesson,
  onOpenImport,
  onEditLesson,
  onOpenBookConfig,
  onOpenCloudCatalog,
}) => {
  const bookMeta = findBookMeta(books, activeBook);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewScope, setViewScope] = useState<'ready' | 'all'>('ready');
  const [activeUnit, setActiveUnit] = useState<number>(1);

  useEffect(() => {
    setActiveUnit(1);
    setSearchQuery('');
  }, [activeBook]);

  const bookLessons = getLessonsForBook(bookMeta, customLessons);
  const activeBookStats = getBookProgressSummary(
    bookMeta,
    customLessons,
    progressMap,
    speakingBestScores
  );
  const readyCount = activeBookStats.readyCount;

  const visibleLessons = bookLessons.filter((l) => {
    if (viewScope === 'ready' && !l.isPlayable) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      return (
        String(l.id).includes(q) ||
        l.title.toLowerCase().includes(q) ||
        l.zhTitle.toLowerCase().includes(q)
      );
    }
    if (viewScope === 'all') {
      return l.unit === activeUnit;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      {/* 标题与教材配置/导入入口 */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">教材与课程库</h1>
          <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
            完全配置驱动：自由新建/编辑任意教材与总课数，或一键导入导出整套课程配置包
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={onOpenCloudCatalog}
            className="px-4 py-2.5 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer shadow-md"
            style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
          >
            <Cloud className="w-4 h-4" />
            <span>从云端勾选教材</span>
          </button>

          <button
            onClick={() => onOpenBookConfig()}
            className="px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:border-sky-400 hover:text-sky-400 transition"
            style={{
              backgroundColor: 'var(--bg-card)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <BookPlus className="w-4 h-4 text-sky-400" />
            <span>本地配置</span>
          </button>

          <button
            onClick={() => onOpenImport(bookMeta.id)}
            className="px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:border-emerald-400 hover:text-emerald-400 transition"
            style={{
              backgroundColor: 'var(--bg-card)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <Plus className="w-4 h-4 text-emerald-400" />
            <span>本地导入</span>
          </button>
        </div>
      </div>

      {/* 动态可配置教材书架（含每本教材学习进度） */}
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
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[11px] font-mono-code text-emerald-400">
                    {bStats.readyCount} 课
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenBookConfig(b);
                    }}
                    className="p-1 rounded-lg opacity-55 hover:opacity-100 hover:bg-sky-500/15 hover:text-sky-400 transition cursor-pointer"
                    title="配置此教材（改名/改课数/删除）"
                  >
                    <Settings2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              <div className="mt-1.5 font-bold text-sm truncate">{b.name}</div>
              <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--text-muted)' }}>
                {b.enName || '自定义课程'} · 共 {b.totalLessons} 课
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
              课 · 可学共 {activeBookStats.readyCount} 课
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

      {/* 搜索与视图过滤 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 p-1 rounded-xl border" style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}>
          <button
            onClick={() => setViewScope('ready')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
              viewScope === 'ready' ? 'text-white' : ''
            }`}
            style={
              viewScope === 'ready'
                ? { backgroundColor: 'var(--accent)' }
                : { color: 'var(--text-secondary)' }
            }
          >
            可立即学习 ({readyCount})
          </button>
          <button
            onClick={() => setViewScope('all')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition ${
              viewScope === 'all' ? 'text-white' : ''
            }`}
            style={
              viewScope === 'all'
                ? { backgroundColor: 'var(--accent)' }
                : { color: 'var(--text-secondary)' }
            }
          >
            全部 {bookMeta.totalLessons} 课目录
          </button>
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

      {/* 全部目录模式下的 Unit 选择 */}
      {viewScope === 'all' && !searchQuery.trim() && (
        <div className="flex flex-wrap gap-2">
          {bookMeta.stages.map((s) => (
            <button
              key={s.unit}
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

      {/* 课程卡片列表 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {visibleLessons.map((lesson) => {
          const key = makeLessonKey(lesson.bookId, lesson.id);
          const bestSpeak = speakingBestScores[key];
          const isCustom = Boolean(customLessons[key]);
          const lProg = getLessonProgressSummary(key, progressMap, speakingBestScores);

          return (
            <div
              key={key}
              onClick={() =>
                lesson.isPlayable
                  ? onStartLesson(lesson, 'warmup')
                  : onOpenImport(lesson.bookId, lesson.id)
              }
              className={`glass-panel rounded-2xl p-4 flex flex-col justify-between cursor-pointer transition hover:-translate-y-0.5 ${
                lesson.isPlayable ? '' : 'opacity-65 hover:opacity-100'
              }`}
              style={
                lProg.isCompleted
                  ? { borderColor: 'rgba(16, 185, 129, 0.45)' }
                  : undefined
              }
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className="px-2 py-0.5 rounded-md text-[11px] font-bold font-mono-code"
                      style={{
                        backgroundColor: lesson.isPlayable
                          ? 'rgba(56,189,248,0.16)'
                          : 'var(--bg-secondary)',
                        color: lesson.isPlayable ? 'var(--accent)' : 'var(--text-muted)',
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
                    {isCustom && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-sky-500/15 text-sky-400">
                        已导入
                      </span>
                    )}
                  </div>

                  {lesson.isPlayable ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditLesson(lesson);
                        }}
                        className="p-1.5 rounded-lg border hover:border-sky-400 hover:text-sky-400 transition cursor-pointer"
                        style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                        title="修改文章正文、译文或标题"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <Play className="w-4 h-4 text-sky-400" />
                    </div>
                  ) : (
                    <FilePlus2 className="w-4 h-4" style={{ color: 'var(--text-muted)' }} />
                  )}
                </div>

                <h3 className="mt-2.5 font-bold text-base">{lesson.title}</h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                  {lesson.zhTitle}
                </p>

                {/* 单篇课文四步进度条与点亮徽章 */}
                {lesson.isPlayable && (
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
                )}
              </div>

              <div
                className="mt-3.5 pt-3 border-t flex items-center justify-between text-[11px]"
                style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
              >
                {lesson.isPlayable ? (
                  <>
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
                  </>
                ) : (
                  <span>点击导入课文正文即可解锁</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
