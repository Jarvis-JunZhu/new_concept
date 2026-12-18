import {
  DEFAULT_BOOKS,
  filterCachedBooksAndLessons,
  makeLessonKey,
} from '../config/curriculum';
import type { AppState, BookId, LessonData, LessonProgress, StageRecord } from '../types/lesson';

export { makeLessonKey };

const STORAGE_KEY = 'echostudio_state_v3';
const LEGACY_V2_KEY = 'nce_all_books_quest_state_v2';
const LEGACY_V1_KEY = 'nce2_hardcore_quest_state_v1';

export function getTodayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

const emptyStage = (): StageRecord => ({
  completed: false,
  bestAccuracy: 0,
  stars: 0,
});

export function createInitialLessonProgress(
  bookId: BookId,
  lessonId: number,
  unlocked = true
): LessonProgress {
  return {
    bookId,
    lessonId,
    unlocked,
    srsStep: 0,
    stages: {
      dictation: emptyStage(),
      grammar: emptyStage(),
      recall: emptyStage(),
      boss: emptyStage(),
    },
  };
}

function normalizeLegacyBookId(rawId: unknown): BookId {
  if (typeof rawId === 'number') return `nce-${rawId}`;
  if (typeof rawId === 'string') {
    if (/^[1-4]$/.test(rawId)) return `nce-${rawId}`;
    return rawId;
  }
  return 'nce-2';
}

function normalizeStudioMode(rawMode: unknown): AppState['lastStudied']['mode'] {
  if (rawMode === 'warmup' || rawMode === 'listen' || rawMode === 'dictation' || rawMode === 'shadowing') {
    return rawMode;
  }
  if (rawMode === 'speak') return 'shadowing';
  return 'warmup';
}

export function createInitialState(): AppState {
  const today = getTodayStr();
  return {
    // 严格遵循云端按需勾选原则：初始不预置任何未缓存的空壳教材
    activeBook: '',
    books: [],
    theme: 'dark',
    accent: 'en-GB',
    voiceId: 'bf_emma',
    speechRate: 1.0,
    soundFxEnabled: true,
    lastStudied: {
      bookId: '',
      lessonId: 1,
      mode: 'warmup',
    },
    progress: {},
    speakingBestScores: {},
    mistakes: [],
    savedWords: [],
    stats: {
      totalDictatedWords: 0,
      totalListeningSeconds: 0,
      streakDays: 1,
      lastStudyDate: today,
      dailyGoal: 8,
      todayCompleted: 0,
      todayDate: today,
      totalSpokenCount: 0,
    },
    customLessons: {},
  };
}

