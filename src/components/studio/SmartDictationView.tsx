import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Volume2,
  VolumeX,
  Loader2,
  Repeat,
  HelpCircle,
  Languages,
  Eye,
  ArrowRight,
  CheckCircle2,
  RotateCcw,
  Sparkles,
  Lock,
  Trophy,
  LayoutGrid,
  AlignLeft,
} from 'lucide-react';
import type { AccentType, BookId, KokoroVoiceId, MistakeRecord, SentenceItem } from '../../types/lesson';
import { buildUpcomingOrder, playSentence, stopAudio } from '../../utils/audioEngine';
import { diffSentence, normalizeWords, type DiffResult } from '../../utils/diffEngine';
import { DiffDisplay } from '../DiffDisplay';
import { playSoftHint, playSuccessChord, playWordTick } from '../../utils/soundFx';

type DictationStyle = 'slots' | 'hardcore' | 'fulltext';
type FulltextSubMode = 'chunks' | 'textarea';

interface StageCompletionMap {
  slots: boolean;
  hardcore: boolean;
  fulltext: boolean;
}

const STAGE_STORAGE_PREFIX = 'echostudio_dictation_stages_v1:';

function loadStageCompletion(bookId: BookId, lessonId: number): StageCompletionMap {
  try {
    const raw = localStorage.getItem(`${STAGE_STORAGE_PREFIX}${bookId}:${lessonId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StageCompletionMap>;
      return {
        slots: Boolean(parsed.slots),
        hardcore: Boolean(parsed.hardcore),
        fulltext: Boolean(parsed.fulltext),
      };
    }
  } catch {
    // 忽略存储异常
  }
  return { slots: false, hardcore: false, fulltext: false };
}

function saveStageCompletion(bookId: BookId, lessonId: number, map: StageCompletionMap) {
  try {
    localStorage.setItem(`${STAGE_STORAGE_PREFIX}${bookId}:${lessonId}`, JSON.stringify(map));
  } catch {
    // 忽略存储异常
  }
}

interface SmartDictationViewProps {
  bookId: BookId;
  lessonId: number;
  sentences: SentenceItem[];
  voiceId: KokoroVoiceId;
  accent: AccentType;
  speechRate: number;
  onChangeRate: (rate: number) => void;
  onAudioCached?: () => void;
  onSentenceCompleted?: (dictatedWords: number) => void;
  onRecordMistake: (
    mistake: Omit<MistakeRecord, 'id' | 'createdAt' | 'reviewCount' | 'nextReviewAt'>
  ) => void;
}

export const SmartDictationView: React.FC<SmartDictationViewProps> = ({
  bookId,
  lessonId,
  sentences,
  voiceId,
  accent,
  speechRate,
  onChangeRate,
  onAudioCached,
  onSentenceCompleted,
  onRecordMistake,
}) => {
  const [completedStages, setCompletedStages] = useState<StageCompletionMap>(() =>
    loadStageCompletion(bookId, lessonId)
  );
  const [style, setStyle] = useState<DictationStyle>('slots');
  const [lockNotice, setLockNotice] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [roundKey, setRoundKey] = useState(0);

  // 音频循环状态（默认开启 3s 间隔，仅在 1.逐词点亮 与 2.硬核整句 生效；3.全文默写严禁听音）
  const [autoLoop, setAutoLoop] = useState(true);
  const [loopGapSec, setLoopGapSec] = useState(3);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);

  // 第 1 关：逐词点亮词槽状态
  const [slotValues, setSlotValues] = useState<string[]>([]);
  const [slotSolved, setSlotSolved] = useState<boolean[]>([]);
  const [slotRevealedHints, setSlotRevealedHints] = useState<number[]>([]);
  const [showZh, setShowZh] = useState(false);
  const slotInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  // 第 2 关：硬核整句盲写状态
  const [hardcoreInput, setHardcoreInput] = useState('');
  const [hardcoreDiff, setHardcoreDiff] = useState<DiffResult | null>(null);
  const [sentenceDone, setSentenceDone] = useState(false);
  const hardcoreInputRef = useRef<HTMLInputElement | null>(null);

  // 第 3 关：全文默写（严格静音，支持「词块逐词点亮」与「纯文本整篇默写」）
  const [fullSubMode, setFullSubMode] = useState<FulltextSubMode>('chunks');
  const [showFullZh, setShowFullZh] = useState(true);
  const [fullSlotValues, setFullSlotValues] = useState<string[]>([]);
  const [fullSlotSolved, setFullSlotSolved] = useState<boolean[]>([]);
  const [fullSlotHints, setFullSlotHints] = useState<number[]>([]);
  const [fullChunksDone, setFullChunksDone] = useState(false);
  const fullSlotRefs = useRef<Array<HTMLInputElement | null>>([]);

  const [fullInput, setFullInput] = useState('');
  const [fullDiff, setFullDiff] = useState<DiffResult | null>(null);
  const fullTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const nextBtnRef = useRef<HTMLButtonElement | null>(null);

  const isMountedRef = useRef(true);
  const loopTimerRef = useRef<number | null>(null);
  const autoLoopRef = useRef(autoLoop);
  autoLoopRef.current = autoLoop;
  const loopGapRef = useRef(loopGapSec);
  loopGapRef.current = loopGapSec;
  const doneRef = useRef(sentenceDone);
  doneRef.current = sentenceDone;

  // 切换课文时重新读取该课的闯关进度并重置状态
  useEffect(() => {
    setCompletedStages(loadStageCompletion(bookId, lessonId));
    setStyle('slots');
    setIndex(0);
    setLockNotice(null);
  }, [bookId, lessonId]);

  const markStageCompleted = useCallback(
    (stage: DictationStyle) => {
      setCompletedStages((prev) => {
        if (prev[stage]) return prev;
        const next = { ...prev, [stage]: true };
        saveStageCompletion(bookId, lessonId, next);
        return next;
      });
    },
    [bookId, lessonId]
  );

  const isStageUnlocked = useCallback(
    (stage: DictationStyle): boolean => {
      if (stage === 'slots') return true;
      if (stage === 'hardcore') return completedStages.slots;
      return completedStages.slots && completedStages.hardcore;
    },
    [completedStages]
  );

  const current = sentences[index];
  const expectedWords = useMemo(
    () => (current ? normalizeWords(current.en) : []),
    [current]
  );

  // 全文词块扁平结构（按句分组 + 全局扁平索引，方便跨句顺滑跳光标）
  const fullSentenceWordGroups = useMemo(() => {
    let offset = 0;
    return sentences.map((s, sIdx) => {
      const words = normalizeWords(s.en);
      const startFlatIdx = offset;
      offset += words.length;
      return {
        sentenceIndex: sIdx,
        sentence: s,
        words,
        startFlatIdx,
      };
    });
  }, [sentences]);

  const allFullWords = useMemo(
    () => fullSentenceWordGroups.flatMap((g) => g.words),
    [fullSentenceWordGroups]
  );

  const clearTimer = () => {
    if (loopTimerRef.current !== null) {
      window.clearTimeout(loopTimerRef.current);
      loopTimerRef.current = null;
    }
  };

  const focusFirstAvailableInput = useCallback(
    (preferSlotIdx?: number) => {
      window.setTimeout(() => {
        if (!isMountedRef.current) return;
        if (style === 'fulltext') {
          if (fullSubMode === 'textarea') {
            fullTextareaRef.current?.focus();
          } else {
            const targetIdx = preferSlotIdx ?? 0;
            const el = fullSlotRefs.current[targetIdx];
            if (el && !el.disabled) {
              el.focus();
            } else {
              const firstEnabled = fullSlotRefs.current.find((input) => input && !input.disabled);
              firstEnabled?.focus();
            }
          }
        } else if (style === 'hardcore') {
          hardcoreInputRef.current?.focus();
        } else {
          const targetIdx = preferSlotIdx ?? 0;
          const el = slotInputRefs.current[targetIdx];
          if (el && !el.disabled) {
            el.focus();
          } else {
            const firstEnabled = slotInputRefs.current.find((input) => input && !input.disabled);
            firstEnabled?.focus();
          }
        }
      }, 35);
    },
    [style, fullSubMode]
  );

  // 初始化全文词块状态
  const resetFullChunks = useCallback(() => {
    fullSlotRefs.current = [];
    setFullSlotValues(allFullWords.map(() => ''));
    setFullSlotSolved(allFullWords.map(() => false));
    setFullSlotHints(allFullWords.map(() => 0));
    setFullChunksDone(false);
  }, [allFullWords]);

  useEffect(() => {
    resetFullChunks();
    setFullInput('');
    setFullDiff(null);
  }, [resetFullChunks]);

  // 切换句子或切换关卡时重置当前句状态，并自动聚焦第一个输入框
  useEffect(() => {
    slotInputRefs.current = [];
    setSlotValues(expectedWords.map(() => ''));
    setSlotSolved(expectedWords.map(() => false));
    setSlotRevealedHints(expectedWords.map(() => 0));
    setShowZh(false);
    setHardcoreInput('');
    setHardcoreDiff(null);
    setSentenceDone(false);
    focusFirstAvailableInput(0);
  }, [index, roundKey, expectedWords, style, focusFirstAvailableInput]);

  // 切换全文默写子模式时自动聚焦
  useEffect(() => {
    if (style === 'fulltext') {
      focusFirstAvailableInput(0);
    }
  }, [style, fullSubMode, focusFirstAvailableInput]);

  // 本句完成时自动聚焦“下一句/进入下一关”按钮
  useEffect(() => {
    if (sentenceDone) {
      window.setTimeout(() => nextBtnRef.current?.focus(), 30);
    }
  }, [sentenceDone]);

  const handlePlayCurrent = useCallback(() => {
    // 第 3 关全文默写严禁听音
    if (!current || style === 'fulltext') return;
    clearTimer();
    playSentence({
      text: current.en,
      audioUrl: current.audioUrl,
      startSec: current.startSec,
      endSec: current.endSec,
      voiceId,
      accent,
      rate: speechRate,
      upcomingTexts: buildUpcomingOrder(
        sentences.map((item) => item.en),
        index
      ),
      onCacheHit: (hit) => {
        if (!hit) onAudioCached?.();
      },
      onSynthesizing: (syn) => {
        if (isMountedRef.current) setIsSynthesizing(syn);
      },
      onStart: () => {
        if (isMountedRef.current) {
          setIsSynthesizing(false);
          setIsPlaying(true);
        }
      },
      onEnd: () => {
        if (!isMountedRef.current) return;
        setIsPlaying(false);
        if (autoLoopRef.current && !doneRef.current) {
          loopTimerRef.current = window.setTimeout(() => {
            if (isMountedRef.current && autoLoopRef.current && !doneRef.current) {
              handlePlayCurrent();
            }
          }, loopGapRef.current * 1000);
        }
      },
    });
  }, [current, style, voiceId, accent, speechRate, sentences, index, onAudioCached]);

  useEffect(() => {
    isMountedRef.current = true;
    if (style !== 'fulltext') {
      handlePlayCurrent();
    } else {
      clearTimer();
      stopAudio();
      setIsPlaying(false);
      setIsSynthesizing(false);
    }
    return () => {
      isMountedRef.current = false;
      clearTimer();
      stopAudio();
    };
  }, [index, style, handlePlayCurrent]);

  // 快捷键 Ctrl+Space 重播（全文默写阶段严禁触发）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (style === 'fulltext') return;
      if (e.ctrlKey && e.code === 'Space') {
        e.preventDefault();
        handlePlayCurrent();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [style, handlePlayCurrent]);

  const finishCurrentSentence = useCallback(
    (dictatedWordCount: number) => {
      setSentenceDone(true);
      clearTimer();
      stopAudio();
      playSuccessChord();
      onSentenceCompleted?.(dictatedWordCount);

      // 若是本关最后一句，立即标记当前关已通关并解锁下一关
      if (index + 1 >= sentences.length) {
        markStageCompleted(style);
      }
    },
    [index, sentences.length, style, markStageCompleted, onSentenceCompleted]
  );

  // ======================== 第 1 关：逐词点亮 ========================
  const handleSlotChange = (wordIdx: number, rawVal: string) => {
    const cleaned = rawVal.replace(/\s+/g, '');
    const nextVals = slotValues.slice();
    nextVals[wordIdx] = cleaned;
    setSlotValues(nextVals);

    const targetWord = expectedWords[wordIdx];
    if (cleaned.toLowerCase() === targetWord) {
      const nextSolved = slotSolved.slice();
      nextSolved[wordIdx] = true;
      setSlotSolved(nextSolved);
      playWordTick();

      const nextIdx = nextSolved.findIndex((done, i) => i > wordIdx && !done);
      const anyLeft = nextIdx !== -1 ? nextIdx : nextSolved.findIndex((done) => !done);

      if (anyLeft === -1) {
        finishCurrentSentence(expectedWords.length);
      } else {
        setTimeout(() => slotInputRefs.current[anyLeft]?.focus(), 30);
      }
    }
  };

  const handleHintSlot = (wordIdx: number) => {
    const targetWord = expectedWords[wordIdx];
    if (!targetWord || slotSolved[wordIdx]) return;
    playSoftHint();

    const nextReveal = Math.min(targetWord.length, (slotRevealedHints[wordIdx] ?? 0) + 1);
    const updatedHints = slotRevealedHints.slice();
    updatedHints[wordIdx] = nextReveal;
    setSlotRevealedHints(updatedHints);

    const prefix = targetWord.slice(0, nextReveal);
    handleSlotChange(wordIdx, prefix);
    slotInputRefs.current[wordIdx]?.focus();
  };

  const handleSpeakSingleWord = (word: string, wIdx?: number) => {
    if (style === 'fulltext') return;
    clearTimer();
    playSentence({ text: word, voiceId, accent, rate: 0.9 });
    if (typeof wIdx === 'number') {
      window.setTimeout(() => slotInputRefs.current[wIdx]?.focus(), 20);
    }
  };

  const handleRevealSentence = () => {
    if (!current || sentenceDone) return;
    clearTimer();
    stopAudio();
    setSentenceDone(true);
    setSlotValues(expectedWords);
    setSlotSolved(expectedWords.map(() => true));

    if (index + 1 >= sentences.length) {
      markStageCompleted(style);
    }

    onRecordMistake({
      bookId,
      lessonId,
      stage: 'dictation',
      category: '拼写失误',
      grammarTag: '盲写跳题收录',
      prompt: `盲写句子：${current.zh}`,
      expected: current.en,
      actual:
        style === 'slots'
          ? slotValues.filter(Boolean).join(' ') || '（已揭示答案）'
          : hardcoreInput || '（已揭示答案）',
      explanation: `${current.en}（${current.zh}）`,
    });
  };

  // ======================== 第 2 关：硬核整句 ========================
  const handleHardcoreSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!current) return;
    if (sentenceDone) {
      handleNext();
      return;
    }
    const res = diffSentence(current.en, hardcoreInput);
    setHardcoreDiff(res);
    if (res.isExactMatch) {
      finishCurrentSentence(res.totalExpected);
    } else {
      window.setTimeout(() => hardcoreInputRef.current?.focus(), 20);
    }
  };

  // ======================== 第 3 关：全文默写（词块逐词点亮 · 静音） ========================
  const handleFullSlotChange = (flatIdx: number, rawVal: string) => {
    const cleaned = rawVal.replace(/\s+/g, '');
    const nextVals = fullSlotValues.slice();
    nextVals[flatIdx] = cleaned;
    setFullSlotValues(nextVals);

    const targetWord = allFullWords[flatIdx];
    if (targetWord && cleaned.toLowerCase() === targetWord) {
      const nextSolved = fullSlotSolved.slice();
      nextSolved[flatIdx] = true;
      setFullSlotSolved(nextSolved);
      playWordTick();

      const nextIdx = nextSolved.findIndex((done, i) => i > flatIdx && !done);
      const anyLeft = nextIdx !== -1 ? nextIdx : nextSolved.findIndex((done) => !done);

      if (anyLeft === -1) {
        setFullChunksDone(true);
        playSuccessChord();
        markStageCompleted('fulltext');
        onSentenceCompleted?.(allFullWords.length);
      } else {
        setTimeout(() => {
          const el = fullSlotRefs.current[anyLeft];
          el?.focus();
          el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 25);
      }
    }
  };

  const handleHintFullSlot = (flatIdx: number) => {
    const targetWord = allFullWords[flatIdx];
    if (!targetWord || fullSlotSolved[flatIdx]) return;
    playSoftHint();

    const nextReveal = Math.min(targetWord.length, (fullSlotHints[flatIdx] ?? 0) + 1);
    const updatedHints = fullSlotHints.slice();
    updatedHints[flatIdx] = nextReveal;
    setFullSlotHints(updatedHints);

    const prefix = targetWord.slice(0, nextReveal);
    handleFullSlotChange(flatIdx, prefix);
    fullSlotRefs.current[flatIdx]?.focus();
  };

  const handleSelectStage = (target: DictationStyle) => {
    if (!isStageUnlocked(target)) {
      const prereq = target === 'hardcore' ? '第 1 关「逐词点亮」' : '第 2 关「硬核整句」';
      setLockNotice(`请按顺序练习：先完成 ${prereq} 后自动解锁本关`);
      return;
    }
    setLockNotice(null);
    clearTimer();
    stopAudio();
    setStyle(target);
    setIndex(0);
    setRoundKey((k) => k + 1);
  };

  const handleNext = () => {
    clearTimer();
    stopAudio();
    if (index + 1 < sentences.length) {
      setIndex(index + 1);
      return;
    }
    // 本关全部句子已完成 -> 自动进入下一关
    if (style === 'slots') {
      markStageCompleted('slots');
      setStyle('hardcore');
      setIndex(0);
      setRoundKey((k) => k + 1);
      return;
    }
    if (style === 'hardcore') {
      markStageCompleted('hardcore');
      setStyle('fulltext');
      setIndex(0);
      setRoundKey((k) => k + 1);
      return;
    }
    setIndex(0);
    setRoundKey((k) => k + 1);
  };

  const isLastSentence = index + 1 >= sentences.length;
  const fullSolvedCount = fullSlotSolved.filter(Boolean).length;
  const fullProgressPct =
    allFullWords.length > 0 ? Math.round((fullSolvedCount / allFullWords.length) * 100) : 0;

  if (!current) return null;

  const stagesMeta: Array<{
    id: DictationStyle;
    stepNum: number;
    label: string;
    hint: string;
  }> = [
    { id: 'slots', stepNum: 1, label: '逐词点亮', hint: '听音按词槽拼写' },
    { id: 'hardcore', stepNum: 2, label: '硬核整句', hint: '听音盲写整句' },
    { id: 'fulltext', stepNum: 3, label: '全文默写', hint: '静音无音频挑战' },
  ];

  return (
    <div className="space-y-5">
      {/* 顶部三关顺序闯关条 + 倍速/循环控制 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex max-w-full overflow-x-auto no-scrollbar items-center p-1 rounded-xl border gap-1"
          style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
        >
          {stagesMeta.map((m, idx) => {
            const unlocked = isStageUnlocked(m.id);
            const done = completedStages[m.id];
            const active = style === m.id;
            return (
              <React.Fragment key={m.id}>
                <button
                  type="button"
                  onClick={() => handleSelectStage(m.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
                    active ? 'text-white' : ''
                  } ${unlocked ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
                  style={
                    active
                      ? { backgroundColor: 'var(--accent)' }
                      : { color: done ? '#10b981' : 'var(--text-secondary)' }
                  }
                  title={unlocked ? m.hint : '请先完成上一关解锁'}
                >
                  {done ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : !unlocked ? (
                    <Lock className="w-3 h-3 shrink-0" />
                  ) : null}
                  <span>
                    {m.stepNum}. {m.label}
                  </span>
                </button>
                {idx < stagesMeta.length - 1 && (
                  <ArrowRight className="w-3 h-3 opacity-35 shrink-0" />
                )}
              </React.Fragment>
            );
          })}
        </div>

        {style !== 'fulltext' ? (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setAutoLoop((v) => !v)}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium border flex items-center gap-1 cursor-pointer ${
                autoLoop ? 'text-emerald-400 border-emerald-500/40' : ''
              }`}
              style={
                !autoLoop
                  ? { borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }
                  : undefined
              }
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>{autoLoop ? `循环(${loopGapSec}s)` : '手动重播'}</span>
            </button>

            {autoLoop && (
              <select
                value={loopGapSec}
                onChange={(e) => setLoopGapSec(Number(e.target.value))}
                className="px-1.5 py-1 rounded-lg text-xs font-mono-code border cursor-pointer outline-none"
                style={{
                  backgroundColor: 'var(--bg-secondary)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-secondary)',
                }}
              >
                <option value={1.5}>1.5s</option>
                <option value={3}>3s</option>
                <option value={5}>5s</option>
              </select>
            )}

            {[0.75, 1.0].map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => onChangeRate(r)}
                className={`px-2 py-1 rounded-lg text-xs font-mono-code border cursor-pointer ${
                  speechRate === r ? 'text-white' : ''
                }`}
                style={
                  speechRate === r
                    ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)' }
                    : { borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }
                }
              >
                {r}x
              </button>
            ))}
          </div>
        ) : (
          <div
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl border text-xs font-semibold text-amber-400"
            style={{
              backgroundColor: 'rgba(245, 158, 11, 0.1)',
              borderColor: 'rgba(245, 158, 11, 0.35)',
            }}
          >
            <VolumeX className="w-3.5 h-3.5" />
            <span>终极静音默写 · 不可听音</span>
          </div>
        )}
      </div>

      {lockNotice && (
        <div
          className="px-3.5 py-2 rounded-xl border text-xs flex items-center justify-between gap-2 text-amber-400"
          style={{
            backgroundColor: 'rgba(245, 158, 11, 0.08)',
            borderColor: 'rgba(245, 158, 11, 0.3)',
          }}
        >
          <span>{lockNotice}</span>
          <button
            type="button"
            onClick={() => setLockNotice(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            知道了
          </button>
        </div>
      )}

      {/* ======================== 第 3 关：全文默写（静音 · 双模式） ======================== */}
      {style === 'fulltext' ? (
        <div className="space-y-4">
          {/* 顶部子模式切换 + 中文对照开关 + 进度 */}
          <div
            className="p-4 rounded-2xl border flex flex-wrap items-center justify-between gap-3"
            style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
          >
            <div className="flex items-center gap-2">
              <div
                className="inline-flex p-1 rounded-xl border gap-1"
                style={{ backgroundColor: 'var(--bg-card)', borderColor: 'var(--border-color)' }}
              >
                <button
                  type="button"
                  onClick={() => setFullSubMode('chunks')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                    fullSubMode === 'chunks' ? 'text-white' : ''
                  }`}
                  style={
                    fullSubMode === 'chunks'
                      ? { backgroundColor: 'var(--accent)' }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>词块逐词点亮</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFullSubMode('textarea')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
                    fullSubMode === 'textarea' ? 'text-white' : ''
                  }`}
                  style={
                    fullSubMode === 'textarea'
                      ? { backgroundColor: 'var(--accent)' }
                      : { color: 'var(--text-secondary)' }
                  }
                >
                  <AlignLeft className="w-3.5 h-3.5" />
                  <span>整篇自由默写</span>
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowFullZh((v) => !v)}
                className="px-3 py-1.5 rounded-xl border text-xs flex items-center gap-1 cursor-pointer"
                style={{
                  borderColor: showFullZh ? 'var(--accent)' : 'var(--border-color)',
                  color: showFullZh ? 'var(--accent)' : 'var(--text-secondary)',
                }}
              >
                <Languages className="w-3.5 h-3.5" />
                <span>{showFullZh ? '隐藏中文' : '显示中文'}</span>
              </button>

              {fullSubMode === 'chunks' && (
                <button
                  type="button"
                  onClick={() => {
                    resetFullChunks();
                    focusFirstAvailableInput(0);
                  }}
                  className="px-3 py-1.5 rounded-xl border text-xs flex items-center gap-1 cursor-pointer"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>重置全文词块</span>
                </button>
              )}
            </div>
          </div>

          {fullSubMode === 'chunks' ? (
            <div className="space-y-4">
              {/* 词块默写总进度条 */}
              <div
                className="px-4 py-3 rounded-2xl border space-y-2"
                style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
              >
                <div className="flex items-center justify-between text-xs">
                  <span style={{ color: 'var(--text-secondary)' }}>
                    全文词块点亮进度（不能听音 · 拼对即刻点亮并自动跳词）
                  </span>
                  <span className="font-mono-code font-bold text-emerald-400">
                    {fullSolvedCount} / {allFullWords.length} 词 ({fullProgressPct}%)
                  </span>
                </div>
                <div
                  className="h-2 rounded-full overflow-hidden"
                  style={{ backgroundColor: 'var(--bg-card)' }}
                >
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${fullProgressPct}%`,
                      background: 'linear-gradient(90deg, #0ea5e9 0%, #10b981 100%)',
                    }}
                  />
                </div>
              </div>

              {/* 全文按句展示词块，跨句顺滑自动跳转 */}
              <div className="space-y-3">
                {fullSentenceWordGroups.map((group) => {
                  const sentenceSolved =
                    group.words.length > 0 &&
                    group.words.every((_, i) => fullSlotSolved[group.startFlatIdx + i]);

                  return (
                    <div
                      key={group.sentence.id}
                      className="p-4 rounded-2xl border space-y-3 transition"
                      style={{
                        backgroundColor: 'var(--bg-secondary)',
                        borderColor: sentenceSolved
                          ? 'rgba(16, 185, 129, 0.45)'
                          : 'var(--border-color)',
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2">
                          <span
                            className="px-2 py-0.5 rounded-md text-[11px] font-mono-code font-bold shrink-0"
                            style={{
                              backgroundColor: sentenceSolved
                                ? 'rgba(16, 185, 129, 0.16)'
                                : 'var(--bg-card)',
                              color: sentenceSolved ? '#34d399' : 'var(--text-muted)',
                            }}
                          >
                            {String(group.sentenceIndex + 1).padStart(2, '0')}
                          </span>
                          {showFullZh && (
                            <span
                              className="text-sm leading-relaxed"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {group.sentence.zh}
                            </span>
                          )}
                        </div>
                        {sentenceSolved && (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-3">
                        {group.words.map((word, wIdx) => {
                          const flatIdx = group.startFlatIdx + wIdx;
                          const solved = fullSlotSolved[flatIdx];
                          const val = fullSlotValues[flatIdx] ?? '';
                          return (
                            <div key={flatIdx} className="inline-flex flex-col items-center gap-1">
                              <input
                                ref={(el) => {
                                  fullSlotRefs.current[flatIdx] = el;
                                }}
                                type="text"
                                autoCapitalize="none"
                                autoCorrect="off"
                                autoComplete="off"
                                spellCheck={false}
                                enterKeyHint="next"
                                value={val}
                                disabled={solved}
                                autoFocus={flatIdx === 0}
                                onFocus={(e) => {
                                  e.currentTarget.scrollIntoView({
                                    behavior: 'smooth',
                                    block: 'center',
                                  });
                                }}
                                onChange={(e) => handleFullSlotChange(flatIdx, e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === ' ' || e.key === 'Tab') {
                                    if (e.key === ' ') e.preventDefault();
                                    const next = fullSlotSolved.findIndex(
                                      (d, i) => i > flatIdx && !d
                                    );
                                    if (next !== -1) fullSlotRefs.current[next]?.focus();
                                  } else if (e.key === 'Backspace' && val === '') {
                                    for (let prev = flatIdx - 1; prev >= 0; prev--) {
                                      if (!fullSlotSolved[prev]) {
                                        e.preventDefault();
                                        fullSlotRefs.current[prev]?.focus();
                                        break;
                                      }
                                    }
                                  }
                                }}
                                placeholder={'·'.repeat(word.length)}
                                style={{
                                  width: `${Math.max(44, word.length * 12 + 18)}px`,
                                  backgroundColor: solved
                                    ? 'rgba(16, 185, 129, 0.16)'
                                    : 'var(--bg-card)',
                                  borderColor: solved ? 'var(--success)' : 'var(--border-strong)',
                                  color: solved ? '#34d399' : 'var(--text-primary)',
                                }}
                                className={`px-2 py-1.5 rounded-xl border text-center font-mono-code text-sm font-semibold outline-none focus:ring-2 focus:ring-sky-400/60 transition ${
                                  solved ? 'animate-pop-in' : ''
                                }`}
                              />
                              {!solved && (
                                <button
                                  type="button"
                                  onClick={() => handleHintFullSlot(flatIdx)}
                                  className="text-[10px] opacity-60 hover:opacity-100 text-amber-400 cursor-pointer"
                                  title="仅提示1个字母（静音默写不播音）"
                                >
                                  提示
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>

              {!fullChunksDone ? (
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      const firstUnsolved = fullSlotSolved.findIndex((d) => !d);
                      if (firstUnsolved !== -1) handleHintFullSlot(firstUnsolved);
                    }}
                    className="px-3.5 py-2 rounded-xl border text-xs flex items-center gap-1.5 cursor-pointer"
                    style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                  >
                    <HelpCircle className="w-3.5 h-3.5 text-amber-400" />
                    <span>提示当前词 1 个字母</span>
                  </button>
                  <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                    空格 / Tab 跳下一词 · Backspace 返回上一词
                  </span>
                </div>
              ) : (
                <div
                  className="p-5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-pop-in"
                  style={{
                    backgroundColor: 'rgba(16, 185, 129, 0.12)',
                    borderColor: 'rgba(16, 185, 129, 0.45)',
                  }}
                >
                  <div className="flex items-center gap-3">
                    <Trophy className="w-7 h-7 text-amber-400 shrink-0" />
                    <div>
                      <div className="font-bold text-sm text-emerald-400">
                        太强了！盲写三关全部通关（全文词块 100% 静音点亮）
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                        你已按顺序完成「逐词点亮 → 硬核整句 → 全文默写」，可以前往「4. 复读精练」打磨口语啦！
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      resetFullChunks();
                      focusFirstAvailableInput(0);
                    }}
                    className="px-4 py-2 rounded-xl text-xs font-bold text-white cursor-pointer shrink-0"
                    style={{ backgroundColor: 'var(--success)' }}
                  >
                    再默写一遍
                  </button>
                </div>
              )}
            </div>
          ) : (
            /* 子模式 B：整篇自由默写（静音） */
            <div className="space-y-4">
              {showFullZh && (
                <div
                  className="p-4 rounded-2xl border text-sm leading-relaxed"
                  style={{
                    backgroundColor: 'var(--bg-secondary)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  {sentences.map((s) => s.zh).join(' ')}
                </div>
              )}
              <textarea
                ref={fullTextareaRef}
                rows={7}
                value={fullInput}
                onChange={(e) => setFullInput(e.target.value)}
                placeholder="静音状态下一次性默写整篇英文课文..."
                className="w-full p-4 rounded-2xl border font-mono-code text-sm outline-none focus:ring-2 focus:ring-sky-400/50"
                style={{
                  backgroundColor: 'var(--bg-secondary)',
                  borderColor: 'var(--border-color)',
                  color: 'var(--text-primary)',
                }}
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setFullInput('');
                    setFullDiff(null);
                    fullTextareaRef.current?.focus();
                  }}
                  className="px-4 py-2 rounded-xl border text-xs flex items-center gap-1 cursor-pointer"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>清空</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const res = diffSentence(sentences.map((s) => s.en).join(' '), fullInput);
                    setFullDiff(res);
                    if (res.accuracy >= 85) {
                      playSuccessChord();
                      markStageCompleted('fulltext');
                      onSentenceCompleted?.(res.correctCount);
                    }
                  }}
                  className="px-5 py-2 rounded-xl text-sm font-semibold text-white cursor-pointer"
                  style={{ backgroundColor: 'var(--accent)' }}
                >
                  批改整篇
                </button>
              </div>
              {fullDiff && (
                <div
                  className="p-5 rounded-2xl border space-y-3"
                  style={{
                    backgroundColor: 'var(--bg-secondary)',
                    borderColor: 'var(--border-color)',
                  }}
                >
                  <div className="font-bold text-sm text-emerald-400">
                    全篇准确率：{fullDiff.accuracy}% ({fullDiff.correctCount}/
                    {fullDiff.totalExpected} 词)
                    {fullDiff.accuracy >= 85 && ' · 已通关！'}
                  </div>
                  <DiffDisplay tokens={fullDiff.tokens} />
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* 音频播控卡片（仅第 1、2 关） */}
          <div
            className="p-5 rounded-2xl border flex items-center justify-between gap-4"
            style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
          >
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => {
                  handlePlayCurrent();
                  if (!sentenceDone) focusFirstAvailableInput();
                }}
                className={`w-12 h-12 rounded-2xl flex items-center justify-center text-white cursor-pointer transition shrink-0 ${
                  isPlaying ? 'scale-105 ring-4 ring-sky-400/30' : 'hover:scale-105'
                }`}
                style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
              >
                {isSynthesizing ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Volume2 className="w-5 h-5" />
                )}
              </button>
              <div>
                <div className="text-sm font-semibold">
                  {style === 'slots' ? '第 1 关 · 逐词点亮' : '第 2 关 · 硬核整句'} · 第{' '}
                  {index + 1} / {sentences.length} 句
                </div>
                <div className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  {style === 'slots'
                    ? '每拼对一个词即刻亮绿，全部完成后自动解锁「第 2 关：硬核整句」'
                    : '输入整句后按 Enter 校验，全部完成后自动解锁「第 3 关：全文静音默写」'}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => {
                setShowZh((v) => !v);
                if (!sentenceDone) focusFirstAvailableInput();
              }}
              className="px-3 py-1.5 rounded-xl border text-xs flex items-center gap-1 cursor-pointer shrink-0"
              style={{
                borderColor: showZh ? 'var(--accent)' : 'var(--border-color)',
                color: showZh ? 'var(--accent)' : 'var(--text-secondary)',
              }}
            >
              <Languages className="w-3.5 h-3.5" />
              <span>{showZh ? '隐藏中文' : '看中文提示'}</span>
            </button>
          </div>

          {showZh && (
            <div
              className="px-4 py-3 rounded-xl border text-sm"
              style={{
                backgroundColor: 'rgba(56,189,248,0.08)',
                borderColor: 'rgba(56,189,248,0.3)',
                color: 'var(--text-primary)',
              }}
            >
              {current.zh}
            </div>
          )}

          {/* 第 1 关：逐词点亮词槽 */}
          {style === 'slots' && (
            <div className="space-y-5">
              <div
                className="p-6 rounded-2xl border flex flex-wrap items-center gap-x-2.5 gap-y-4"
                style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
              >
                {expectedWords.map((word, wIdx) => {
                  const solved = slotSolved[wIdx];
                  const val = slotValues[wIdx] ?? '';
                  return (
                    <div key={wIdx} className="inline-flex flex-col items-center gap-1">
                      <input
                        ref={(el) => {
                          slotInputRefs.current[wIdx] = el;
                        }}
                        type="text"
                        autoCapitalize="none"
                        autoCorrect="off"
                        autoComplete="off"
                        spellCheck={false}
                        enterKeyHint="next"
                        value={val}
                        disabled={solved}
                        autoFocus={wIdx === 0}
                        onFocus={(e) => {
                          e.currentTarget.scrollIntoView({
                            behavior: 'smooth',
                            block: 'center',
                          });
                        }}
                        onChange={(e) => handleSlotChange(wIdx, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === ' ' || e.key === 'Tab') {
                            if (e.key === ' ') e.preventDefault();
                            const next = slotSolved.findIndex((d, i) => i > wIdx && !d);
                            if (next !== -1) slotInputRefs.current[next]?.focus();
                          } else if (e.key === 'Backspace' && val === '') {
                            for (let prev = wIdx - 1; prev >= 0; prev--) {
                              if (!slotSolved[prev]) {
                                e.preventDefault();
                                slotInputRefs.current[prev]?.focus();
                                break;
                              }
                            }
                          }
                        }}
                        placeholder={'·'.repeat(word.length)}
                        style={{
                          width: `${Math.max(48, word.length * 13 + 20)}px`,
                          backgroundColor: solved
                            ? 'rgba(16, 185, 129, 0.16)'
                            : 'var(--bg-card)',
                          borderColor: solved ? 'var(--success)' : 'var(--border-strong)',
                          color: solved ? '#34d399' : 'var(--text-primary)',
                        }}
                        className={`px-2 py-2 rounded-xl border text-center font-mono-code text-base font-semibold outline-none focus:ring-2 focus:ring-sky-400/60 transition ${
                          solved ? 'animate-pop-in' : ''
                        }`}
                      />
                      {!solved && (
                        <div className="flex items-center gap-1.5 text-[10px]">
                          <button
                            type="button"
                            onClick={() => handleSpeakSingleWord(word, wIdx)}
                            className="opacity-65 hover:opacity-100 text-sky-400 cursor-pointer"
                            title="单听这个词"
                          >
                            听词
                          </button>
                          <span className="opacity-30">|</span>
                          <button
                            type="button"
                            onClick={() => handleHintSlot(wIdx)}
                            className="opacity-65 hover:opacity-100 text-amber-400 cursor-pointer"
                            title="提示1个字母"
                          >
                            提示
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {!sentenceDone && (
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => {
                      const firstUnsolved = slotSolved.findIndex((d) => !d);
                      if (firstUnsolved !== -1) handleHintSlot(firstUnsolved);
                    }}
                    className="px-3.5 py-2 rounded-xl border text-xs flex items-center gap-1.5 cursor-pointer"
                    style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                  >
                    <HelpCircle className="w-3.5 h-3.5 text-amber-400" />
                    <span>提示当前词1个字母</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleRevealSentence}
                    className="px-3.5 py-2 rounded-xl border text-xs flex items-center gap-1.5 text-rose-400 cursor-pointer"
                    style={{ borderColor: 'var(--border-color)' }}
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>实在听不出 · 看答案</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 第 2 关：硬核整句盲写 */}
          {style === 'hardcore' && (
            <form onSubmit={handleHardcoreSubmit} className="space-y-4">
              <input
                ref={hardcoreInputRef}
                type="text"
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                enterKeyHint="done"
                autoFocus
                disabled={sentenceDone}
                value={hardcoreInput}
                onFocus={(e) => {
                  e.currentTarget.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }}
                onChange={(e) => setHardcoreInput(e.target.value)}
                placeholder="键入完整英文句子，按 Enter 校验..."
                className="w-full px-4 py-3.5 rounded-2xl border font-mono-code text-base outline-none focus:ring-2 focus:ring-sky-400/50"
                style={{
                  backgroundColor: 'var(--bg-secondary)',
                  borderColor: sentenceDone ? 'var(--success)' : 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              />
              {!sentenceDone && (
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    onClick={handleRevealSentence}
                    className="px-3.5 py-2 rounded-xl border text-xs text-rose-400 cursor-pointer"
                    style={{ borderColor: 'var(--border-color)' }}
                  >
                    看答案并记错题
                  </button>
                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-xl text-sm font-semibold text-white cursor-pointer"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    校验整句 (Enter)
                  </button>
                </div>
              )}
              {hardcoreDiff && !sentenceDone && (
                <div
                  className="p-4 rounded-2xl border space-y-2"
                  style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--warning)' }}
                >
                  <div className="text-xs font-semibold text-amber-400">
                    匹配度 {hardcoreDiff.accuracy}% · 标红处请边听边改
                  </div>
                  <DiffDisplay tokens={hardcoreDiff.tokens} />
                </div>
              )}
            </form>
          )}

          {/* 过关正向激励横幅 */}
          {sentenceDone && (
            <div
              className="p-5 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 animate-pop-in"
              style={{
                backgroundColor: 'rgba(16, 185, 129, 0.1)',
                borderColor: 'rgba(16, 185, 129, 0.4)',
              }}
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2 font-bold text-sm text-emerald-400">
                  <CheckCircle2 className="w-5 h-5" />
                  <Sparkles className="w-4 h-4" />
                  <span>
                    {isLastSentence
                      ? style === 'slots'
                        ? '第 1 关「逐词点亮」全部完成！已解锁第 2 关'
                        : '第 2 关「硬核整句」全部完成！已解锁第 3 关'
                      : '漂亮！本句听写完成'}
                  </span>
                </div>
                <div className="text-sm font-mono-code font-medium">{current.en}</div>
                <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {current.zh}
                </div>
              </div>

              <button
                ref={nextBtnRef}
                type="button"
                autoFocus
                onClick={handleNext}
                className="px-5 py-2.5 rounded-xl text-sm font-bold text-white flex items-center gap-1.5 cursor-pointer shrink-0"
                style={{ backgroundColor: 'var(--success)' }}
              >
                <span>
                  {!isLastSentence
                    ? '下一句 (Enter)'
                    : style === 'slots'
                    ? '进入第 2 关：硬核整句 (Enter)'
                    : '进入第 3 关：全文默写 (Enter)'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};
