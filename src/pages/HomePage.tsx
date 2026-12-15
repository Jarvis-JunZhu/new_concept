import React from 'react';
import {
  Play,
  Flame,
  Headphones,
  PenTool,
  Repeat,
  ArrowRight,
  Plus,
  Sparkles,
  Award,
  Pencil,
  CheckCircle2,
  Cloud,
} from 'lucide-react';
import {
  findBookMeta,
  getAllReadyLessons,
  makeLessonKey,
  resolveLesson,
} from '../config/curriculum';
import { getLessonProgressSummary } from '../utils/progressStats';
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
  onOpenImport: (bookId: BookId) => void;
  onEditLesson: (lesson: LessonData) => void;
  onOpenCloudCatalog: () => void;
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
  onOpenImport,
  onEditLesson,
  onOpenCloudCatalog,
}) => {
  const readyLessons = getAllReadyLessons(books, customLessons);
  const candidate = resolveLesson(books, lastStudied.bookId, lastStudied.lessonId, customLessons);
  const heroLesson = (candidate?.isPlayable ? candidate : readyLessons[0]) ?? candidate;
  const heroProgress = heroLesson
    ? getLessonProgressSummary(
        makeLessonKey(heroLesson.bookId, heroLesson.id),
        progressMap,
        speakingBestScores
      )
    : null;

  const goalPct = Math.min(
    100,
    Math.round((stats.todayCompleted / Math.max(1, stats.dailyGoal)) * 100)
  );
  const ringRadius = 32;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - goalPct / 100);

  const quickModes: { id: StudioMode; label: string; desc: string; icon: React.ReactNode; color: string }[] = [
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
      desc: '词槽逐词点亮 · 零挫败感',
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

  return (
    <div className="space-y-8">
      {/* 问候与今日焦点 Hero 主卡 */}
      <section className="glass-panel rounded-3xl p-6 sm:p-8 relative overflow-hidden">
        <div
          className="absolute -right-24 -top-24 w-72 h-72 rounded-full blur-3xl opacity-20 pointer-events-none"
          style={{ background: 'linear-gradient(135deg, #38bdf8, #10b981)' }}
        />

        <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-4 max-w-xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-sky-500/15 text-sky-400 border border-sky-400/25">
              <Sparkles className="w-3.5 h-3.5" />
              <span>
                继续上次学习 · {heroLesson ? findBookMeta(books, heroLesson.bookId).shortName : books[0]?.shortName}
              </span>
            </div>

            {heroLesson ? (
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
            ) : (
              <div>
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight leading-tight">
                  欢迎来到 EchoStudio
                </h1>
                <p className="mt-1.5 text-sm sm:text-base" style={{ color: 'var(--text-secondary)' }}>
                  先从云端勾选你需要的英语教材加载到本地，即可开启沉浸盲听、盲写与复读打分
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {heroLesson ? (
                <button
                  onClick={() => onStartLesson(heroLesson, lastStudied.mode)}
                  className="px-6 py-3 rounded-2xl text-sm font-bold text-white flex items-center gap-2 cursor-pointer transition hover:scale-[1.02] active:scale-[0.99] shadow-lg"
                  style={{
                    background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)',
                    boxShadow: '0 10px 28px -8px rgba(14, 165, 233, 0.5)',
                  }}
                >
                  <Play className="w-4 h-4 fill-white" />
                  <span>一秒进入学习台</span>
                </button>
              ) : (
                <button
                  onClick={onOpenCloudCatalog}
                  className="px-6 py-3 rounded-2xl text-sm font-bold text-white flex items-center gap-2 cursor-pointer shadow-lg"
                  style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
                >
                  <Cloud className="w-4 h-4" />
                  <span>从云端勾选教材</span>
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
                <span>切换其他课文</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 右侧：Apple Watch 风格今日目标环 */}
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
              <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                今日轻松目标
              </div>
              <div className="text-lg font-bold">
                {stats.todayCompleted}{' '}
                <span className="text-xs font-normal" style={{ color: 'var(--text-muted)' }}>
                  / {stats.dailyGoal} 句完成
                </span>
              </div>
              <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {goalPct >= 100
                  ? '今日目标已达成，太棒了！'
                  : '每天练几句，轻松保持语感'}
              </div>
            </div>
          </div>
        </div>

        {/* 四大核心训练快捷直达 */}
        {heroLesson && (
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
                    {stepDone && (
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                    )}
                  </div>
                  <div className="mt-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {stepDone ? '已完成 · 点击随时再练' : m.desc}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* 精选开箱可学课程流 */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold">立即开练 · 已就绪精品课文</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              点击任意卡片直接进入沉浸工作台，支持盲听、词槽盲写、复读与录音打分
            </p>
          </div>
          <button
            onClick={() => onOpenImport(heroLesson?.bookId ?? books[0]?.id ?? 'nce-2')}
            className="px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:opacity-85"
            style={{
              backgroundColor: 'var(--bg-card)',
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            <Plus className="w-3.5 h-3.5 text-sky-400" />
            <span>导入自己的文章</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {readyLessons.map((lesson) => {
            const key = makeLessonKey(lesson.bookId, lesson.id);
            const bestSpeak = speakingBestScores[key];
            const lProg = getLessonProgressSummary(key, progressMap, speakingBestScores);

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
                    <div className="flex items-center gap-1.5">
                      <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-sky-500/15 text-sky-400">
                        {findBookMeta(books, lesson.bookId).shortName} · L{String(lesson.id).padStart(2, '0')}
                      </span>
                      {lProg.isCompleted && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/15 text-emerald-400">
                          <CheckCircle2 className="w-3 h-3" />
                          已通关
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      {bestSpeak ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-400">
                          <Award className="w-3.5 h-3.5" />
                          口语 {bestSpeak}分
                        </span>
                      ) : (
                        <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {lesson.sentences.length} 句
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onEditLesson(lesson);
                        }}
                        className="p-1 rounded-lg border opacity-70 hover:opacity-100 hover:border-sky-400 hover:text-sky-400 transition cursor-pointer"
                        style={{ borderColor: 'var(--border-color)', color: 'var(--text-muted)' }}
                        title="编辑这篇文章"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                    </div>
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
