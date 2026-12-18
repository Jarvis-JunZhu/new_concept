import React, { useMemo, useState } from 'react';
import {
  Play,
  Flame,
  Headphones,
  PenTool,
  Repeat,
  ArrowRight,
  Sparkles,
  Award,
  CheckCircle2,
  Cloud,
  Volume2,
  BookOpen,
} from 'lucide-react';
import {
  findBookMeta,
  getAllReadyLessons,
  getLessonsForBook,
  makeLessonKey,
  resolveLesson,
} from '../config/curriculum';
import { getLessonProgressSummary } from '../utils/progressStats';
import {
  CloudBookPicker,
  type CloudSelectionApplyPayload,
} from '../components/CloudBookPicker';
import type {
  BookId,
  BookMeta,
  LastStudiedRef,
  LessonData,
  LessonProgress,
  StudioMode,
  UserStats,
} from '../types/lesson';

interface HomePageProps {
  books: BookMeta[];
  lastStudied: LastStudiedRef;
  progressMap: Record<string, LessonProgress>;
  speakingBestScores: Record<string, number>;
  customLessons: Record<string, LessonData>;
  stats: UserStats;
  onStartLesson: (lesson: LessonData, mode?: StudioMode) => void;
  onGoLibrary: () => void;
  onOpenCloudCatalog: () => void;
  onApplyCloudSelection: (payload: CloudSelectionApplyPayload) => void;
  onGoAdmin: () => void;
}

