import React, { useEffect, useMemo, useState } from 'react';
import { AppShell, type ShellTab } from './components/AppShell';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { ReviewHubPage } from './pages/ReviewHubPage';
import { LessonStudioPage } from './pages/LessonStudioPage';
import { CloudCatalogModal } from './components/CloudCatalogModal';
import type { CloudSelectionApplyPayload } from './components/CloudBookPicker';
import { AdminConsolePage } from './pages/AdminConsolePage';
import {
  filterCachedBooksAndLessons,
  findBookMeta,
  getAllReadyLessons,
  getLessonsForBook,
  makeLessonKey,
  resolveLesson,
} from './config/curriculum';
import {
  KOKORO_VOICES,
  type AppState,
  type BookId,
  type BookMeta,
  type KokoroVoiceId,
  type LessonData,
  type MistakeRecord,
  type SavedWord,
  type StudioMode,
} from './types/lesson';
import {
  createInitialLessonProgress,
  getTodayStr,
  loadAppState,
  saveAppState,
} from './utils/storage';
import { computeNextReview, isDueForReview, type SrsFeedback } from './utils/srsEngine';
import {
  getModelState,
  stopAudio,
  subscribeModelState,
  type KokoroModelState,
} from './utils/audioEngine';
import { subscribeAudioCacheCount } from './utils/audioCache';
import { setSoundFxEnabled } from './utils/soundFx';
import { getLessonProgressSummary } from './utils/progressStats';
import { fetchCloudBookBundle } from './utils/cloudApi';

