import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Mic,
  Square,
  Volume2,
  Play,
  Bookmark,
  BookmarkCheck,
  Award,
  RotateCcw,
  FastForward,
  AlertCircle,
  Sparkles,
  Download,
  Loader2,
  Headphones,
} from 'lucide-react';
import type {
  AccentType,
  BookId,
  KokoroVoiceId,
  SavedWord,
  SentenceItem,
} from '../../types/lesson';
import { buildUpcomingOrder, playSentence, stopAudio } from '../../utils/audioEngine';
import { VoiceRecorder, type RecordingResult } from '../../utils/recorder';
import { mergeAudioBlobsToWav } from '../../utils/audioMerger';
import {
  aggregateShadowingScores,
  createSpeechRecognizer,
  isSpeechRecognitionSupported,
  scoreSpokenSentence,
  type SpeechScoreReport,
} from '../../utils/speechScoring';
import { transcribeBlobWithWhisper } from '../../utils/whisperAligner';
import { playSuccessChord, playWordTick } from '../../utils/soundFx';

interface ShadowingViewProps {
  bookId: BookId;
  lessonId: number;
  sentences: SentenceItem[];
  voiceId: KokoroVoiceId;
  accent: AccentType;
  speechRate: number;
  onChangeRate: (rate: number) => void;
  savedWords: SavedWord[];
  onToggleSaveWord: (word: string, contextEn: string, contextZh: string) => void;
  onAudioCached?: () => void;
  onOverallScore?: (overallScore: number) => void;
}