export function loadAppState(): AppState {
  const base = createInitialState();
  const today = getTodayStr();

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppState>;
      const mergedStats = { ...base.stats, ...(parsed.stats ?? {}) };
      if (mergedStats.todayDate !== today) {
        mergedStats.todayCompleted = 0;
        mergedStats.todayDate = today;
      }

      const rawBooks = Array.isArray(parsed.books) ? parsed.books : [];
      const sanitized = filterCachedBooksAndLessons(rawBooks, parsed.customLessons ?? {});
      const books = sanitized.books;
      const activeBook =
        parsed.activeBook && books.some((b) => b.id === parsed.activeBook)
          ? parsed.activeBook
          : books[0]?.id ?? '';

      return {
        ...base,
        ...parsed,
        books,
        activeBook,
        lastStudied: parsed.lastStudied
          ? {
              ...parsed.lastStudied,
              bookId: books.some((b) => b.id === parsed.lastStudied?.bookId)
                ? parsed.lastStudied.bookId
                : activeBook,
              mode: normalizeStudioMode(parsed.lastStudied.mode),
            }
          : base.lastStudied,
        stats: mergedStats,
        progress: parsed.progress ?? {},
        speakingBestScores: parsed.speakingBestScores ?? {},
        mistakes: Array.isArray(parsed.mistakes) ? parsed.mistakes : [],
        savedWords: Array.isArray(parsed.savedWords) ? parsed.savedWords : [],
        customLessons: sanitized.customLessons,
      };
    }

    // 平滑迁移旧版 v2 存档（保留用户已导入的全部课文、生词、错题与口语最高分）
    const v2Raw = localStorage.getItem(LEGACY_V2_KEY);
    if (v2Raw) {
      const legacy = JSON.parse(v2Raw) as Record<string, unknown>;
      const migratedCustom: Record<string, LessonData> = {};
      const oldCustom = (legacy.customLessons ?? {}) as Record<string, LessonData>;
      Object.values(oldCustom).forEach((l) => {
        if (!l) return;
        const bId = normalizeLegacyBookId(l.bookId);
        migratedCustom[makeLessonKey(bId, l.id)] = { ...l, bookId: bId };
      });

      const migratedProgress: Record<string, LessonProgress> = {};
      const oldProg = (legacy.progress ?? {}) as Record<string, LessonProgress>;
      Object.values(oldProg).forEach((p) => {
        if (!p) return;
        if (!p.nextReviewAt && !p.stages?.dictation?.completed && !p.stages?.boss?.completed) {
          return;
        }
        const bId = normalizeLegacyBookId(p.bookId);
        migratedProgress[makeLessonKey(bId, p.lessonId)] = { ...p, bookId: bId };
      });

      const migratedSpeak: Record<string, number> = {};
      const oldSpeak = (legacy.speakingBestScores ?? {}) as Record<string, number>;
      Object.entries(oldSpeak).forEach(([k, score]) => {
        const parts = k.split('-');
        if (parts.length === 2) {
          migratedSpeak[makeLessonKey(normalizeLegacyBookId(parts[0]), Number(parts[1]))] = score;
        }
      });

      const oldLast = legacy.lastStudied as { bookId?: unknown; lessonId?: number; mode?: AppState['lastStudied']['mode'] } | undefined;

      const sanitizedV2 = filterCachedBooksAndLessons(
        DEFAULT_BOOKS.map((b) => ({ ...b, stages: b.stages.map((s) => ({ ...s })) })),
        migratedCustom
      );
      const v2Active =
        sanitizedV2.books.find((b) => b.id === normalizeLegacyBookId(legacy.activeBook))?.id ??
        sanitizedV2.books[0]?.id ??
        '';

      return {
        ...base,
        books: sanitizedV2.books,
        activeBook: v2Active,
        theme: (legacy.theme as AppState['theme']) ?? base.theme,
        accent: (legacy.accent as AppState['accent']) ?? base.accent,
        voiceId: (legacy.voiceId as AppState['voiceId']) ?? base.voiceId,
        speechRate: (legacy.speechRate as number) ?? base.speechRate,
        soundFxEnabled: (legacy.soundFxEnabled as boolean) ?? true,
        lastStudied: oldLast
          ? {
              bookId: v2Active,
              lessonId: oldLast.lessonId ?? 1,
              mode: normalizeStudioMode(oldLast.mode),
            }
          : base.lastStudied,
        progress: migratedProgress,
        speakingBestScores: migratedSpeak,
        customLessons: sanitizedV2.customLessons,
        mistakes: Array.isArray(legacy.mistakes)
          ? legacy.mistakes.map((m: Record<string, unknown>) => ({
              ...m,
              bookId: normalizeLegacyBookId(m.bookId),
            })) as AppState['mistakes']
          : [],
        savedWords: Array.isArray(legacy.savedWords)
          ? legacy.savedWords.map((w: Record<string, unknown>) => ({
              ...w,
              bookId: normalizeLegacyBookId(w.bookId),
            })) as AppState['savedWords']
          : [],
        stats: { ...base.stats, ...((legacy.stats as object) ?? {}) },
      };
    }

    // 兼容迁移更早的 v1 存档
    const v1Raw = localStorage.getItem(LEGACY_V1_KEY);
    if (v1Raw) {
      const legacy = JSON.parse(v1Raw) as Record<string, unknown>;
      return {
        ...base,
        theme: (legacy.theme as AppState['theme']) ?? base.theme,
        voiceId: (legacy.voiceId as AppState['voiceId']) ?? base.voiceId,
        stats: { ...base.stats, ...((legacy.stats as object) ?? {}) },
      };
    }
  } catch {
    // 忽略异常
  }
  return base;
}

export function saveAppState(state: AppState): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 忽略异常
  }
}