export const App: React.FC = () => {
  const [state, setState] = useState<AppState>(() => loadAppState());
  const [activeTab, setActiveTab] = useState<ShellTab>('home');
  const [studioSession, setStudioSession] = useState<{
    lesson: LessonData;
    mode: StudioMode;
  } | null>(null);
  const [audioRevision, setAudioRevision] = useState<number>(0);
  const [studioSettingsOpen, setStudioSettingsOpen] = useState<boolean>(false);
  const [cloudCatalogOpen, setCloudCatalogOpen] = useState<boolean>(false);
  const [syncingBookId, setSyncingBookId] = useState<BookId | null>(null);

  const [modelState, setModelState] = useState<KokoroModelState>(() => getModelState());
  const [cachedAudioCount, setCachedAudioCount] = useState<number>(0);

  useEffect(() => {
    const unsubModel = subscribeModelState(setModelState);
    const unsubCache = subscribeAudioCacheCount(setCachedAudioCount);
    return () => {
      unsubModel();
      unsubCache();
    };
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', state.theme);
    setSoundFxEnabled(state.soundFxEnabled);
    saveAppState(state);
  }, [state]);

  const allCachedLessons = useMemo(
    () => getAllReadyLessons(state.books, state.customLessons),
    [state.books, state.customLessons]
  );

  // 仅统计当前本地已勾选缓存教材中的到期复习数，确保角标与列表完全一致
  const dueReviewCount = useMemo(
    () =>
      Object.values(state.progress).filter(
        (p) =>
          isDueForReview(p.nextReviewAt) &&
          Boolean(resolveLesson(state.books, p.bookId, p.lessonId, state.customLessons))
      ).length,
    [state.progress, state.books, state.customLessons]
  );
  const reviewBadgeCount = dueReviewCount + state.mistakes.length;

  const updateDailyStats = (prevStats: AppState['stats'], dictatedWords = 0): AppState['stats'] => {
    const today = getTodayStr();
    const isSameDay = prevStats.lastStudyDate === today;
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const streakDays = isSameDay
      ? prevStats.streakDays
      : prevStats.lastStudyDate === yesterday
      ? prevStats.streakDays + 1
      : 1;

    const todayCompleted = prevStats.todayDate === today ? prevStats.todayCompleted + 1 : 1;

    return {
      ...prevStats,
      streakDays,
      lastStudyDate: today,
      todayDate: today,
      todayCompleted,
      totalDictatedWords: prevStats.totalDictatedWords + dictatedWords,
    };
  };

  const handleStartLesson = (lesson: LessonData, mode: StudioMode = 'warmup') => {
    if (!lesson.sentences || lesson.sentences.length === 0) return;
    stopAudio();
    setStudioSession({ lesson, mode });
    setState((prev) => ({
      ...prev,
      activeBook: lesson.bookId,
      lastStudied: {
        bookId: lesson.bookId,
        lessonId: lesson.id,
        mode,
      },
    }));
  };

  const handleRecordMistake = (
    item: Omit<MistakeRecord, 'id' | 'createdAt' | 'reviewCount' | 'nextReviewAt'>
  ) => {
    setState((prev) => {
      const exists = prev.mistakes.some(
        (m) =>
          m.bookId === item.bookId &&
          m.lessonId === item.lessonId &&
          m.expected === item.expected
      );
      if (exists) return prev;
      const now = Date.now();
      const newMistake: MistakeRecord = {
        ...item,
        id: `${item.bookId}-${item.lessonId}-${now}-${Math.random().toString(36).slice(2, 6)}`,
        createdAt: now,
        reviewCount: 0,
        nextReviewAt: now + 86400000,
      };
      return {
        ...prev,
        mistakes: [newMistake, ...prev.mistakes],
      };
    });
  };

  const handleToggleSaveWord = (
    bookId: BookId,
    lessonId: number,
    word: string,
    contextEn: string,
    contextZh: string
  ) => {
    setState((prev) => {
      const lower = word.toLowerCase();
      const exists = prev.savedWords.some((w) => w.word.toLowerCase() === lower);
      if (exists) {
        return {
          ...prev,
          savedWords: prev.savedWords.filter((w) => w.word.toLowerCase() !== lower),
        };
      }
      const nextWord: SavedWord = {
        id: `${lower}-${Date.now()}`,
        word,
        contextEn,
        contextZh,
        bookId,
        lessonId,
        createdAt: Date.now(),
      };
      return {
        ...prev,
        savedWords: [nextWord, ...prev.savedWords],
      };
    });
  };

  const handleMarkStudioStep = (bookId: BookId, lessonId: number, mode: StudioMode) => {
    const key = makeLessonKey(bookId, lessonId);
    setState((prev) => {
      const currProg = prev.progress[key] ?? createInitialLessonProgress(bookId, lessonId, true);
      if (currProg.studioProgress?.[mode]) return prev;
      return {
        ...prev,
        progress: {
          ...prev.progress,
          [key]: {
            ...currProg,
            nextReviewAt: currProg.nextReviewAt ?? computeNextReview(0, 'good').nextReviewAt,
            studioProgress: {
              ...currProg.studioProgress,
              [mode]: true,
            },
          },
        },
      };
    });
  };

  const handleSentenceCompleted = (bookId: BookId, lessonId: number, dictatedWords = 0) => {
    const key = makeLessonKey(bookId, lessonId);
    setState((prev) => {
      const currProg = prev.progress[key] ?? createInitialLessonProgress(bookId, lessonId, true);
      const nextProg = {
        ...currProg,
        nextReviewAt: currProg.nextReviewAt ?? computeNextReview(0, 'good').nextReviewAt,
        stages: {
          ...currProg.stages,
          dictation:
            dictatedWords > 0
              ? {
                  ...currProg.stages.dictation,
                  completed: true,
                  bestAccuracy: Math.max(currProg.stages.dictation.bestAccuracy, 90),
                  lastAttemptAt: Date.now(),
                }
              : currProg.stages.dictation,
        },
      };

      return {
        ...prev,
        stats: updateDailyStats(prev.stats, dictatedWords),
        progress: { ...prev.progress, [key]: nextProg },
      };
    });
  };

  const handleSpeakingScore = (bookId: BookId, lessonId: number, score: number) => {
    const key = makeLessonKey(bookId, lessonId);
    setState((prev) => ({
      ...prev,
      speakingBestScores: {
        ...prev.speakingBestScores,
        [key]: Math.max(prev.speakingBestScores[key] ?? 0, score),
      },
      stats: {
        ...prev.stats,
        totalSpokenCount: prev.stats.totalSpokenCount + 1,
      },
    }));
  };

  const handleReviewFeedback = (bookId: BookId, lessonId: number, feedback: SrsFeedback) => {
    const key = makeLessonKey(bookId, lessonId);
    setState((prev) => {
      const currProg = prev.progress[key] ?? createInitialLessonProgress(bookId, lessonId, true);
      const res = computeNextReview(currProg.srsStep, feedback);
      return {
        ...prev,
        progress: {
          ...prev.progress,
          [key]: {
            ...currProg,
            srsStep: res.nextStep,
            nextReviewAt: res.nextReviewAt,
          },
        },
      };
    });
  };

  /** 应用用户在云端书城的勾选结果：仅保留已勾选且有真实缓存课文的教材 */
  const handleApplyCloudSelection = (payload: CloudSelectionApplyPayload) => {
    const selectedSet = new Set(payload.selectedBookIds);
    setState((prev) => {
      const nextBooksMap = new Map<BookId, BookMeta>();
      prev.books.forEach((b) => {
        if (selectedSet.has(b.id)) nextBooksMap.set(b.id, b);
      });

      const nextCustom: Record<string, LessonData> = {};
      Object.entries(prev.customLessons).forEach(([k, l]) => {
        if (l && selectedSet.has(l.bookId)) {
          nextCustom[k] = l;
        }
      });

      payload.fetchedBundles.forEach(({ book, lessons }) => {
        if (!selectedSet.has(book.id)) return;
        nextBooksMap.set(book.id, book);
        // 先清空该教材旧课文，再用云端最新课文覆盖，确保与云端完全一致
        Object.keys(nextCustom).forEach((k) => {
          if (nextCustom[k]?.bookId === book.id) {
            delete nextCustom[k];
          }
        });
        lessons.forEach((l) => {
          nextCustom[makeLessonKey(l.bookId, l.id)] = {
            ...l,
            isPlayable: true,
          };
        });
      });

      const sanitized = filterCachedBooksAndLessons(
        Array.from(nextBooksMap.values()),
        nextCustom
      );
      const finalBooks = sanitized.books;
      const nextActiveBook = finalBooks.some((b) => b.id === prev.activeBook)
        ? prev.activeBook
        : finalBooks[0]?.id ?? '';

      return {
        ...prev,
        books: finalBooks,
        activeBook: nextActiveBook,
        lastStudied: finalBooks.some((b) => b.id === prev.lastStudied.bookId)
          ? prev.lastStudied
          : {
              bookId: nextActiveBook,
              lessonId: 1,
              mode: 'warmup',
            },
        customLessons: sanitized.customLessons,
      };
    });
    setAudioRevision((r) => r + 1);
  };

  /** 一键从云端同步刷新单本已加载教材的最新课文与音频 URL */
  const handleSyncBookFromCloud = async (bookId: BookId) => {
    setSyncingBookId(bookId);
    try {
      const res = await fetchCloudBookBundle(bookId);
      const validLessons = (res.lessons ?? []).filter(
        (l) => Array.isArray(l.sentences) && l.sentences.length > 0
      );
      if (validLessons.length === 0) {
        alert('该教材在云端暂无可用课文');
        return;
      }
      setState((prev) => {
        const updatedBook: BookMeta = {
          id: res.book.id,
          shortName: res.book.shortName,
          name: res.book.name,
          enName: res.book.enName,
          totalLessons: res.book.totalLessons,
          description: res.book.description,
          stages: res.book.stages,
        };
        const nextBooks = prev.books.some((b) => b.id === bookId)
          ? prev.books.map((b) => (b.id === bookId ? updatedBook : b))
          : [...prev.books, updatedBook];

        const nextCustom = { ...prev.customLessons };
        Object.keys(nextCustom).forEach((k) => {
          if (nextCustom[k]?.bookId === bookId) delete nextCustom[k];
        });
        validLessons.forEach((l) => {
          nextCustom[makeLessonKey(l.bookId, l.id)] = { ...l, isPlayable: true };
        });

        const sanitized = filterCachedBooksAndLessons(nextBooks, nextCustom);
        return {
          ...prev,
          books: sanitized.books,
          customLessons: sanitized.customLessons,
        };
      });
      setAudioRevision((r) => r + 1);
    } catch (err) {
      alert(err instanceof Error ? err.message : '同步云端更新失败');
    } finally {
      setSyncingBookId(null);
    }
  };

  /** 从本地书架卸载单本已缓存教材（保留学习进度、生词与错题） */
  const handleUnloadLocalBook = (bookId: BookId) => {
    const book = state.books.find((b) => b.id === bookId);
    if (
      !window.confirm(
        `确定将《${book?.shortName ?? bookId}》从本地缓存书架中移出吗？（你的学习进度与生词记录仍会保留，随时可重新从云端书城勾选加载）`
      )
    ) {
      return;
    }
    setState((prev) => {
      const nextBooks = prev.books.filter((b) => b.id !== bookId);
      const nextCustom = { ...prev.customLessons };
      Object.keys(nextCustom).forEach((k) => {
        if (nextCustom[k]?.bookId === bookId) delete nextCustom[k];
      });
      const sanitized = filterCachedBooksAndLessons(nextBooks, nextCustom);
      const nextActive = sanitized.books.some((b) => b.id === prev.activeBook)
        ? prev.activeBook
        : sanitized.books[0]?.id ?? '';

      return {
        ...prev,
        books: sanitized.books,
        activeBook: nextActive,
        customLessons: sanitized.customLessons,
      };
    });
  };

  const handleExportData = () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `echostudio-backup-${getTodayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportData = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as AppState;
        if (parsed && parsed.stats) {
          const sanitized = filterCachedBooksAndLessons(
            Array.isArray(parsed.books) ? parsed.books : [],
            parsed.customLessons ?? {}
          );
          setState((prev) => ({
            ...prev,
            ...parsed,
            books: sanitized.books,
            activeBook: sanitized.books[0]?.id ?? '',
            customLessons: sanitized.customLessons,
          }));
        }
      } catch {
        alert('备份文件格式无效');
      }
    };
    reader.readAsText(file);
  };

  // 计算当前学习台课文的上一课与下一课（仅限本地已缓存课文）
  const studioNeighbors = useMemo(() => {
    if (!studioSession) return { prevLesson: null, nextLesson: null };
    const book = state.books.find((b) => b.id === studioSession.lesson.bookId);
    if (!book) return { prevLesson: null, nextLesson: null };
    const list = getLessonsForBook(book, state.customLessons);
    const idx = list.findIndex((l) => l.id === studioSession.lesson.id);
    return {
      prevLesson: idx > 0 ? list[idx - 1] : null,
      nextLesson: idx !== -1 && idx + 1 < list.length ? list[idx + 1] : null,
    };
  }, [studioSession, state.books, state.customLessons]);

  return (
    <AppShell
      activeTab={activeTab}
      onTabChange={(tab) => {
        stopAudio();
        setStudioSession(null);
        setActiveTab(tab);
      }}
      hideChrome={Boolean(studioSession)}
      theme={state.theme}
      onToggleTheme={() =>
        setState((prev) => ({ ...prev, theme: prev.theme === 'dark' ? 'paper' : 'dark' }))
      }
      soundFxEnabled={state.soundFxEnabled}
      onToggleSoundFx={() =>
        setState((prev) => ({ ...prev, soundFxEnabled: !prev.soundFxEnabled }))
      }
      voiceId={state.voiceId}
      onChangeVoice={(voiceId: KokoroVoiceId) => {
        const matched = KOKORO_VOICES.find((v) => v.id === voiceId);
        setState((prev) => ({
          ...prev,
          voiceId,
          accent: matched ? matched.accent : prev.accent,
        }));
      }}
      modelState={modelState}
      cachedAudioCount={cachedAudioCount}
      cachedBookCount={state.books.length}
      cachedLessonCount={allCachedLessons.length}
      stats={state.stats}
      reviewBadgeCount={reviewBadgeCount}
      onOpenCloudCatalog={() => setCloudCatalogOpen(true)}
      onExportData={handleExportData}
      onImportData={handleImportData}
      externalSettingsOpen={studioSettingsOpen}
      onExternalSettingsClose={() => setStudioSettingsOpen(false)}
    >
      {studioSession ? (
        <LessonStudioPage
          bookMeta={findBookMeta(state.books, studioSession.lesson.bookId)}
          lesson={studioSession.lesson}
          prevLesson={studioNeighbors.prevLesson}
          nextLesson={studioNeighbors.nextLesson}
          initialMode={studioSession.mode}
          voiceId={state.voiceId}
          accent={state.accent}
          speechRate={state.speechRate}
          savedWords={state.savedWords}
          lessonProgress={getLessonProgressSummary(
            makeLessonKey(studioSession.lesson.bookId, studioSession.lesson.id),
            state.progress,
            state.speakingBestScores
          )}
          audioRevision={audioRevision}
          onChangeMode={(mode) =>
            setState((prev) => ({
              ...prev,
              lastStudied: {
                bookId: studioSession.lesson.bookId,
                lessonId: studioSession.lesson.id,
                mode,
              },
            }))
          }
          onChangeRate={(rate) => setState((prev) => ({ ...prev, speechRate: rate }))}
          onBack={() => {
            stopAudio();
            setStudioSession(null);
          }}
          onNavigateLesson={(target) => handleStartLesson(target, 'warmup')}
          onOpenSettings={() => setStudioSettingsOpen(true)}
          onMarkStepCompleted={(stepMode) =>
            handleMarkStudioStep(studioSession.lesson.bookId, studioSession.lesson.id, stepMode)
          }
          onSentenceCompleted={(words) =>
            handleSentenceCompleted(studioSession.lesson.bookId, studioSession.lesson.id, words)
          }
          onSpeakingScore={(score) =>
            handleSpeakingScore(studioSession.lesson.bookId, studioSession.lesson.id, score)
          }
          onRecordMistake={handleRecordMistake}
          onToggleSaveWord={(word, en, zh) =>
            handleToggleSaveWord(
              studioSession.lesson.bookId,
              studioSession.lesson.id,
              word,
              en,
              zh
            )
          }
        />
      ) : activeTab === 'home' ? (
        <HomePage
          books={state.books}
          lastStudied={state.lastStudied}
          progressMap={state.progress}
          speakingBestScores={state.speakingBestScores}
          customLessons={state.customLessons}
          stats={state.stats}
          onStartLesson={handleStartLesson}
          onGoLibrary={() => setActiveTab('library')}
          onOpenCloudCatalog={() => setCloudCatalogOpen(true)}
          onApplyCloudSelection={handleApplyCloudSelection}
          onGoAdmin={() => setActiveTab('admin')}
        />
      ) : activeTab === 'library' ? (
        <LibraryPage
          books={state.books}
          activeBook={state.activeBook}
          onChangeBook={(bookId) => setState((prev) => ({ ...prev, activeBook: bookId }))}
          progressMap={state.progress}
          speakingBestScores={state.speakingBestScores}
          customLessons={state.customLessons}
          syncingBookId={syncingBookId}
          onStartLesson={handleStartLesson}
          onOpenCloudCatalog={() => setCloudCatalogOpen(true)}
          onApplyCloudSelection={handleApplyCloudSelection}
          onSyncBookFromCloud={(bookId) => void handleSyncBookFromCloud(bookId)}
          onUnloadLocalBook={handleUnloadLocalBook}
          onGoAdmin={() => setActiveTab('admin')}
        />
      ) : activeTab === 'admin' ? (
        <AdminConsolePage
          onGoBookshelf={() => {
            setActiveTab('library');
            setCloudCatalogOpen(true);
          }}
        />
      ) : (
        <ReviewHubPage
          books={state.books}
          progressMap={state.progress}
          customLessons={state.customLessons}
          savedWords={state.savedWords}
          mistakes={state.mistakes}
          voiceId={state.voiceId}
          accent={state.accent}
          onReviewFeedback={handleReviewFeedback}
          onOpenLesson={(bookId, lessonId) => {
            const found = resolveLesson(state.books, bookId, lessonId, state.customLessons);
            if (found && found.isPlayable) handleStartLesson(found, 'listen');
          }}
          onRemoveSavedWord={(id) =>
            setState((prev) => ({
              ...prev,
              savedWords: prev.savedWords.filter((w) => w.id !== id),
            }))
          }
          onRemoveMistake={(id) =>
            setState((prev) => ({
              ...prev,
              mistakes: prev.mistakes.filter((m) => m.id !== id),
            }))
          }
        />
      )}

      {cloudCatalogOpen && (
        <CloudCatalogModal
          installedBooks={state.books}
          cachedLessons={state.customLessons}
          onClose={() => setCloudCatalogOpen(false)}
          onGoAdmin={() => setActiveTab('admin')}
          onApplySelection={handleApplyCloudSelection}
        />
      )}
    </AppShell>
  );
};

export default App;
