import React, { useState } from 'react';
import {
  CalendarClock,
  Bookmark,
  AlertTriangle,
  Volume2,
  Trash2,
  Play,
  CheckCircle2,
} from 'lucide-react';
import { findBookMeta, resolveLesson } from '../config/curriculum';
import type {
  AccentType,
  BookId,
  BookMeta,
  KokoroVoiceId,
  LessonData,
  LessonProgress,
  MistakeRecord,
  SavedWord,
} from '../types/lesson';
import { playSentence } from '../utils/audioEngine';
import { formatTimeRemaining, isDueForReview, type SrsFeedback } from '../utils/srsEngine';

type HubTab = 'srs' | 'words' | 'mistakes';

interface ReviewHubPageProps {
  books: BookMeta[];
  progressMap: Record<string, LessonProgress>;
  customLessons: Record<string, LessonData>;
  savedWords: SavedWord[];
  mistakes: MistakeRecord[];
  voiceId: KokoroVoiceId;
  accent: AccentType;
  onReviewFeedback: (bookId: BookId, lessonId: number, feedback: SrsFeedback) => void;
  onOpenLesson: (bookId: BookId, lessonId: number) => void;
  onRemoveSavedWord: (id: string) => void;
  onRemoveMistake: (id: string) => void;
}

export const ReviewHubPage: React.FC<ReviewHubPageProps> = ({
  books,
  progressMap,
  customLessons,
  savedWords,
  mistakes,
  voiceId,
  accent,
  onReviewFeedback,
  onOpenLesson,
  onRemoveSavedWord,
  onRemoveMistake,
}) => {
  const [tab, setTab] = useState<HubTab>('words');

  // 仅展示当前本地已勾选缓存教材中的有效排期课程（未缓存的教材课程不显示，重新勾选后自动恢复）
  const scheduled = Object.values(progressMap).filter(
    (p) =>
      p.nextReviewAt !== undefined &&
      Boolean(resolveLesson(books, p.bookId, p.lessonId, customLessons))
  );
  const dueList = scheduled.filter((p) => isDueForReview(p.nextReviewAt));
  const upcomingList = scheduled.filter((p) => !isDueForReview(p.nextReviewAt));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight">我的复习本</h1>
        <p className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
          生词收藏、拼写弱项与艾宾浩斯遗忘曲线集中管理，轻松巩固不遗忘
        </p>
      </div>

      {/* 子标签切换 */}
      <div className="grid grid-cols-3 gap-2">
        {(
          [
            {
              id: 'words',
              label: `生词收藏 (${savedWords.length})`,
              icon: <Bookmark className="w-4 h-4" />,
            },
            {
              id: 'mistakes',
              label: `拼写错题 (${mistakes.length})`,
              icon: <AlertTriangle className="w-4 h-4" />,
            },
            {
              id: 'srs',
              label: `到期复习 (${dueList.length})`,
              icon: <CalendarClock className="w-4 h-4" />,
            },
          ] as const
        ).map((item) => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`p-3 rounded-2xl border text-xs sm:text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer transition ${
                active ? 'text-white' : 'hover:opacity-85'
              }`}
              style={
                active
                  ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)' }
                  : {
                      backgroundColor: 'var(--bg-card)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-secondary)',
                    }
              }
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* 生词收藏本 */}
      {tab === 'words' && (
        <div className="space-y-3">
          {savedWords.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center space-y-2">
              <Bookmark className="w-8 h-8 mx-auto text-sky-400 opacity-60" />
              <div className="text-sm font-medium">还没有收藏生词</div>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                在「复读」模式中点击任意英文单词听发音，点击星标即可收藏到这里。
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {savedWords.map((w) => (
                <div key={w.id} className="glass-panel rounded-2xl p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      onClick={() => playSentence({ text: w.word, voiceId, accent, rate: 0.95 })}
                      className="flex items-center gap-2 font-bold text-lg text-sky-400 cursor-pointer hover:opacity-80"
                    >
                      <span>{w.word}</span>
                      <Volume2 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => onRemoveSavedWord(w.id)}
                      className="p-1.5 rounded-lg opacity-60 hover:opacity-100 cursor-pointer"
                      title="移出生词本"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                  <div className="text-xs font-mono-code" style={{ color: 'var(--text-secondary)' }}>
                    {w.contextEn}
                  </div>
                  <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    {w.contextZh} · {findBookMeta(books, w.bookId).shortName} L{w.lessonId}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 拼写错题本 */}
      {tab === 'mistakes' && (
        <div className="space-y-3">
          {mistakes.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-400 opacity-70" />
              <div className="text-sm font-medium">暂无错题记录</div>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                盲写中跳过的难句会自动收入这里，方便随时回顾。
              </p>
            </div>
          ) : (
            mistakes.map((m) => (
              <div key={m.id} className="glass-panel rounded-2xl p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-sky-400">
                    {findBookMeta(books, m.bookId).shortName} · L{String(m.lessonId).padStart(2, '0')} · {m.grammarTag}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => playSentence({ text: m.expected, voiceId, accent })}
                      className="p-1.5 rounded-lg text-sky-400 cursor-pointer hover:opacity-80"
                      title="听标准原音"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                    <button
                      onClick={() => onRemoveMistake(m.id)}
                      className="p-1.5 rounded-lg opacity-60 hover:opacity-100 cursor-pointer"
                      title="已掌握并移除"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <div className="text-sm">{m.prompt}</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs font-mono-code">
                  <div className="p-2.5 rounded-xl bg-rose-500/10 text-rose-400">误：{m.actual}</div>
                  <div className="p-2.5 rounded-xl bg-emerald-500/10 text-emerald-400">正：{m.expected}</div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* 艾宾浩斯到期复习 */}
      {tab === 'srs' && (
        <div className="space-y-4">
          {dueList.length === 0 && upcomingList.length === 0 ? (
            <div className="glass-panel rounded-2xl p-10 text-center space-y-2">
              <CalendarClock className="w-8 h-8 mx-auto text-emerald-400 opacity-70" />
              <div className="text-sm font-medium">暂无排期课程</div>
              <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                完成任意一课的盲写或跟读打分后，系统会自动按 1/2/4/7/15/30 天安排复习提醒。
              </p>
            </div>
          ) : (
            <>
              {dueList.map((prog) => {
                const lesson = resolveLesson(books, prog.bookId, prog.lessonId, customLessons);
                if (!lesson) return null;
                return (
                  <div
                    key={`${prog.bookId}-${prog.lessonId}`}
                    className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4 border-amber-500/40"
                  >
                    <div>
                      <div className="font-bold">
                        {findBookMeta(books, prog.bookId).shortName} · L{String(lesson.id).padStart(2, '0')} · {lesson.title}
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                        {lesson.zhTitle} · 已到期 · 第 {prog.srsStep + 1} 轮巩固
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => onOpenLesson(prog.bookId, lesson.id)}
                        className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1 cursor-pointer"
                        style={{ backgroundColor: 'var(--accent)' }}
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>立即复习</span>
                      </button>
                      <button
                        onClick={() => onReviewFeedback(prog.bookId, lesson.id, 'good')}
                        className="px-3 py-1.5 rounded-xl border text-xs text-emerald-400 cursor-pointer"
                        style={{ borderColor: 'var(--border-color)' }}
                      >
                        已掌握
                      </button>
                    </div>
                  </div>
                );
              })}

              {upcomingList.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                    即将到期 ({upcomingList.length})
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {upcomingList.map((prog) => {
                      const lesson = resolveLesson(books, prog.bookId, prog.lessonId, customLessons);
                      if (!lesson) return null;
                      return (
                        <div
                          key={`${prog.bookId}-${prog.lessonId}`}
                          className="glass-panel rounded-2xl p-4 flex items-center justify-between"
                        >
                          <div>
                            <div className="font-semibold text-sm">
                              {findBookMeta(books, prog.bookId).shortName} · L{lesson.id} · {lesson.title}
                            </div>
                            <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                              {formatTimeRemaining(prog.nextReviewAt)}
                            </div>
                          </div>
                          <button
                            onClick={() => onOpenLesson(prog.bookId, lesson.id)}
                            className="px-3 py-1.5 rounded-xl border text-xs cursor-pointer"
                            style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                          >
                            提前练
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