export const ShadowingView: React.FC<ShadowingViewProps> = ({
  sentences,
  voiceId,
  accent,
  speechRate,
  onChangeRate,
  savedWords,
  onToggleSaveWord,
  onAudioCached,
  onOverallScore,
}) => {
  const [bilingualView, setBilingualView] = useState<'both' | 'en' | 'zh'>('both');
  const [autoAdvance, setAutoAdvance] = useState<boolean>(true);

  // 当前录音态（先由用户读）
  const [activeIdx, setActiveIdx] = useState<number>(0);
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [micSpectrum, setMicSpectrum] = useState<number[]>(Array(16).fill(0.15));
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [micError, setMicError] = useState<string | null>(null);

  // 每句的评分与“最后一次录音”记录
  const [sentenceReports, setSentenceReports] = useState<Record<number, SpeechScoreReport>>({});
  const [lastRecordings, setLastRecordings] = useState<Record<number, RecordingResult>>({});
  const [playingUserIdx, setPlayingUserIdx] = useState<number | null>(null);
  const [playingOrigIdx, setPlayingOrigIdx] = useState<number | null>(null);

  // 整篇合并音频状态（全文预览区播放）
  const [mergedAudio, setMergedAudio] = useState<{
    url: string;
    durationSec: number;
    count: number;
  } | null>(null);
  const [isMerging, setIsMerging] = useState(false);
  const [showFullPreview, setShowFullPreview] = useState(false);

  const [selectedWordPopup, setSelectedWordPopup] = useState<{
    word: string;
    contextEn: string;
    contextZh: string;
  } | null>(null);

  const isMountedRef = useRef(true);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const recognizerRef = useRef<{ start: () => void; stop: () => void } | null>(null);
  const transcriptRef = useRef('');
  const userAudioRef = useRef<HTMLAudioElement | null>(null);
  const sentenceRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const recordingsRef = useRef(lastRecordings);
  recordingsRef.current = lastRecordings;
  const reportsRef = useRef(sentenceReports);
  reportsRef.current = sentenceReports;

  const speechSupported = isSpeechRecognitionSupported();

  const stopUserAudio = useCallback(() => {
    if (userAudioRef.current) {
      userAudioRef.current.pause();
      userAudioRef.current = null;
    }
    setPlayingUserIdx(null);
  }, []);

  const stopMic = useCallback(async () => {
    recognizerRef.current?.stop();
    recognizerRef.current = null;
    const rec = recorderRef.current;
    recorderRef.current = null;
    setIsRecording(false);
    setMicSpectrum(Array(16).fill(0.15));
    if (rec) {
      return await rec.stop();
    }
    return null;
  }, []);

  // 切换文章时重置
  useEffect(() => {
    stopAudio();
    stopUserAudio();
    void stopMic();
    Object.values(recordingsRef.current).forEach((r) => URL.revokeObjectURL(r.url));
    setLastRecordings({});
    setSentenceReports({});
    setActiveIdx(0);
    setShowFullPreview(false);
    setMergedAudio((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentences]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopAudio();
      stopUserAudio();
      recognizerRef.current?.stop();
      void recorderRef.current?.stop();
    };
  }, [stopUserAudio]);

  const targetIndices = useMemo(() => sentences.map((_, i) => i), [sentences]);

  const overallSummary = useMemo(
    () => aggregateShadowingScores(sentenceReports, targetIndices),
    [sentenceReports, targetIndices]
  );

  const recordedCount = Object.keys(lastRecordings).length;

  /** 将当前所有已录句子的“最后一次录音”按句序合并成一个完整的 WAV 音频 */
  const rebuildMergedAudio = useCallback(
    async (recMap: Record<number, RecordingResult>) => {
      const orderedBlobs: Blob[] = [];
      for (let i = 0; i < sentences.length; i++) {
        if (recMap[i]?.blob) {
          orderedBlobs.push(recMap[i].blob);
        }
      }
      if (orderedBlobs.length === 0) return;

      setIsMerging(true);
      try {
        const res = await mergeAudioBlobsToWav(orderedBlobs, 0.45);
        if (!isMountedRef.current) {
          URL.revokeObjectURL(res.url);
          return;
        }
        setMergedAudio((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return { url: res.url, durationSec: res.durationSec, count: orderedBlobs.length };
        });
      } catch {
        // 忽略个别音频解码异常
      } finally {
        if (isMountedRef.current) setIsMerging(false);
      }
    },
    [sentences.length]
  );

  /** 先由用户开始朗读第 idx 句 */
  const startRecordingSentence = useCallback(
    async (idx: number) => {
      const s = sentences[idx];
      if (!s) return;
      stopAudio();
      stopUserAudio();
      setPlayingOrigIdx(null);
      await stopMic();

      setActiveIdx(idx);
      setMicError(null);
      setLiveTranscript('');
      transcriptRef.current = '';
      window.setTimeout(() => {
        sentenceRefs.current[idx]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 60);

      try {
        const rec = new VoiceRecorder();
        recorderRef.current = rec;
        await rec.start((bars) => {
          if (isMountedRef.current) setMicSpectrum(bars.slice(0, 16));
        });
        if (!isMountedRef.current) {
          await rec.stop();
          return;
        }
        setIsRecording(true);
        const speechRec = createSpeechRecognizer(accent, (text) => {
          transcriptRef.current = text;
          if (isMountedRef.current) setLiveTranscript(text);
        });
        recognizerRef.current = speechRec;
        speechRec?.start();
      } catch {
        setIsRecording(false);
        setMicError('未获取到麦克风权限，请允许麦克风访问后开始朗读。');
      }
    },
    [sentences, accent, stopUserAudio, stopMic]
  );

  /** 结束当前句录音 -> 立刻打分 + 保存最后一次录音 + 视情况推进下一句或全文合成 */
  const finishRecordingSentence = useCallback(
    async (goNextIfPossible: boolean) => {
      const idx = activeIdx;
      const s = sentences[idx];
      const recResult = await stopMic();
      if (!s || !isMountedRef.current) return;

      // 等待 180ms 接收末尾识别文本
      await new Promise((r) => window.setTimeout(r, 180));
      if (!isMountedRef.current) return;

      // 1. 保存该句“最后一次录音”
      let updatedRecordings = recordingsRef.current;
      if (recResult) {
        const old = recordingsRef.current[idx];
        if (old?.url) URL.revokeObjectURL(old.url);
        updatedRecordings = { ...recordingsRef.current, [idx]: recResult };
        recordingsRef.current = updatedRecordings;
        setLastRecordings(updatedRecordings);
      }

      // 2. 立即给本句打分（原生识别为空时自动启用本地 Whisper 识别录音 Blob 兜底）
      let spoken = transcriptRef.current.trim();
      if (!spoken && recResult?.blob) {
        spoken = await transcribeBlobWithWhisper(recResult.blob);
      }
      if (!isMountedRef.current) return;

      const scored = scoreSpokenSentence(s.en, spoken, recResult?.durationMs);
      const updatedReports = { ...reportsRef.current, [idx]: scored };
      reportsRef.current = updatedReports;
      setSentenceReports(updatedReports);

      if (scored.mode === 'scored') {
        if (scored.overall >= 80) playSuccessChord();
        else playWordTick();
      }

      // 3. 若已读完最后一句（或所有句子均已录完），自动合成整篇音频并展开全文预览
      const allRecorded = Object.keys(updatedRecordings).length >= sentences.length;
      if (idx >= sentences.length - 1 || allRecorded) {
        const summary = aggregateShadowingScores(updatedReports, targetIndices);
        if (summary.scoredCount > 0) {
          onOverallScore?.(summary.overall);
        }
        setShowFullPreview(true);
        void rebuildMergedAudio(updatedRecordings);
        return;
      }

      // 4. 若勾选自动连读下一句，平滑进入下一句继续由用户朗读
      if (goNextIfPossible && autoAdvance && idx + 1 < sentences.length) {
        setActiveIdx(idx + 1);
        window.setTimeout(() => {
          if (isMountedRef.current) {
            void startRecordingSentence(idx + 1);
          }
        }, 420);
      }
    },
    [
      activeIdx,
      sentences,
      stopMic,
      targetIndices,
      onOverallScore,
      rebuildMergedAudio,
      autoAdvance,
      startRecordingSentence,
    ]
  );

  const handlePlayOriginal = (idx: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const s = sentences[idx];
    if (!s) return;
    stopUserAudio();
    void stopMic();
    setPlayingOrigIdx(idx);

    playSentence({
      text: s.en,
      audioUrl: s.audioUrl,
      startSec: s.startSec,
      endSec: s.endSec,
      voiceId,
      accent,
      rate: speechRate,
      upcomingTexts: buildUpcomingOrder(
        sentences.map((item) => item.en),
        idx
      ),
      onCacheHit: (hit) => {
        if (!hit) onAudioCached?.();
      },
      onEnd: () => {
        if (isMountedRef.current) setPlayingOrigIdx(null);
      },
      onError: () => {
        if (isMountedRef.current) setPlayingOrigIdx(null);
      },
    });
  };

  const handlePlayMine = (idx: number, e?: React.MouseEvent) => {
    e?.stopPropagation();
    const rec = lastRecordings[idx];
    if (!rec?.url) return;
    stopAudio();
    setPlayingOrigIdx(null);
    void stopMic();
    stopUserAudio();

    const audio = new Audio(rec.url);
    userAudioRef.current = audio;
    setPlayingUserIdx(idx);
    audio.onended = () => setPlayingUserIdx(null);
    audio.onerror = () => setPlayingUserIdx(null);
    void audio.play().catch(() => setPlayingUserIdx(null));
  };

  const handleWordClick = (rawWord: string, s: SentenceItem, e: React.MouseEvent) => {
    e.stopPropagation();
    const clean = rawWord.replace(/^[^a-zA-Z']+|[^a-zA-Z']+$/g, '');
    if (!clean) return;
    stopUserAudio();
    void stopMic();
    setSelectedWordPopup({ word: clean, contextEn: s.en, contextZh: s.zh });
    playSentence({ text: clean, voiceId, accent, rate: 0.92 });
  };

  const isSaved = (word: string) =>
    savedWords.some((w) => w.word.toLowerCase() === word.toLowerCase());

  return (
    <div className="space-y-5">
      {/* 顶部控制台：先由用户朗读 -> 打分 -> 整篇合成 */}
      <div
        className="p-5 rounded-2xl border space-y-4"
        style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {!isRecording ? (
              <button
                onClick={() => void startRecordingSentence(activeIdx)}
                className="px-5 py-2.5 rounded-xl text-sm font-bold text-white flex items-center gap-2 cursor-pointer shadow-md"
                style={{ background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)' }}
              >
                <Mic className="w-4 h-4" />
                <span>
                  {recordedCount === 0
                    ? '先由我读 · 从第 1 句开始'
                    : `继续朗读第 ${activeIdx + 1} 句`}
                </span>
              </button>
            ) : (
              <>
                <button
                  onClick={() => void finishRecordingSentence(true)}
                  className="px-5 py-2.5 rounded-xl text-sm font-bold text-white bg-emerald-500 hover:bg-emerald-600 flex items-center gap-2 cursor-pointer shadow-md"
                >
                  <FastForward className="w-4 h-4" />
                  <span>
                    {activeIdx + 1 < sentences.length && autoAdvance
                      ? '读完了 · 打分并进下一句'
                      : '读完了 · 立即打分'}
                  </span>
                </button>
                <button
                  onClick={() => void stopMic()}
                  className="px-3.5 py-2.5 rounded-xl border text-xs font-medium text-rose-400 flex items-center gap-1 cursor-pointer"
                  style={{ borderColor: 'rgba(244,63,94,0.4)' }}
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>取消录音</span>
                </button>
              </>
            )}

            <label
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs cursor-pointer select-none"
              style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
            >
              <input
                type="checkbox"
                checked={autoAdvance}
                onChange={(e) => setAutoAdvance(e.target.checked)}
                className="accent-emerald-500"
              />
              <span>打分后自动读下一句</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {recordedCount > 0 && (
              <button
                onClick={() => {
                  setShowFullPreview(true);
                  void rebuildMergedAudio(lastRecordings);
                }}
                className="px-3.5 py-2 rounded-xl font-semibold text-white flex items-center gap-1.5 cursor-pointer"
                style={{ backgroundColor: 'var(--accent)' }}
              >
                <Headphones className="w-3.5 h-3.5" />
                <span>合成全文我的录音 ({recordedCount}/{sentences.length})</span>
              </button>
            )}

            {[0.75, 1.0, 1.2].map((r) => (
              <button
                key={r}
                onClick={() => onChangeRate(r)}
                className={`px-2 py-1 rounded-lg border cursor-pointer font-mono-code ${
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
        </div>

        {micError && (
          <div className="p-3 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-400 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{micError}</span>
          </div>
        )}

        {/* 双语切换与引导说明 */}
        <div
          className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t text-xs"
          style={{ borderColor: 'var(--border-color)' }}
        >
          <div className="flex gap-1.5">
            {(
              [
                { id: 'both', label: '双语对照' },
                { id: 'en', label: '仅看英文' },
                { id: 'zh', label: '仅看中文' },
              ] as const
            ).map((v) => (
              <button
                key={v.id}
                onClick={() => setBilingualView(v.id)}
                className={`px-2.5 py-1 rounded-lg border cursor-pointer ${
                  bilingualView === v.id ? 'text-white' : ''
                }`}
                style={
                  bilingualView === v.id
                    ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)' }
                    : { borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }
                }
              >
                {v.label}
              </button>
            ))}
          </div>

          <span style={{ color: 'var(--text-muted)' }}>
            {speechSupported
              ? '💡 先自己读再打分；每句均可独立点听「原音」或「我的发音」，最后自动合成整篇音频'
              : '当前浏览器不支持自动识别，仍支持每句录音、对比回放与整篇音频合成'}
          </span>
        </div>
      </div>

      {/* 全文预览与整篇用户录音合成播放器 + 整体打分报告 */}
      {showFullPreview && (
        <div
          className="glass-panel rounded-3xl p-6 space-y-5 animate-pop-in"
          style={{ borderColor: 'rgba(16,185,129,0.45)' }}
        >
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div
                className="w-18 h-18 px-3 py-2 rounded-2xl flex flex-col items-center justify-center font-black text-white shadow-lg shrink-0"
                style={{
                  background:
                    overallSummary.overall >= 85
                      ? 'linear-gradient(135deg, #10b981, #0ea5e9)'
                      : 'linear-gradient(135deg, #f59e0b, #0ea5e9)',
                }}
              >
                <span className="text-2xl leading-none">{overallSummary.overall}</span>
                <span className="text-[10px] opacity-90 mt-1">RANK {overallSummary.grade}</span>
              </div>
              <div>
                <div className="flex items-center gap-2 font-extrabold text-base sm:text-lg">
                  <Sparkles className="w-5 h-5 text-emerald-400" />
                  <span>全文朗读预览 & 整篇合成音频</span>
                </div>
                <p className="text-xs sm:text-sm mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                  已汇总 {recordedCount}/{sentences.length} 句最后一次录音 · {overallSummary.feedback}
                </p>
              </div>
            </div>

            <button
              onClick={() => {
                setShowFullPreview(false);
                void startRecordingSentence(0);
              }}
              className="px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>从第 1 句重读</span>
            </button>
          </div>

          {/* 合成后的整篇 WAV 音频播放器 */}
          <div
            className="p-4 rounded-2xl border space-y-3"
            style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-bold text-emerald-400 flex items-center gap-1.5">
                <Headphones className="w-4 h-4" />
                {isMerging
                  ? '正在无缝拼接你的每一句最后一次录音...'
                  : mergedAudio
                  ? `整篇我的朗读已合成（共 ${mergedAudio.count} 句 · 总时长 ${mergedAudio.durationSec}s）`
                  : '点击右上角按钮合成整篇音频'}
              </span>

              {mergedAudio && (
                <a
                  href={mergedAudio.url}
                  download={`my-reading-full.wav`}
                  className="px-3 py-1 rounded-lg border text-xs font-medium flex items-center gap-1 hover:border-sky-400 hover:text-sky-400"
                  style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>下载整篇 WAV</span>
                </a>
              )}
            </div>

            {isMerging ? (
              <div className="py-3 flex items-center justify-center gap-2 text-xs text-sky-400">
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>音频编码合成中...</span>
              </div>
            ) : mergedAudio ? (
              <audio controls src={mergedAudio.url} className="w-full h-10" />
            ) : null}
          </div>

          {/* 整篇三维指标 */}
          {overallSummary.scoredCount > 0 && (
            <div className="grid grid-cols-3 gap-3">
              {[
                { label: '整篇准确度', val: overallSummary.accuracy, color: '#38bdf8' },
                { label: '整篇完整度', val: overallSummary.completeness, color: '#10b981' },
                { label: '整篇流利度', val: overallSummary.fluency, color: '#a855f7' },
              ].map((m) => (
                <div
                  key={m.label}
                  className="p-3 rounded-2xl border space-y-1.5"
                  style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span style={{ color: 'var(--text-muted)' }}>{m.label}</span>
                    <span className="font-bold font-mono-code">{m.val}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-700/60 overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${m.val}%`, backgroundColor: m.color }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 全文连贯对照预览（边听合成整篇音频边看全文） */}
          <div
            className="p-4 rounded-2xl border space-y-2 max-h-60 overflow-y-auto"
            style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-color)' }}
          >
            <div className="text-xs font-bold" style={{ color: 'var(--text-muted)' }}>
              全文对照预览（可一边播放上方整篇我的录音，一边核对每句得分）
            </div>
            <div className="text-sm leading-relaxed space-y-1.5">
              {sentences.map((s, idx) => {
                const r = sentenceReports[idx];
                return (
                  <p key={s.id} className="flex items-baseline gap-2">
                    <span className="text-[11px] font-mono-code text-sky-400 shrink-0">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className="flex-1">{s.en}</span>
                    {r && r.mode === 'scored' && (
                      <span className="text-[11px] font-mono-code font-bold text-emerald-400 shrink-0">
                        {r.overall}分
                      </span>
                    )}
                  </p>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* 点词即读固定悬浮胶囊（不挤压列表、消除视线跳跃） */}
      {selectedWordPopup && (
        <div
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[min(92vw,420px)] px-4 py-3 rounded-2xl border shadow-2xl backdrop-blur-md flex items-center justify-between gap-3 animate-pop-in"
          style={{
            backgroundColor: 'rgba(15, 23, 42, 0.92)',
            borderColor: 'rgba(56, 189, 248, 0.45)',
          }}
        >
          <div className="flex items-center gap-3">
            <button
              onClick={() =>
                playSentence({ text: selectedWordPopup.word, voiceId, accent, rate: 0.9 })
              }
              className="p-2 rounded-xl bg-sky-500/20 text-sky-400 cursor-pointer"
            >
              <Volume2 className="w-4 h-4" />
            </button>
            <div className="font-bold text-base text-sky-400">{selectedWordPopup.word}</div>
          </div>

          <button
            onClick={() => {
              onToggleSaveWord(
                selectedWordPopup.word,
                selectedWordPopup.contextEn,
                selectedWordPopup.contextZh
              );
              playWordTick();
            }}
            className="px-3.5 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer border"
            style={{
              backgroundColor: isSaved(selectedWordPopup.word)
                ? 'rgba(16,185,129,0.2)'
                : 'var(--bg-card)',
              borderColor: isSaved(selectedWordPopup.word)
                ? 'var(--success)'
                : 'var(--border-strong)',
              color: isSaved(selectedWordPopup.word) ? '#34d399' : 'var(--text-primary)',
            }}
          >
            {isSaved(selectedWordPopup.word) ? (
              <>
                <BookmarkCheck className="w-3.5 h-3.5" />
                <span>已收藏生词</span>
              </>
            ) : (
              <>
                <Bookmark className="w-3.5 h-3.5" />
                <span>收藏生词</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* 逐句复读卡片：每句独立支持「我来读 / 重读」「听原音」「听我的发音」 */}
      <div className="space-y-2.5">
        {sentences.map((s, idx) => {
          const isCurrRec = isRecording && activeIdx === idx;
          const report = sentenceReports[idx];
          const myRec = lastRecordings[idx];
          const words = s.en.split(/\s+/);

          return (
            <div
              key={s.id}
              ref={(el) => {
                sentenceRefs.current[idx] = el;
              }}
              onClick={() => setActiveIdx(idx)}
              className={`p-4 rounded-2xl border transition ${
                isCurrRec
                  ? 'ring-2 ring-emerald-400/70'
                  : activeIdx === idx
                  ? 'border-sky-400/50'
                  : 'hover:border-sky-400/35'
              }`}
              style={{
                backgroundColor: isCurrRec ? 'var(--bg-hover)' : 'var(--bg-secondary)',
                borderColor: isCurrRec ? 'var(--success)' : undefined,
              }}
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div className="space-y-1.5 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-mono-code text-sky-400 font-bold">
                      #{idx + 1}
                    </span>
                    {report && report.mode === 'scored' && (
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold font-mono-code ${
                          report.overall >= 85
                            ? 'bg-emerald-500/20 text-emerald-400'
                            : report.overall >= 70
                            ? 'bg-sky-500/20 text-sky-400'
                            : 'bg-amber-500/20 text-amber-400'
                        }`}
                      >
                        <Award className="w-3 h-3" />
                        {report.overall}分 · {report.grade}
                      </span>
                    )}
                    {myRec && (
                      <span className="text-[10px] text-emerald-400/80">
                        已保存最后一次录音 ({(myRec.durationMs / 1000).toFixed(1)}s)
                      </span>
                    )}
                  </div>

                  {bilingualView !== 'zh' && (
                    <div className="text-base sm:text-lg font-medium leading-relaxed flex flex-wrap gap-x-1.5 gap-y-1">
                      {report && report.mode === 'scored'
                        ? report.words.map((rw, wIdx) => {
                            const cls =
                              rw.status === 'exact'
                                ? 'text-emerald-400'
                                : rw.status === 'close'
                                ? 'text-amber-400 underline decoration-dotted'
                                : 'text-rose-400';
                            return (
                              <span
                                key={wIdx}
                                onClick={(e) => handleWordClick(rw.word, s, e)}
                                className={`rounded px-0.5 hover:bg-sky-500/20 transition cursor-pointer ${cls}`}
                              >
                                {rw.word}
                              </span>
                            );
                          })
                        : words.map((w, wIdx) => (
                            <span
                              key={wIdx}
                              onClick={(e) => handleWordClick(w, s, e)}
                              className="rounded px-0.5 hover:bg-sky-500/20 hover:text-sky-300 transition cursor-pointer"
                            >
                              {w}
                            </span>
                          ))}
                    </div>
                  )}
                  {bilingualView !== 'en' && (
                    <div className="text-xs sm:text-sm" style={{ color: 'var(--text-secondary)' }}>
                      {s.zh}
                    </div>
                  )}

                  {/* 当前句原地录音实时声波与识别反馈 */}
                  {isCurrRec && (
                    <div
                      className="mt-2 p-3 rounded-xl border space-y-1.5 animate-pop-in"
                      style={{
                        backgroundColor: 'var(--bg-card)',
                        borderColor: 'rgba(16,185,129,0.5)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex items-center gap-1.5 text-emerald-400 font-bold">
                          <Mic className="w-3.5 h-3.5 animate-pulse" />
                          <span>正在录音，请大声朗读本句...</span>
                        </span>
                        <div className="flex items-center gap-1 h-4">
                          {micSpectrum.map((v, i) => (
                            <span
                              key={i}
                              className="w-1 rounded-full bg-emerald-400 transition-all duration-75"
                              style={{ height: `${Math.round(4 + v * 12)}px` }}
                            />
                          ))}
                        </div>
                      </div>
                      {liveTranscript && (
                        <div className="text-xs font-mono-code text-emerald-300/90">
                          实时识别：&ldquo;{liveTranscript}&rdquo;
                        </div>
                      )}
                    </div>
                  )}

                  {/* 本句原地打分详情，无需抬头回看顶部 */}
                  {!isCurrRec && report && (
                    <div
                      className="mt-2 px-3 py-2 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2"
                      style={{
                        backgroundColor: 'var(--bg-card)',
                        borderColor: 'var(--border-color)',
                      }}
                    >
                      {report.mode === 'scored' ? (
                        <div className="w-full space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-3 font-mono-code text-[11px]">
                              <span className="text-sky-400">准确 {report.accuracy}%</span>
                              <span className="text-emerald-400">完整 {report.completeness}%</span>
                              <span className="text-purple-400">流利 {report.fluency}%</span>
                            </div>
                            <span className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                              {report.feedback}
                            </span>
                          </div>
                          {report.recognizedText && (
                            <div className="text-[11px] font-mono-code" style={{ color: 'var(--text-muted)' }}>
                              识别结果：&ldquo;{report.recognizedText}&rdquo;
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] text-amber-400">{report.feedback}</span>
                      )}
                    </div>
                  )}
                </div>

                {/* 每句独立操作栏：朗读/重读 + 听原音 + 听我的发音 */}
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isCurrRec) {
                        void finishRecordingSentence(false);
                      } else {
                        void startRecordingSentence(idx);
                      }
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1 cursor-pointer transition ${
                      isCurrRec
                        ? 'bg-emerald-500 text-white'
                        : 'border hover:border-emerald-400 hover:text-emerald-400'
                    }`}
                    style={
                      !isCurrRec
                        ? {
                            backgroundColor: 'var(--bg-card)',
                            borderColor: 'var(--border-strong)',
                            color: 'var(--text-primary)',
                          }
                        : undefined
                    }
                  >
                    <Mic className="w-3.5 h-3.5" />
                    <span>{isCurrRec ? '完成打分' : myRec ? '重读' : '我来读'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => handlePlayOriginal(idx, e)}
                    className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1 cursor-pointer ${
                      playingOrigIdx === idx ? 'border-sky-400 text-sky-400 bg-sky-500/15' : ''
                    }`}
                    style={
                      playingOrigIdx !== idx
                        ? { borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }
                        : undefined
                    }
                    title="听标准原句发音"
                  >
                    <Volume2 className="w-3.5 h-3.5 text-sky-400" />
                    <span>听原音</span>
                  </button>

                  <button
                    type="button"
                    disabled={!myRec}
                    onClick={(e) => handlePlayMine(idx, e)}
                    className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed ${
                      playingUserIdx === idx
                        ? 'border-emerald-400 text-emerald-400 bg-emerald-500/15'
                        : ''
                    }`}
                    style={
                      playingUserIdx !== idx
                        ? { borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }
                        : undefined
                    }
                    title={myRec ? '播放我最后一次的录音' : '朗读后即可回放自己的发音'}
                  >
                    <Play className="w-3.5 h-3.5 text-emerald-400" />
                    <span>听我的</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
