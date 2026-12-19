import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Square,
  SkipBack,
  SkipForward,
  Mic,
  Eye,
  EyeOff,
  Gauge,
  Loader2,
  Award,
  Check,
  X,
  AlertCircle,
  FastForward,
} from 'lucide-react';
import type { AccentType, KokoroVoiceId, SentenceItem } from '../../types/lesson';
import { buildUpcomingOrder, playSentence, stopAudio } from '../../utils/audioEngine';
import { normalizeWords } from '../../utils/diffEngine';
import { VoiceRecorder } from '../../utils/recorder';
import {
  createSpeechRecognizer,
  scoreSpokenSentence,
  type SpeechScoreReport,
} from '../../utils/speechScoring';
import { transcribeBlobWithWhisper } from '../../utils/whisperAligner';
import { playSuccessChord, playWordTick } from '../../utils/soundFx';

interface BlindListenViewProps {
  sentences: SentenceItem[];
  voiceId: KokoroVoiceId;
  accent: AccentType;
  speechRate: number;
  onChangeRate: (rate: number) => void;
  onAudioCached?: () => void;
  onSentenceProgress?: () => void;
}

export const BlindListenView: React.FC<BlindListenViewProps> = ({
  sentences,
  voiceId,
  accent,
  speechRate,
  onChangeRate,
  onAudioCached,
  onSentenceProgress,
}) => {
  const [index, setIndex] = useState(0);
  const [phase, setPhase] = useState<'idle' | 'playing' | 'recording'>('idle');
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [autoFollowRecord, setAutoFollowRecord] = useState(true);
  const [peeking, setPeeking] = useState(false);
  const [spectrum, setSpectrum] = useState<number[]>(Array(16).fill(0.16));
  const [micError, setMicError] = useState<string | null>(null);
  const [reportsByIdx, setReportsByIdx] = useState<Record<number, SpeechScoreReport>>({});

  const isMountedRef = useRef(true);
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const recognizerRef = useRef<{ start: () => void; stop: () => void } | null>(null);
  const transcriptRef = useRef('');
  const autoFollowRef = useRef(autoFollowRecord);
  autoFollowRef.current = autoFollowRecord;

  const current = sentences[index];
  const expectedWords = useMemo(
    () => (current ? normalizeWords(current.en) : []),
    [current]
  );
  const currentReport = reportsByIdx[index];

  const stopRecordingAndScore = useCallback(
    async (shouldScore: boolean) => {
      recognizerRef.current?.stop();
      recognizerRef.current = null;
      const rec = recorderRef.current;
      recorderRef.current = null;
      setSpectrum(Array(16).fill(0.16));
      setPhase('idle');

      const result = rec ? await rec.stop() : null;
      if (!shouldScore || !current || !isMountedRef.current) return;

      // 等待 180ms 接收原生 SpeechRecognition 末尾文本
      await new Promise((r) => window.setTimeout(r, 180));
      if (!isMountedRef.current) return;

      let spoken = transcriptRef.current.trim();
      // 若浏览器原生识别不可用或在国内网络下返回空，自动无缝启用本地离线 Whisper 识别用户录音
      if (!spoken && result?.blob) {
        spoken = await transcribeBlobWithWhisper(result.blob);
      }
      if (!isMountedRef.current) return;

      const scored = scoreSpokenSentence(current.en, spoken, result?.durationMs);
      setReportsByIdx((prev) => ({ ...prev, [index]: scored }));
      onSentenceProgress?.();

      if (scored.mode === 'scored') {
        if (scored.overall >= 80) playSuccessChord();
        else playWordTick();
      }
    },
    [current, index, onSentenceProgress]
  );

  const startRecording = useCallback(async () => {
    if (!current) return;
    stopAudio();
    setMicError(null);
    transcriptRef.current = '';

    try {
      const rec = new VoiceRecorder();
      recorderRef.current = rec;
      await rec.start((bars) => {
        if (isMountedRef.current) setSpectrum(bars.slice(0, 16));
      });
      if (!isMountedRef.current) {
        await rec.stop();
        return;
      }
      setPhase('recording');
      const speechRec = createSpeechRecognizer(accent, (text) => {
        transcriptRef.current = text;
      });
      recognizerRef.current = speechRec;
      speechRec?.start();
    } catch {
      setPhase('idle');
      setMicError('未获取到麦克风权限，请允许麦克风访问以体验盲听跟读打分。');
    }
  }, [current, accent]);

  const playAt = useCallback(
    (targetIdx: number, rateOverride?: number) => {
      const s = sentences[targetIdx];
      if (!s) return;
      void stopRecordingAndScore(false);
      setIndex(targetIdx);
      setMicError(null);

      playSentence({
        text: s.en,
        audioUrl: s.audioUrl,
        startSec: s.startSec,
        endSec: s.endSec,
        voiceId,
        accent,
        rate: rateOverride ?? speechRate,
        upcomingTexts: buildUpcomingOrder(
          sentences.map((item) => item.en),
          targetIdx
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
            setPhase('playing');
          }
        },
        onEnd: () => {
          if (!isMountedRef.current) return;
          setPhase('idle');
          // 盲听播完后，自动进入跟读录音打分阶段
          if (autoFollowRef.current) {
            void startRecording();
          }
        },
      });
    },
    [sentences, voiceId, accent, speechRate, onAudioCached, stopRecordingAndScore, startRecording]
  );

  const handleStopAll = useCallback(() => {
    stopAudio();
    setIsSynthesizing(false);
    void stopRecordingAndScore(false);
  }, [stopRecordingAndScore]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopAudio();
      recognizerRef.current?.stop();
      void recorderRef.current?.stop();
    };
  }, []);

  // 按住 Space 临时偷看 1 秒原句，松手立刻恢复纯词块盲听
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        setPeeking(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        setPeeking(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  if (!current) return null;

  return (
    <div className="space-y-6">
      {/* 顶部控制条：盲听跟读开关 + 倍速 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setAutoFollowRecord((v) => !v)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition ${
              autoFollowRecord
                ? 'text-emerald-400 border-emerald-500/40 bg-emerald-500/10'
                : ''
            }`}
            style={
              !autoFollowRecord
                ? { borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }
                : undefined
            }
          >
            <Mic className="w-3.5 h-3.5" />
            <span>{autoFollowRecord ? '播完自动跟读打分' : '手动点击跟读'}</span>
          </button>

          <span className="text-xs font-mono-code" style={{ color: 'var(--text-muted)' }}>
            第 {index + 1} / {sentences.length} 句
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {[0.65, 0.75, 1.0, 1.2].map((r) => (
            <button
              key={r}
              onClick={() => onChangeRate(r)}
              className={`px-2.5 py-1 rounded-lg text-xs font-mono-code border cursor-pointer ${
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

      {/* 居中盲听跟读主舞台：不显示中英文，仅展示词块与词块对错遗漏 */}
      <div
        className="rounded-3xl border p-7 sm:p-10 flex flex-col items-center justify-center text-center space-y-6 min-h-80"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-secondary) 75%, transparent)',
          borderColor:
            phase === 'recording' ? 'rgba(16,185,129,0.5)' : 'var(--border-color)',
        }}
      >
        {/* 当前状态与本句盲听跟读得分徽章 */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          {phase === 'playing' && (
            <span className="px-3 py-1 rounded-full text-xs font-semibold bg-sky-500/15 text-sky-400">
              🔊 正在播放原音，请专注盲听...
            </span>
          )}
          {phase === 'recording' && (
            <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-400 flex items-center gap-1.5 animate-pulse">
              <Mic className="w-3.5 h-3.5" />
              请凭记忆直接跟读！读完点下方「完成打分」
            </span>
          )}
          {phase === 'idle' && currentReport && currentReport.mode === 'scored' && (
            <span
              className={`px-3.5 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 animate-pop-in ${
                currentReport.overall >= 85
                  ? 'bg-emerald-500/20 text-emerald-400'
                  : currentReport.overall >= 65
                  ? 'bg-sky-500/20 text-sky-400'
                  : 'bg-amber-500/20 text-amber-400'
              }`}
            >
              <Award className="w-3.5 h-3.5" />
              <span>
                盲听跟读得分 {currentReport.overall} 分 · RANK {currentReport.grade}
              </span>
            </span>
          )}
          {phase === 'idle' && !currentReport && (
            <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
              盲听不显示文字 · 仅以词块展示单词数量与跟读对错遗漏
            </span>
          )}
        </div>

        {/* 实时声波可视化 */}
        <div className="flex items-center justify-center gap-1.5 h-12">
          {spectrum.map((amp, i) => (
            <span
              key={i}
              className={`w-1.5 rounded-full transition-all duration-75 ${
                phase === 'playing' ? 'animate-wave-bar bg-sky-400' : ''
              }`}
              style={{
                height:
                  phase === 'recording'
                    ? `${Math.round(10 + amp * 38)}px`
                    : `${16 + ((i * 15) % 24)}px`,
                backgroundColor:
                  phase === 'recording'
                    ? '#10b981'
                    : phase === 'playing'
                    ? undefined
                    : 'rgba(148,163,184,0.3)',
                animationDelay: `${i * 0.07}s`,
              }}
            />
          ))}
        </div>

        {/* 核心视觉区：纯词块阵列（绝不显示英文和中文，按对/偏/漏着色），按住Space可临时偷看 */}
        <div className="w-full max-w-2xl min-h-20 flex flex-col items-center justify-center gap-3">
          {peeking ? (
            <div className="space-y-1.5 animate-pop-in">
              <div className="text-lg sm:text-xl font-bold">{current.en}</div>
              <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                {current.zh}
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap justify-center gap-2.5">
                {expectedWords.map((word, wIdx) => {
                  const wordScore =
                    currentReport?.mode === 'scored' ? currentReport.words[wIdx] : undefined;
                  const status = wordScore?.status;

                  const blockStyle: React.CSSProperties = {
                    width: `${Math.max(38, word.length * 10 + 14)}px`,
                    backgroundColor:
                      status === 'exact'
                        ? 'rgba(16, 185, 129, 0.22)'
                        : status === 'close'
                        ? 'rgba(245, 158, 11, 0.22)'
                        : status === 'missed'
                        ? 'rgba(244, 63, 94, 0.14)'
                        : 'rgba(148, 163, 184, 0.12)',
                    borderColor:
                      status === 'exact'
                        ? 'rgba(16, 185, 129, 0.65)'
                        : status === 'close'
                        ? 'rgba(245, 158, 11, 0.65)'
                        : status === 'missed'
                        ? 'rgba(244, 63, 94, 0.6)'
                        : 'var(--border-strong)',
                  };

                  return (
                    <div
                      key={wIdx}
                      style={blockStyle}
                      title={
                        status === 'exact'
                          ? '该词跟读准确'
                          : status === 'close'
                          ? '该词发音略有偏差'
                          : status === 'missed'
                          ? '该词遗漏或未读出'
                          : `第 ${wIdx + 1} 个词（约 ${word.length} 字母）`
                      }
                      className={`h-9 rounded-xl border flex items-center justify-center transition-all ${
                        status === 'missed' ? 'border-dashed' : ''
                      } ${status ? 'animate-pop-in' : ''}`}
                    >
                      {status === 'exact' && <Check className="w-4 h-4 text-emerald-400" />}
                      {status === 'close' && (
                        <span className="text-xs font-extrabold text-amber-400">~</span>
                      )}
                      {status === 'missed' && <X className="w-4 h-4 text-rose-400" />}
                    </div>
                  );
                })}
              </div>

              {/* 词块状态图例 */}
              <div className="flex flex-wrap items-center justify-center gap-4 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500/50 border border-emerald-400 inline-block" />
                  准确
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-amber-500/50 border border-amber-400 inline-block" />
                  偏差
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-rose-500/30 border border-dashed border-rose-400 inline-block" />
                  遗漏/错读
                </span>
              </div>
            </>
          )}
        </div>

        {/* 主控制按钮区 */}
        <div className="flex items-center justify-center gap-4 pt-1">
          <button
            onClick={() => playAt(Math.max(0, index - 1))}
            disabled={index === 0}
            className="p-3 rounded-full border cursor-pointer disabled:opacity-35 hover:opacity-85"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
            title="上一句"
          >
            <SkipBack className="w-5 h-5" />
          </button>

          {phase === 'recording' ? (
            <button
              onClick={() => void stopRecordingAndScore(true)}
              className="px-6 h-16 rounded-full bg-emerald-500 hover:bg-emerald-600 text-white font-bold text-sm flex items-center gap-2 cursor-pointer shadow-xl animate-breathing"
            >
              <FastForward className="w-5 h-5" />
              <span>读完了 · 立即打分</span>
            </button>
          ) : (
            <>
              <button
                onClick={() => (phase === 'playing' || isSynthesizing ? handleStopAll() : playAt(index))}
                className={`w-16 h-16 rounded-full flex items-center justify-center text-white cursor-pointer transition hover:scale-105 ${
                  phase === 'playing' ? 'animate-breathing' : ''
                }`}
                style={{
                  background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)',
                }}
                title={phase === 'playing' ? '停止' : '听原音并跟读'}
              >
                {isSynthesizing ? (
                  <Loader2 className="w-7 h-7 animate-spin" />
                ) : phase === 'playing' ? (
                  <Square className="w-6 h-6 fill-white" />
                ) : (
                  <Play className="w-7 h-7 fill-white ml-0.5" />
                )}
              </button>

              <button
                onClick={() => void startRecording()}
                className="p-3.5 rounded-full border text-emerald-400 cursor-pointer hover:bg-emerald-500/15 transition"
                style={{ borderColor: 'rgba(16,185,129,0.45)' }}
                title="直接开始跟读打分"
              >
                <Mic className="w-5 h-5" />
              </button>
            </>
          )}

          <button
            onClick={() => playAt(Math.min(sentences.length - 1, index + 1))}
            disabled={index >= sentences.length - 1}
            className="p-3 rounded-full border cursor-pointer disabled:opacity-35 hover:opacity-85"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
            title="下一句"
          >
            <SkipForward className="w-5 h-5" />
          </button>
        </div>

        {/* 底部救急辅助栏 */}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            onMouseDown={() => setPeeking(true)}
            onMouseUp={() => setPeeking(false)}
            onMouseLeave={() => setPeeking(false)}
            onTouchStart={() => setPeeking(true)}
            onTouchEnd={() => setPeeking(false)}
            className="px-3.5 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1.5 cursor-pointer select-none"
            style={{
              borderColor: peeking ? 'var(--accent)' : 'var(--border-color)',
              color: peeking ? 'var(--accent)' : 'var(--text-secondary)',
            }}
          >
            {peeking ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>按住偷看字幕 (Space)</span>
          </button>

          <button
            onClick={() => playAt(index, 0.72)}
            className="px-3.5 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1.5 cursor-pointer"
            style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
          >
            <Gauge className="w-3.5 h-3.5 text-amber-400" />
            <span>0.72x 慢速重听</span>
          </button>
        </div>
      </div>

      {/* 底部句号进度点阵（已打分的句显示颜色状态） */}
      <div className="flex flex-wrap gap-1.5 justify-center">
        {sentences.map((s, idx) => {
          const r = reportsByIdx[idx];
          const scored = r && r.mode === 'scored';
          return (
            <button
              key={s.id}
              onClick={() => playAt(idx)}
              className={`w-9 h-8 rounded-xl text-xs font-mono-code font-semibold border cursor-pointer transition ${
                idx === index ? 'text-white scale-105' : 'hover:border-sky-400/60'
              }`}
              style={
                idx === index
                  ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)' }
                  : scored
                  ? {
                      backgroundColor:
                        r.overall >= 80 ? 'rgba(16,185,129,0.18)' : 'rgba(245,158,11,0.18)',
                      borderColor:
                        r.overall >= 80 ? 'rgba(16,185,129,0.5)' : 'rgba(245,158,11,0.5)',
                      color: r.overall >= 80 ? '#34d399' : '#fbbf24',
                    }
                  : {
                      backgroundColor: 'var(--bg-secondary)',
                      borderColor: 'var(--border-color)',
                      color: 'var(--text-muted)',
                    }
              }
              title={scored ? `第 ${idx + 1} 句：${r.overall} 分` : `第 ${idx + 1} 句`}
            >
              {idx + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
};