export const HomePage: React.FC<HomePageProps> = ({
  books,
  lastStudied,
  progressMap,
  speakingBestScores,
  customLessons,
  stats,
  onStartLesson,
  onGoLibrary,
  onOpenCloudCatalog,
  onApplyCloudSelection,
  onGoAdmin,
}) => {
  const readyLessons = useMemo(
    () => getAllReadyLessons(books, customLessons),
    [books, customLessons]
  );

  const [filterBookId, setFilterBookId] = useState<BookId | 'all'>('all');

  // 严格只从本地已真实缓存的可学课文中选取焦点课，绝不回退到未缓存空壳课
  const candidate = resolveLesson(
    books,
    lastStudied.bookId,
    lastStudied.lessonId,
    customLessons
  );
  const heroLesson = candidate ?? readyLessons[0] ?? null;

  const heroKey = heroLesson ? makeLessonKey(heroLesson.bookId, heroLesson.id) : '';
  const heroProgress = heroLesson
    ? getLessonProgressSummary(heroKey, progressMap, speakingBestScores)
    : null;

  // 智能推荐下一步模式与下一课
  const recommendedMode: StudioMode = useMemo(() => {
    if (!heroProgress) return lastStudied.mode;
    const order: StudioMode[] = ['warmup', 'listen', 'dictation', 'shadowing'];
    const firstUndone = order.find((m) => !heroProgress.steps[m]);
    return firstUndone ?? lastStudied.mode;
  }, [heroProgress, lastStudied.mode]);

  const nextRecommendedLesson = useMemo(() => {
    if (!heroLesson) return null;
    const book = books.find((b) => b.id === heroLesson.bookId);
    if (!book) return null;
    const siblings = getLessonsForBook(book, customLessons);
    const idx = siblings.findIndex((l) => l.id === heroLesson.id);
    if (idx !== -1 && idx + 1 < siblings.length) {
      return siblings[idx + 1];
    }
    return null;
  }, [heroLesson, books, customLessons]);

  const goalPct = Math.min(
    100,
    Math.round((stats.todayCompleted / Math.max(1, stats.dailyGoal)) * 100)
  );
  const ringRadius = 32;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - goalPct / 100);

  const quickModes: {
    id: StudioMode;
    label: string;
    desc: string;
    icon: React.ReactNode;
    color: string;
  }[] = [
    {
      id: 'warmup',
      label: '1. 预热盲听',
      desc: '整篇连贯磨耳 · 自动缓存',
      icon: <Flame className="w-4 h-4" />,
      color: 'text-amber-400',
    },
    {
      id: 'listen',
      label: '2. 盲听跟读',
      desc: '纯词块对错遗漏 · 无字盲练',
      icon: <Headphones className="w-4 h-4" />,
      color: 'text-sky-400',
    },
    {
      id: 'dictation',
      label: '3. 智能盲写',
      desc: '三关递进闯关 · 零挫败感',
      icon: <PenTool className="w-4 h-4" />,
      color: 'text-emerald-400',
    },
    {
      id: 'shadowing',
      label: '4. 复读打分',
      desc: '先读后评 · 整篇录音合成',
      icon: <Repeat className="w-4 h-4" />,
      color: 'text-purple-400',
    },
  ];

  const modeNameMap: Record<StudioMode, string> = {
    warmup: '1. 预热盲听',
    listen: '2. 盲听跟读',
    dictation: '3. 智能盲写',
    shadowing: '4. 复读打分',
  };

  // ==================== 空缓存状态：必须先从云端勾选教材后才加载显示 ====================
  if (books.length === 0 || !heroLesson) {
    return (
      <div className="space-y-6">
        <section className="glass-panel rounded-3xl p-6 sm:p-8 relative overflow-hidden">
          <div
            className="absolute -right-24 -top-24 w-72 h-72 rounded-full blur-3xl opacity-20 pointer-events-none"
            style={{ background: 'linear-gradient(135deg, #38bdf8, #10b981)' }}
          />
          <div className="relative space-y-4">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-sky-500/15 text-sky-400 border border-sky-400/25">
              <Cloud className="w-3.5 h-3.5" />
              <span>云端驱动 · 按需勾选缓存</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
              欢迎来到 EchoStudio 英语精练台
            </h1>
            <p className="text-sm max-w-2xl leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              你当前本地尚未加载任何教材。请在下方<strong>勾选你想学习的云端教材</strong>并加载到本地书架，即可开启「连贯预热 → 盲听跟读 → 三关盲写 → 复读合成」四步闭环训练。
            </p>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2">
              {quickModes.map((m) => (
                <div
                  key={m.id}
                  className="p-3 rounded-2xl border"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--bg-secondary) 65%, transparent)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold">
                    <span className={m.color}>{m.icon}</span>
                    <span>{m.label}</span>
                  </div>
                  <div className="text-[11px] mt-1" style={{ color: 'var(--text-muted)' }}>
                    {m.desc}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* 直接内嵌云端教材勾选面板，一步到位 */}
        <section className="glass-panel rounded-3xl overflow-hidden flex flex-col">
          <div
            className="px-5 py-4 border-b flex items-center gap-2.5"
            style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
          >
            <BookOpen className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="font-bold text-base">第一步：从云端书城勾选教材加载到本地</h2>
              <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                未勾选的教材不会占用本地空间，也不会在你的书架中显示
              </p>
            </div>
          </div>
          <CloudBookPicker
            installedBooks={books}
            cachedLessons={customLessons}
            onApplySelection={onApplyCloudSelection}
            onGoAdmin={onGoAdmin}
          />
        </section>
      </div>
    );
  }

  const effectiveFilter =
    filterBookId === 'all' || books.some((b) => b.id === filterBookId) ? filterBookId : 'all';
  const displayedLessons =
    effectiveFilter === 'all'
      ? readyLessons
      : readyLessons.filter((l) => l.bookId === effectiveFilter);

  const heroBookMeta = findBookMeta(books, heroLesson.bookId);
  const heroHasCloudAudio = heroLesson.sentences.some((s) => Boolean(s.audioUrl));

  return (
    <div className="space-y-8">
      {/* 今日焦点 Hero 主卡 */}
      <section className="glass-panel rounded-3xl p-6 sm:p-8 relative overflow-hidden">
        <div
          className="absolute -right-24 -top-24 w-72 h-72 rounded-full blur-3xl opacity-20 pointer-events-none"
          style={{ background: 'linear-gradient(135deg, #38bdf8, #10b981)' }}
        />

        <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-4 max-w-xl">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-sky-500/15 text-sky-400 border border-sky-400/25">
                <Sparkles className="w-3.5 h-3.5" />
                <span>当前在学 · {heroBookMeta.shortName}</span>
              </div>
              {heroHasCloudAudio && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-400">
                  <Volume2 className="w-3 h-3" />
                  云端高清原声
                </span>
              )}
            </div>

            <div className="space-y-2.5">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight leading-tight">
                {heroLesson.title}
              </h1>
              <p className="text-sm sm:text-base" style={{ color: 'var(--text-secondary)' }}>
                Lesson {heroLesson.id} · {heroLesson.zhTitle} · 共 {heroLesson.sentences.length} 句地道表达
              </p>
              {heroProgress && (
                <div className="flex items-center gap-3 pt-0.5 max-w-sm">
                  <div
                    className="flex-1 h-2 rounded-full overflow-hidden"
                    style={{ backgroundColor: 'var(--bg-secondary)' }}
                  >
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${heroProgress.percent}%`,
                        background: 'linear-gradient(90deg, #0ea5e9 0%, #10b981 100%)',
                      }}
                    />
                  </div>
                  <span className="text-xs font-mono-code font-bold text-emerald-400 shrink-0">
                    本课进度 {heroProgress.percent}% ({heroProgress.completedSteps}/4)
                  </span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                onClick={() => onStartLesson(heroLesson, recommendedMode)}
                className="px-6 py-3 rounded-2xl text-sm font-bold text-white flex items-center gap-2 cursor-pointer transition hover:scale-[1.02] active:scale-[0.99] shadow-lg"
                style={{
                  background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)',
                  boxShadow: '0 10px 28px -8px rgba(14, 165, 233, 0.5)',
                }}
              >
                <Play className="w-4 h-4 fill-white" />
                <span>
                  {heroProgress?.isCompleted
                    ? '回顾本课训练'
                    : heroProgress?.isStarted
                    ? `继续 ${modeNameMap[recommendedMode]}`
                    : '开始第 1 步：预热盲听'}
                </span>
              </button>

              {heroProgress?.isCompleted && nextRecommendedLesson && (
                <button
                  onClick={() => onStartLesson(nextRecommendedLesson, 'warmup')}
                  className="px-4 py-3 rounded-2xl border text-sm font-bold text-emerald-400 flex items-center gap-1.5 cursor-pointer hover:bg-emerald-500/10 transition"
                  style={{ borderColor: 'rgba(16, 185, 129, 0.45)' }}
                >
                  <span>下一课 L{nextRecommendedLesson.id}</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}

              <button
                onClick={onGoLibrary}
                className="px-4 py-3 rounded-2xl border text-sm font-medium flex items-center gap-1.5 cursor-pointer hover:opacity-85 transition"
                style={{
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-secondary)',
                }}
              >
                <span>我的书架 ({books.length}本)</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 右侧：今日目标环 */}
          <div
            className="p-5 rounded-2xl border flex items-center gap-5 shrink-0"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-primary) 55%, transparent)',
              borderColor: 'var(--border-color)',
            }}
          >
            <div className="relative w-20 h-20 flex items-center justify-center">
              <svg className="w-20 h-20 -rotate-90" viewBox="0 0 80 80">
                <circle
                  cx="40"
                  cy="40"
                  r={ringRadius}
                  fill="none"
                  stroke="rgba(148,163,184,0.18)"
                  strokeWidth="7"
                />
                <circle
                  cx="40"
                  cy="40"
                  r={ringRadius}
                  fill="none"
                  stroke="url(#goalGrad)"
                  strokeWidth="7"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  className="transition-all duration-700 ease-out"
                />
                <defs>
                  <linearGradient id="goalGrad" x1="0%" y1="0%" x2="100%" y2="0%">
                    <stop offset="0%" stopColor="#38bdf8" />
                    <stop offset="100%" stopColor="#10b981" />
                  </linearGradient>
                </defs>
              </svg>
              <div className="absolute text-center">
                <div className="text-sm font-extrabold font-mono-code">{goalPct}%</div>
              </div>
            </div>

            <div className="space-y-1">
              <div
                className="text-xs font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                今日学习目标
              </div>
              <div className="text-lg font-bold">
                {stats.todayCompleted}{' '}
                <span className="text-xs font-normal" style={{ color: 'var(--text-muted)' }}>
                  / {stats.dailyGoal} 句完成
                </span>
              </div>
              <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {goalPct >= 100 ? '今日目标已达成，太棒了！' : '每天精练几句，稳步建立英语语感'}
              </div>
            </div>
          </div>
        </div>

        {/* 四大核心训练快捷直达 */}
        <div
          className="mt-7 pt-5 border-t grid grid-cols-2 lg:grid-cols-4 gap-3"
          style={{ borderColor: 'var(--border-color)' }}
        >
          {quickModes.map((m) => {
            const stepDone = Boolean(heroProgress?.steps[m.id]);
            return (
              <button
                key={m.id}
                onClick={() => onStartLesson(heroLesson, m.id)}
                className="p-3.5 rounded-2xl border text-left transition cursor-pointer hover:-translate-y-0.5"
                style={{
                  backgroundColor: 'color-mix(in srgb, var(--bg-secondary) 65%, transparent)',
                  borderColor: stepDone ? 'rgba(16, 185, 129, 0.45)' : 'var(--border-color)',
                }}
              >
                <div className="flex items-center justify-between gap-2 font-semibold text-sm">
                  <div className="flex items-center gap-2">
                    <span className={m.color}>{m.icon}</span>
                    <span>{m.label}</span>
                  </div>
                  {stepDone && <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />}
                </div>
                <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {stepDone ? '已完成 · 点击随时再练' : m.desc}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 本地已缓存课文列表 */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-bold">已加载到本地的课文 ({displayedLessons.length})</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              仅展示你已从云端勾选并缓存到本地的教材内容，点击即可沉浸精练
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {books.length > 1 && (
              <div
                className="inline-flex p-1 rounded-xl border gap-1 overflow-x-auto no-scrollbar"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
              >
                <button
                  type="button"
                  onClick={() => setFilterBookId('all')}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                    effectiveFilter === 'all' ? 'text-white' : ''
                  }`}
                  style={
                    effectiveFilter === 'all'
                      ? { backgroundColor: 'var(--accent)' }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  全部 ({readyLessons.length})
                </button>
                {books.map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => setFilterBookId(b.id)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                      effectiveFilter === b.id ? 'text-white' : ''
                    }`}
                    style={
                      effectiveFilter === b.id
                        ? { backgroundColor: 'var(--accent)' }
                        : { color: 'var(--text-secondary)' }
                    }
                  >
                    {b.shortName}
                  </button>
                ))}
              </div>
            )}

            <button
              onClick={onOpenCloudCatalog}
              className="px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:border-sky-400 hover:text-sky-400 transition"
              style={{
                backgroundColor: 'var(--bg-card)',
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              <Cloud className="w-3.5 h-3.5 text-sky-400" />
              <span>云端书城 · 增删教材</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {displayedLessons.map((lesson) => {
            const key = makeLessonKey(lesson.bookId, lesson.id);
            const bestSpeak = speakingBestScores[key];
            const lProg = getLessonProgressSummary(key, progressMap, speakingBestScores);
            const hasCloudAudio = lesson.sentences.some((s) => Boolean(s.audioUrl));

            return (
              <div
                key={key}
                onClick={() => onStartLesson(lesson, 'warmup')}
                className="glass-panel rounded-2xl p-5 flex flex-col justify-between cursor-pointer transition hover:-translate-y-1 group"
                style={
                  lProg.isCompleted ? { borderColor: 'rgba(16, 185, 129, 0.45)' } : undefined
                }
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-sky-500/15 text-sky-400">
                        {findBookMeta(books, lesson.bookId).shortName} · L
                        {String(lesson.id).padStart(2, '0')}
                      </span>
                      {lProg.isCompleted && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-400">
                          <CheckCircle2 className="w-3 h-3" />
                          已通关
                        </span>
                      )}
                      {hasCloudAudio && (
                        <span
                          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-sky-500/10 text-sky-400"
                          title="支持云端高清原声直连播放"
                        >
                          <Volume2 className="w-2.5 h-2.5" />
                          原声
                        </span>
                      )}
                    </div>

                    {bestSpeak ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-400 shrink-0">
                        <Award className="w-3.5 h-3.5" />
                        {bestSpeak}分
                      </span>
                    ) : (
                      <span className="text-[11px] shrink-0" style={{ color: 'var(--text-muted)' }}>
                        {lesson.sentences.length} 句
                      </span>
                    )}
                  </div>

                  <h3 className="mt-3 font-bold text-base group-hover:text-sky-400 transition">
                    {lesson.title}
                  </h3>
                  <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
                    {lesson.zhTitle}
                  </p>

                  {/* 卡片内四步学习进度条 */}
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
                              className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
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
                  className="mt-4 pt-3 border-t flex items-center justify-between text-xs"
                  style={{ borderColor: 'var(--border-color)' }}
                >
                  <span style={{ color: 'var(--text-muted)' }}>
                    {lProg.isCompleted
                      ? '四步全部通关'
                      : lProg.isStarted
                      ? `已完成 ${lProg.completedSteps}/4 步`
                      : '四步全开放'}
                  </span>
                  <span className="font-semibold text-sky-400 flex items-center gap-1">
                    <span>{lProg.isStarted ? '继续学习' : '开始学习'}</span>
                    <ArrowRight className="w-3.5 h-3.5 transition group-hover:translate-x-0.5" />
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
};
