import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Flame,
  Headphones,
  PenTool,
  Repeat,
  Zap,
  SlidersHorizontal,
  CheckCircle2,
  Trophy,
  ChevronLeft,
  ChevronRight,
  ArrowRight,
} from 'lucide-react';
import type {
  AccentType,
  BookMeta,
  KokoroVoiceId,
  LessonData,
  MistakeRecord,
  SavedWord,
  StudioMode,
} from '../types/lesson';
import {
  cancelPrefetch,
  prefetchSentences,
  stopAudio,
  subscribePrefetchProgress,
} from '../utils/audioEngine';
import { WarmupListenView } from '../components/studio/WarmupListenView';
import { BlindListenView } from '../components/studio/BlindListenView';
import { SmartDictationView } from '../components/studio/SmartDictationView';
import { ShadowingView } from '../components/studio/ShadowingView';
import type { LessonProgressSummary } from '../utils/progressStats';

interface LessonStudioPageProps {
  bookMeta: BookMeta;
  lesson: LessonData;
  prevLesson?: LessonData | null;
  nextLesson?: LessonData | null;
  audioRevision: number;
  initialMode?: StudioMode;
  voiceId: KokoroVoiceId;
  accent: AccentType;
  speechRate: number;
  savedWords: SavedWord[];
  lessonProgress: LessonProgressSummary;
  onChangeMode?: (mode: StudioMode) => void;
  onChangeRate: (rate: number) => void;
  onOpenSettings: () => void;
  onBack: () => void;
  onNavigateLesson?: (target: LessonData) => void;
  onMarkStepCompleted: (mode: StudioMode) => void;
  onSentenceCompleted: (dictatedWords?: number) => void;
  onSpeakingScore: (score: number) => void;
  onRecordMistake: (
    mistake: Omit<MistakeRecord, 'id' | 'createdAt' | 'reviewCount' | 'nextReviewAt'>
  ) => void;
  onToggleSaveWord: (word: string, contextEn: string, contextZh: string) => void;
}

const STUDIO_MODES: { id: StudioMode; label: string; icon: React.ReactNode }[] = [
  { id: 'warmup', label: '1. 预热', icon: <Flame className="w-4 h-4" /> },
  { id: 'listen', label: '2. 盲听', icon: <Headphones className="w-4 h-4" /> },
  { id: 'dictation', label: '3. 盲写', icon: <PenTool className="w-4 h-4" /> },
  { id: 'shadowing', label: '4. 复读精练', icon: <Repeat className="w-4 h-4" /> },
];

