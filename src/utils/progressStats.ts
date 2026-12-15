import { getLessonsForBook, makeLessonKey } from '../config/curriculum';
import type { BookMeta, LessonData, LessonProgress, StudioMode } from '../types/lesson';

export interface LessonProgressSummary {
  steps: Record<StudioMode, boolean>;
  completedSteps: number;
  totalSteps: 4;
  percent: number;
  isStarted: boolean;
  isCompleted: boolean;
}

export interface BookProgressSummary {
  readyCount: number;
  startedLessons: number;
  completedLessons: number;
  averagePercent: number;
}

/**
 * 计算单篇课文的四步学习进度（1.预热 / 2.盲听 / 3.盲写 / 4.复读精练）
 * 向下兼容旧存档中的 stages.dictation.completed 与 speakingBestScores
 */
export function getLessonProgressSummary(
  lessonKey: string,
  progressMap: Record<string, LessonProgress>,
  speakingBestScores: Record<string, number>
): LessonProgressSummary {
  const prog = progressMap[lessonKey];
  const sp = prog?.studioProgress;
  const bestSpeak = speakingBestScores[lessonKey] ?? 0;

  const steps: Record<StudioMode, boolean> = {
    warmup: Boolean(sp?.warmup),
    listen: Boolean(sp?.listen),
    dictation: Boolean(sp?.dictation || prog?.stages?.dictation?.completed),
    shadowing: Boolean(sp?.shadowing || bestSpeak > 0),
  };

  const completedSteps = (Object.values(steps) as boolean[]).filter(Boolean).length;
  const percent = Math.round((completedSteps / 4) * 100);

  return {
    steps,
    completedSteps,
    totalSteps: 4,
    percent,
    isStarted: completedSteps > 0,
    isCompleted: completedSteps === 4,
  };
}

/**
 * 计算单本教材的总体学习进度（已开始课数、已通关课数、全册综合进度百分比）
 */
export function getBookProgressSummary(
  book: BookMeta,
  customLessons: Record<string, LessonData>,
  progressMap: Record<string, LessonProgress>,
  speakingBestScores: Record<string, number>
): BookProgressSummary {
  const readyLessons = getLessonsForBook(book, customLessons).filter((l) => l.isPlayable);
  const readyCount = readyLessons.length;
  if (readyCount === 0) {
    return {
      readyCount: 0,
      startedLessons: 0,
      completedLessons: 0,
      averagePercent: 0,
    };
  }

  let startedLessons = 0;
  let completedLessons = 0;
  let totalPercent = 0;

  for (const lesson of readyLessons) {
    const key = makeLessonKey(lesson.bookId, lesson.id);
    const summary = getLessonProgressSummary(key, progressMap, speakingBestScores);
    if (summary.isStarted) startedLessons++;
    if (summary.isCompleted) completedLessons++;
    totalPercent += summary.percent;
  }

  return {
    readyCount,
    startedLessons,
    completedLessons,
    averagePercent: Math.round(totalPercent / readyCount),
  };
}
