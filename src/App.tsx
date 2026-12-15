import React, { useEffect, useState } from 'react';
import { AppShell, type ShellTab } from './components/AppShell';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { ReviewHubPage } from './pages/ReviewHubPage';
import { LessonStudioPage } from './pages/LessonStudioPage';
import {
  ContentWorkbenchModal,
  type WorkbenchInitialMode,
} from './components/ContentWorkbenchModal';
import { BookConfigModal } from './components/BookConfigModal';
import {
  DEFAULT_BOOKS,
  buildExportCurriculumConfig,
  findBookMeta,
  makeLessonKey,
  resolveLesson,
} from './config/curriculum';
import {
  KOKORO_VOICES,
  type AppState,
  type BookId,
  type BookMeta,
  type CurriculumConfig,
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
import { CloudCatalogModal } from './components/CloudCatalogModal';
import { AdminConsolePage } from './pages/AdminConsolePage';

export const App: React.FC = () => {
  const [state, setState] = useState<AppState>(() => loadAppState());
  const [activeTab, setActiveTab] = useState<ShellTab>('home');
  const [studioSession, setStudioSession] = useState<{
    lesson: LessonData;
    mode: StudioMode;
  } | null>(null);
  const [importTarget, setImportTarget] = useState<{
    bookId: BookId;
    lessonId: number;
    editingLesson?: LessonData;
    initialMode?: WorkbenchInitialMode;
  } | null>(null);
  const [audioRevision, setAudioRevision] = useState<number>(0);
  const [studioSettingsOpen, setStudioSettingsOpen] = useState<boolean>(false);
  const [cloudCatalogOpen, setCloudCatalogOpen] = useState<boolean>(false);
  const [bookConfigTarget, setBookConfigTarget] = useState<{
    open: boolean;
    editingBook?: BookMeta;
  }>({ open: false });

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

  const dueReviewCount = Object.values(state.progress).filter((p) =>
    isDueForReview(p.nextReviewAt)
  ).length;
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

    const todayCompleted =
      prevStats.todayDate === today ? prevStats.todayCompleted + 1 : 1;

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

  const handleImportLessons = (lessons: LessonData[]) => {
    setState((prev) => {
      const nextCustom = { ...prev.customLessons };
      const nextProgress = { ...prev.progress };
      const nextBooks = prev.books.map((b) => ({ ...b }));

      lessons.forEach((l) => {
        const key = makeLessonKey(l.bookId, l.id);
        nextCustom[key] = l;
        const currP = nextProgress[key] ?? createInitialLessonProgress(l.bookId, l.id, true);
        nextProgress[key] = { ...currP, unlocked: true };

        // 若导入课号超过教材当前总课数，自动扩容
        const bookIdx = nextBooks.findIndex((b) => b.id === l.bookId);
        if (bookIdx !== -1 && l.id > nextBooks[bookIdx].totalLessons) {
          nextBooks[bookIdx].totalLessons = l.id;
        }
      });

      return {
        ...prev,
        books: nextBooks,
        activeBook: lessons[0]?.bookId ?? prev.activeBook,
        customLessons: nextCustom,
        progress: nextProgress,
      };
    });

    setStudioSession((curr) => {
      if (!curr) return curr;
      const updated = lessons.find(
        (l) => l.bookId === curr.lesson.bookId && l.id === curr.lesson.id
      );
      return updated ? { ...curr, lesson: updated } : curr;
    });
  };

  const handleDeleteCustomLesson = (bookId: BookId, lessonId: number) => {
    const key = makeLessonKey(bookId, lessonId);
    setState((prev) => {
      const nextCustom = { ...prev.customLessons };
      delete nextCustom[key];
      return {
        ...prev,
        customLessons: nextCustom,
      };
    });

    setStudioSession((curr) => {
      if (!curr || curr.lesson.bookId !== bookId || curr.lesson.id !== lessonId) return curr;
      const fallback = resolveLesson(state.books, bookId, lessonId);
      return fallback && fallback.isPlayable ? { ...curr, lesson: fallback } : null;
    });
  };

  // ======================== 教材配置增删改与整包导入导出 ========================
  const handleSaveBook = (book: BookMeta, isNew: boolean) => {
    setState((prev) => {
      const nextBooks = isNew
        ? [...prev.books, book]
        : prev.books.map((b) => (b.id === book.id ? book : b));
      return {
        ...prev,
        books: nextBooks,
        activeBook: book.id,
      };
    });
  };

  const handleDeleteBook = (bookId: BookId) => {
    setState((prev) => {
      const nextBooks = prev.books.filter((b) => b.id !== bookId);
      if (nextBooks.length === 0) return prev;
      return {
        ...prev,
        books: nextBooks,
        activeBook: prev.activeBook === bookId ? nextBooks[0].id : prev.activeBook,
      };
    });
  };

  const handleExportCurriculum = () => {
    const config = buildExportCurriculumConfig(state.books, state.customLessons);
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `echostudio-curriculum-${getTodayStr()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportCurriculum = (config: CurriculumConfig, replaceAll: boolean) => {
    setState((prev) => {
      const mergedBooks = replaceAll
        ? config.books
        : [
            ...prev.books.filter((b) => !config.books.some((nb) => nb.id === b.id)),
            ...config.books,
          ];
      const nextCustom = replaceAll ? {} : { ...prev.customLessons };
      config.lessons.forEach((l) => {
        nextCustom[makeLessonKey(l.bookId, l.id)] = l;
      });
      return {
        ...prev,
        books: mergedBooks,
        activeBook: config.books[0]?.id ?? mergedBooks[0]?.id ?? prev.activeBook,
        customLessons: nextCustom,
      };
    });
  };

  const handleApplyCloudSelection = (payload: {
    selectedBookIds: BookId[];
    fetchedBundles: Array<{ book: BookMeta; lessons: LessonData[] }>;
  }) => {
    const selectedSet = new Set(payload.selectedBookIds);
    setState((prev) => {
      const nextBooksMap = new Map<BookId, BookMeta>();
      prev.books.forEach((b) => {
        if (selectedSet.has(b.id)) nextBooksMap.set(b.id, b);
      });
      const nextCustom = { ...prev.customLessons };

      // 清理被取消勾选的云端教材的本地课文缓存（保留学习记录）
      Object.keys(nextCustom).forEach((k) => {
        if (!selectedSet.has(nextCustom[k].bookId)) {
          delete nextCustom[k];
        }
      });

      payload.fetchedBundles.forEach(({ book, lessons }) => {
        nextBooksMap.set(book.id, book);
        lessons.forEach((l) => {
          nextCustom[makeLessonKey(l.bookId, l.id)] = l;
        });
      });

      const mergedBooks = Array.from(nextBooksMap.values());
      const finalBooks = mergedBooks.length > 0 ? mergedBooks : prev.books;

      return {
        ...prev,
        books: finalBooks,
        activeBook: selectedSet.has(prev.activeBook)
          ? prev.activeBook
          : finalBooks[0]?.id ?? prev.activeBook,
        customLessons: nextCustom,
      };
    });
  };

  const handleResetDefaultBooks = () => {
    setState((prev) => ({
      ...prev,
      books: DEFAULT_BOOKS.map((b) => ({ ...b, stages: b.stages.map((s) => ({ ...s })) })),
      activeBook: DEFAULT_BOOKS[0].id,
    }));
  };

  const openEditLessonModal = (lesson: LessonData, initialMode: WorkbenchInitialMode = 'text') => {
    setImportTarget({
      bookId: lesson.bookId,
      lessonId: lesson.id,
      editingLesson: lesson,
      initialMode,
    });
  };

  const openImportModal = (bookId: BookId, targetLessonId?: number) => {
    if (targetLessonId) {
      setImportTarget({ bookId, lessonId: targetLessonId });
      return;
    }
    const bookMeta = findBookMeta(state.books, bookId);
    let nextId = 1;
    for (let i = 1; i <= bookMeta.totalLessons; i++) {
      const found = resolveLesson(state.books, bookId, i, state.customLessons);
      if (found && !found.isPlayable) {
        nextId = i;
        break;
      }
    }
    setImportTarget({ bookId, lessonId: nextId });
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
          setState((prev) => ({
            ...prev,
            ...parsed,
            books: Array.isArray(parsed.books) && parsed.books.length > 0 ? parsed.books : prev.books,
          }));
        }
      } catch {
        alert('备份文件格式无效');
      }
    };
    reader.readAsText(file);
  };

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
      stats={state.stats}
      reviewBadgeCount={reviewBadgeCount}
      onExportData={handleExportData}
      onImportData={handleImportData}
      externalSettingsOpen={studioSettingsOpen}
      onExternalSettingsClose={() => setStudioSettingsOpen(false)}
    >
      {studioSession ? (
        <LessonStudioPage
          bookMeta={findBookMeta(state.books, studioSession.lesson.bookId)}
          lesson={studioSession.lesson}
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
          onOpenSettings={() => setStudioSettingsOpen(true)}
          onOpenWorkbench={(tab) => openEditLessonModal(studioSession.lesson, tab)}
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
          onOpenImport={openImportModal}
          onEditLesson={openEditLessonModal}
          onOpenCloudCatalog={() => setCloudCatalogOpen(true)}
        />
      ) : activeTab === 'library' ? (
        <LibraryPage
          books={state.books}
          activeBook={state.activeBook}
          onChangeBook={(bookId) => setState((prev) => ({ ...prev, activeBook: bookId }))}
          progressMap={state.progress}
          speakingBestScores={state.speakingBestScores}
          customLessons={state.customLessons}
          onStartLesson={handleStartLesson}
          onOpenImport={openImportModal}
          onEditLesson={openEditLessonModal}
          onOpenBookConfig={(book) => setBookConfigTarget({ open: true, editingBook: book })}
          onOpenCloudCatalog={() => setCloudCatalogOpen(true)}
        />
      ) : activeTab === 'admin' ? (
        <AdminConsolePage />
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

      {importTarget !== null && (
        <ContentWorkbenchModal
          books={state.books}
          initialBookId={importTarget.bookId}
          initialLessonId={importTarget.lessonId}
          initialMode={importTarget.initialMode}
          editingLesson={importTarget.editingLesson}
          isCustomLesson={Boolean(
            state.customLessons[makeLessonKey(importTarget.bookId, importTarget.lessonId)]
          )}
          onClose={() => setImportTarget(null)}
          onSaveLessons={handleImportLessons}
          onDeleteCustom={handleDeleteCustomLesson}
          onAudioChanged={() => setAudioRevision((r) => r + 1)}
        />
      )}

      {cloudCatalogOpen && (
        <CloudCatalogModal
          installedBooks={state.books}
          onClose={() => setCloudCatalogOpen(false)}
          onApplySelection={handleApplyCloudSelection}
        />
      )}

      {bookConfigTarget.open && (
        <BookConfigModal
          books={state.books}
          editingBook={bookConfigTarget.editingBook}
          onClose={() => setBookConfigTarget({ open: false })}
          onSaveBook={handleSaveBook}
          onDeleteBook={handleDeleteBook}
          onExportCurriculum={handleExportCurriculum}
          onImportCurriculum={handleImportCurriculum}
          onResetDefaultBooks={handleResetDefaultBooks}
        />
      )}
    </AppShell>
  );
};

export default App;