export const LessonStudioPage: React.FC<LessonStudioPageProps> = ({
  bookMeta,
  lesson,
  prevLesson,
  nextLesson,
  audioRevision,
  initialMode = 'warmup',
  voiceId,
  accent,
  speechRate,
  savedWords,
  lessonProgress,
  onChangeMode,
  onChangeRate,
  onOpenSettings,
  onBack,
  onNavigateLesson,
  onMarkStepCompleted,
  onSentenceCompleted,
  onSpeakingScore,
  onRecordMistake,
  onToggleSaveWord,
}) => {
  const [mode, setMode] = useState<StudioMode>(initialMode);
  const [prefetchInfo, setPrefetchInfo] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode, lesson.bookId, lesson.id]);

  // 订阅预缓存进度
  useEffect(() => {
    return subscribePrefetchProgress((info) => {
      if (info) setPrefetchInfo(info);
    });
  }, []);

  // 统一预缓存调度：预热页由 WarmupListenView 亲自调度整篇缓存与拼接，
  // 其他模式才由父容器负责补齐后台预热，彻底消除双重 prefetch 竞态！
  useEffect(() => {
    if (mode === 'warmup') return;
    const targets = lesson.sentences.map((s) => ({ text: s.en, audioUrl: s.audioUrl }));
    if (targets.length === 0) return;

    void prefetchSentences(targets, voiceId, (done, total) => {
      setPrefetchInfo({ done, total });
    });

    return () => {
      cancelPrefetch();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, lesson.bookId, lesson.id, voiceId, audioRevision]);

  const handleSwitchMode = (nextMode: StudioMode) => {
    stopAudio();
    setMode(nextMode);
    onChangeMode?.(nextMode);
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* 极简沉浸顶栏：返回 + 上下课切换 + 偏好设置 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => {
              stopAudio();
              onBack();
            }}
            className="px-3.5 py-2 rounded-xl border text-xs font-medium flex items-center gap-1.5 cursor-pointer hover:opacity-85 transition"
            style={{
              backgroundColor: 'var(--bg-card)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-secondary)',
            }}
          >
            <ArrowLeft className="w-4 h-4" />
            <span>返回</span>
          </button>

          {onNavigateLesson && (prevLesson || nextLesson) && (
            <div
              className="inline-flex items-center rounded-xl border overflow-hidden"
              style={{
                backgroundColor: 'var(--bg-card)',
                borderColor: 'var(--border-color)',
              }}
            >
              <button
                type="button"
                disabled={!prevLesson}
                onClick={() => {
                  if (!prevLesson) return;
                  stopAudio();
                  onNavigateLesson(prevLesson);
                }}
                className="px-2.5 py-2 text-xs flex items-center gap-1 cursor-pointer hover:text-sky-400 disabled:opacity-35 disabled:cursor-not-allowed transition"
                style={{ color: 'var(--text-secondary)' }}
                title={prevLesson ? `上一课：L${prevLesson.id} ${prevLesson.title}` : '已是第一课'}
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">上一课</span>
              </button>
              <span
                className="w-px h-4"
                style={{ backgroundColor: 'var(--border-color)' }}
              />
              <button
                type="button"
                disabled={!nextLesson}
                onClick={() => {
                  if (!nextLesson) return;
                  stopAudio();
                  onNavigateLesson(nextLesson);
                }}
                className="px-2.5 py-2 text-xs flex items-center gap-1 cursor-pointer hover:text-sky-400 disabled:opacity-35 disabled:cursor-not-allowed transition"
                style={{ color: 'var(--text-secondary)' }}
                title={nextLesson ? `下一课：L${nextLesson.id} ${nextLesson.title}` : '已是最后一课'}
              >
                <span className="hidden sm:inline">下一课</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button
            onClick={onOpenSettings}
            className="p-2 rounded-xl border cursor-pointer hover:border-sky-400 hover:text-sky-400 transition"
            style={{
              backgroundColor: 'var(--bg-card)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-secondary)',
            }}
            title="切换朗读偏好、主题与音效"
          >
            <SlidersHorizontal className="w-4 h-4" />
          </button>
        </div>

        <div className="text-right">
          <div className="flex items-center justify-end gap-2">
            <span className="text-[11px] font-bold text-sky-400">
              {bookMeta.shortName} · Lesson {lesson.id}
            </span>
            {prefetchInfo && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/12 text-emerald-400">
                <Zap className="w-3 h-3" />
                {prefetchInfo.done >= prefetchInfo.total
                  ? '全课秒播就绪'
                  : `预热 ${prefetchInfo.done}/${prefetchInfo.total}`}
              </span>
            )}
          </div>
          <h1 className="text-lg sm:text-xl font-extrabold tracking-tight mt-0.5">
            {lesson.title}{' '}
            <span className="font-normal text-sm opacity-70">· {lesson.zhTitle}</span>
          </h1>
          {/* 本课四步学习进度条 */}
          <div className="mt-2 flex items-center gap-2.5 sm:justify-end">
            <div
              className="w-32 sm:w-40 h-2 rounded-full overflow-hidden"
              style={{ backgroundColor: 'var(--bg-secondary)' }}
            >
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{
                  width: `${lessonProgress.percent}%`,
                  background: lessonProgress.isCompleted
                    ? 'linear-gradient(90deg, #10b981 0%, #34d399 100%)'
                    : 'linear-gradient(90deg, #0ea5e9 0%, #10b981 100%)',
                }}
              />
            </div>
            <span
              className={`inline-flex items-center gap-1 text-xs font-mono-code font-bold ${
                lessonProgress.isCompleted ? 'text-emerald-400' : 'text-sky-400'
              }`}
            >
              {lessonProgress.isCompleted && <Trophy className="w-3.5 h-3.5 text-amber-400" />}
              <span>
                {lessonProgress.completedSteps}/4 步 · {lessonProgress.percent}%
              </span>
            </span>
          </div>
        </div>
      </div>

      {/* 清晰 4 步主线分段切换器（手机端采用上下紧凑图标+短字防止折行） */}
      <div
        className="p-1.5 rounded-2xl border grid grid-cols-4 gap-1 sm:gap-1.5"
        style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
      >
        {STUDIO_MODES.map((m) => {
          const active = mode === m.id;
          const stepDone = lessonProgress.steps[m.id];
          return (
            <button
              key={m.id}
              onClick={() => handleSwitchMode(m.id)}
              className={`py-2 sm:py-2.5 px-1.5 sm:px-2 rounded-xl text-[11px] sm:text-sm font-bold flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 cursor-pointer transition relative ${
                active ? 'text-white shadow-md' : 'hover:opacity-85'
              }`}
              style={
                active
                  ? {
                      background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)',
                    }
                  : { color: stepDone ? '#10b981' : 'var(--text-secondary)' }
              }
            >
              {m.icon}
              <span className="truncate max-w-full">{m.label}</span>
              {stepDone && (
                <CheckCircle2
                  className={`w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0 hidden sm:inline ${
                    active ? 'text-white' : 'text-emerald-400'
                  }`}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* 本课四步全通关后的顺滑下一课引导条 */}
      {lessonProgress.isCompleted && nextLesson && onNavigateLesson && (
        <div
          className="px-4 py-3 rounded-2xl border flex flex-wrap items-center justify-between gap-3"
          style={{
            backgroundColor: 'rgba(16, 185, 129, 0.1)',
            borderColor: 'rgba(16, 185, 129, 0.35)',
          }}
        >
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
            <Trophy className="w-4 h-4 text-amber-400 shrink-0" />
            <span>恭喜！本课「预热 · 盲听 · 盲写 · 复读」四步已全部通关</span>
          </div>
          <button
            type="button"
            onClick={() => {
              stopAudio();
              onNavigateLesson(nextLesson);
            }}
            className="px-3.5 py-1.5 rounded-xl text-xs font-bold text-white flex items-center gap-1.5 cursor-pointer shadow-sm"
            style={{ backgroundColor: 'var(--success)' }}
          >
            <span>继续挑战下一课 L{nextLesson.id}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 核心训练工作舞台 */}
      <div className="glass-panel rounded-2xl sm:rounded-3xl p-4 sm:p-7">
        {mode === 'warmup' && (
          <WarmupListenView
            key={`warmup-${lesson.bookId}-${lesson.id}-${audioRevision}`}
            sentences={lesson.sentences}
            voiceId={voiceId}
            accent={accent}
            speechRate={speechRate}
            onChangeRate={onChangeRate}
            onCompleted={() => onMarkStepCompleted('warmup')}
            onNextStep={() => handleSwitchMode('listen')}
          />
        )}

        {mode === 'listen' && (
          <BlindListenView
            sentences={lesson.sentences}
            voiceId={voiceId}
            accent={accent}
            speechRate={speechRate}
            onChangeRate={onChangeRate}
            onSentenceProgress={() => {
              onSentenceCompleted(0);
              onMarkStepCompleted('listen');
            }}
          />
        )}

        {mode === 'dictation' && (
          <SmartDictationView
            bookId={lesson.bookId}
            lessonId={lesson.id}
            sentences={lesson.sentences}
            voiceId={voiceId}
            accent={accent}
            speechRate={speechRate}
            onChangeRate={onChangeRate}
            onSentenceCompleted={(words) => {
              onSentenceCompleted(words);
              onMarkStepCompleted('dictation');
            }}
            onRecordMistake={onRecordMistake}
          />
        )}

        {mode === 'shadowing' && (
          <ShadowingView
            bookId={lesson.bookId}
            lessonId={lesson.id}
            sentences={lesson.sentences}
            voiceId={voiceId}
            accent={accent}
            speechRate={speechRate}
            onChangeRate={onChangeRate}
            savedWords={savedWords}
            onToggleSaveWord={onToggleSaveWord}
            onOverallScore={(overall) => {
              onSpeakingScore(overall);
              onSentenceCompleted(0);
              onMarkStepCompleted('shadowing');
            }}
          />
        )}
      </div>
    </div>
  );
};
