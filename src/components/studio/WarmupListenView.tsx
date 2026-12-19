import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  Repeat,
  Loader2,
  Zap,
  ArrowRight,
  Headphones,
  CheckCircle2,
} from 'lucide-react';
import type { AccentType, KokoroVoiceId, SentenceItem } from '../../types/lesson';
import { prefetchSentences, stopAudio } from '../../utils/audioEngine';
import { getCachedAudioBlob, getRealAudioBlob } from '../../utils/audioCache';
import { mergeAudioBlobsToWav } from '../../utils/audioMerger';
import { playSuccessChord } from '../../utils/soundFx';

interface WarmupListenViewProps {
  sentences: SentenceItem[];
  voiceId: KokoroVoiceId;
  accent: AccentType;
  speechRate: number;
  onChangeRate: (rate: number) => void;
  onNextStep: () => void;
  onCompleted?: () => void;
}

function formatSec(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

export const WarmupListenView: React.FC<WarmupListenViewProps> = ({
  sentences,
  voiceId,
  speechRate,
  onChangeRate,
  onNextStep,
  onCompleted,
}) => {
  const [cachedFlags, setCachedFlags] = useState<boolean[]>(() => sentences.map(() => false));
  const [mergedStream, setMergedStream] = useState<{
    url: string;
    durationSec: number;
    startTimes: number[];
  } | null>(null);
  const [isBuildingStream, setIsBuildingStream] = useState(false);

  // 连贯单音频播放态
  const [isPlaying, setIsPlaying] = useState(false);
  const [pendingAutoPlay, setPendingAutoPlay] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [loopArticle, setLoopArticle] = useState(false);
  const [sentenceGapSec, setSentenceGapSec] = useState<number>(0.75);
  const [completedOnce, setCompletedOnce] = useState(false);

  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const isMountedRef = useRef(true);
  const pendingAutoPlayRef = useRef(false);
  pendingAutoPlayRef.current = pendingAutoPlay;
  const loopRef = useRef(loopArticle);
  loopRef.current = loopArticle;

  // 核心：按句缓存整篇文章到 IndexedDB（供后续全模式复用），完成后无缝裁剪静音并拼接为一条连贯整篇音频
  useEffect(() => {
    isMountedRef.current = true;
    stopAudio();
    setIsPlaying(false);
    setCurrentTime(0);
    setCurrentIdx(0);
    setCompletedOnce(false);

    let cancelled = false;

    const getSentenceBlob = async (s: { en: string; audioUrl?: string }): Promise<Blob | null> => {
      if (s.audioUrl) {
        const cloudBlob = await getRealAudioBlob(s.en, s.audioUrl);
        if (cloudBlob) return cloudBlob;
      }
      return (await getRealAudioBlob(s.en)) ?? (await getCachedAudioBlob(voiceId, s.en));
    };

    const prepareSeamlessArticle = async () => {
      if (sentences.length === 0) return;

      // 1. 先检查已有缓存（优先命中云端音频缓存与本地导入真人语音）
      const initialBlobs = await Promise.all(sentences.map(getSentenceBlob));
      if (cancelled || !isMountedRef.current) return;
      setCachedFlags(initialBlobs.map(Boolean));

      // 2. 若有未缓存句子，按句拉取云端音频（或已缓存的本地引擎）并落盘（供盲听/盲写/复读复用）
      const missingItems = sentences.filter((_, idx) => !initialBlobs[idx]);
      if (missingItems.length > 0) {
        await prefetchSentences(
          sentences.map((s) => ({ text: s.en, audioUrl: s.audioUrl })),
          voiceId,
          async () => {
            if (cancelled || !isMountedRef.current) return;
            const flags = await Promise.all(
              sentences.map(async (s) => Boolean(await getSentenceBlob(s)))
            );
            if (!cancelled && isMountedRef.current) {
              setCachedFlags(flags);
            }
          }
        );
      }

      if (cancelled || !isMountedRef.current) return;

      // 3. 若整课共享同一个原版完整 MP3（含 startSec/endSec），直接使用原版 MP3 零重编码直连播放！
      const uniqueCloudUrls = Array.from(
        new Set(sentences.map((s) => s.audioUrl).filter((u): u is string => Boolean(u)))
      );
      const isSingleOriginalMp3 =
        uniqueCloudUrls.length === 1 &&
        sentences.every(
          (s) =>
            s.audioUrl === uniqueCloudUrls[0] &&
            typeof s.startSec === 'number' &&
            typeof s.endSec === 'number'
        );

      if (isSingleOriginalMp3) {
        const masterBlob = await getSentenceBlob(sentences[0]);
        if (cancelled || !isMountedRef.current || !masterBlob) return;
        const objectUrl = URL.createObjectURL(masterBlob);
        const startTimes = sentences.map((s) => s.startSec ?? 0);
        const lastEnd = Math.max(...sentences.map((s) => s.endSec ?? 0), 1);
        setCachedFlags(sentences.map(() => true));
        setMergedStream((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return {
            url: objectUrl,
            durationSec: lastEnd,
            startTimes,
          };
        });
        return;
      }

      // 旧切片兼容：取出全篇单句 Blob，裁剪首尾冗余静音并拼合
      const allBlobs = await Promise.all(sentences.map(getSentenceBlob));
      const validBlobs = allBlobs.filter((b): b is Blob => Boolean(b));
      if (cancelled || !isMountedRef.current || validBlobs.length === 0) return;

      setCachedFlags(allBlobs.map(Boolean));
      setIsBuildingStream(true);
      try {
        const merged = await mergeAudioBlobsToWav(validBlobs, sentenceGapSec, true);
        if (cancelled || !isMountedRef.current) {
          URL.revokeObjectURL(merged.url);
          return;
        }
        setMergedStream((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return {
            url: merged.url,
            durationSec: merged.durationSec,
            startTimes: merged.startTimes,
          };
        });
      } finally {
        if (!cancelled && isMountedRef.current) {
          setIsBuildingStream(false);
        }
      }
    };

    void prepareSeamlessArticle();

    return () => {
      cancelled = true;
      isMountedRef.current = false;
      if (audioElRef.current) {
        audioElRef.current.pause();
      }
    };
  }, [sentences, voiceId, sentenceGapSec]);

  // 清理 ObjectURL
  useEffect(() => {
    return () => {
      if (mergedStream?.url) {
        URL.revokeObjectURL(mergedStream.url);
      }
    };
  }, [mergedStream]);

  // 同步播放倍速
  useEffect(() => {
    if (audioElRef.current) {
      audioElRef.current.playbackRate = speechRate;
    }
  }, [speechRate]);

  // 当整篇无缝音频刚准备好且用户之前已经点了播放，自动立刻开播
  useEffect(() => {
    if (mergedStream && pendingAutoPlayRef.current && audioElRef.current) {
      audioElRef.current.playbackRate = speechRate;
      void audioElRef.current.play().catch(() => {});
      setPendingAutoPlay(false);
    }
  }, [mergedStream, speechRate]);

  const handleTogglePlay = useCallback(() => {
    if (!mergedStream) {
      setPendingAutoPlay((v) => !v);
      return;
    }
    const el = audioElRef.current;
    if (!el) return;
    if (isPlaying) {
      el.pause();
    } else {
      el.playbackRate = speechRate;
      void el.play().catch(() => {});
    }
  }, [mergedStream, isPlaying, speechRate]);

  const handleSeekSentence = (idx: number) => {
    if (!mergedStream || !audioElRef.current) return;
    const t = mergedStream.startTimes[idx] ?? 0;
    audioElRef.current.currentTime = t;
    audioElRef.current.playbackRate = speechRate;
    setCurrentIdx(idx);
    void audioElRef.current.play().catch(() => {});
  };

  const handleTimeUpdate = () => {
    const el = audioElRef.current;
    if (!el || !mergedStream) return;
    const t = el.currentTime;
    setCurrentTime(t);

    // 根据时间轴定位当前正在读第几句
    let active = 0;
    for (let i = 0; i < mergedStream.startTimes.length; i++) {
      if (t >= mergedStream.startTimes[i] - 0.05) {
        active = i;
      } else {
        break;
      }
    }
    setCurrentIdx(active);
  };

  const cachedCount = cachedFlags.filter(Boolean).length;
  const isReady = Boolean(mergedStream);
  const progressPct =
    mergedStream && mergedStream.durationSec > 0
      ? Math.min(100, (currentTime / mergedStream.durationSec) * 100)
      : 0;

  return (
    <div className="space-y-6">
      {/* 隐藏的原生单音频播放器，保证 0 间隙连贯播音 */}
      {mergedStream && (
        <audio
          ref={audioElRef}
          src={mergedStream.url}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onTimeUpdate={handleTimeUpdate}
          onEnded={() => {
            setIsPlaying(false);
            setCompletedOnce(true);
            playSuccessChord();
            onCompleted?.();
            if (loopRef.current && audioElRef.current) {
              audioElRef.current.currentTime = 0;
              void audioElRef.current.play().catch(() => {});
            }
          }}
        />
      )}

      {/* 顶部控制条 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full font-semibold bg-sky-500/15 text-sky-400">
            <Headphones className="w-3.5 h-3.5" />
            <span>无缝连贯盲听预热</span>
          </span>
          <span className="inline-flex items-center gap-1 text-emerald-400 font-mono-code">
            <Zap className="w-3.5 h-3.5" />
            {isReady
              ? `全篇连贯流已就绪 (${mergedStream?.durationSec}s)`
              : isBuildingStream
              ? '正在无缝拼接连贯音频...'
              : `按句缓存中 ${cachedCount}/${sentences.length}`}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setLoopArticle((v) => !v)}
            className={`px-2.5 py-1 rounded-lg border text-xs font-medium flex items-center gap-1 cursor-pointer ${
              loopArticle ? 'text-emerald-400 border-emerald-500/40 bg-emerald-500/10' : ''
            }`}
            style={
              !loopArticle
                ? { borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }
                : undefined
            }
          >
            <Repeat className="w-3.5 h-3.5" />
            <span>{loopArticle ? '整篇循环' : '播完一遍'}</span>
          </button>

          <label
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs"
            style={{
              backgroundColor: 'var(--bg-secondary)',
              borderColor: 'var(--border-color)',
              color: 'var(--text-secondary)',
            }}
            title="调整相邻两句之间的停顿间隔"
          >
            <span>句间</span>
            <select
              value={sentenceGapSec}
              onChange={(e) => setSentenceGapSec(Number(e.target.value))}
              className="bg-transparent font-mono-code outline-none cursor-pointer"
              style={{ color: 'var(--text-primary)' }}
            >
              <option value={0.5}>0.5s</option>
              <option value={0.75}>0.75s</option>
              <option value={1.0}>1.0s</option>
              <option value={1.5}>1.5s</option>
            </select>
          </label>

          {[0.75, 1.0, 1.2].map((r) => (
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

      {/* 居中播客级连贯盲听舞台 */}
      <div
        className="rounded-3xl border p-8 sm:p-11 flex flex-col items-center justify-center text-center space-y-6 min-h-80"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-secondary) 75%, transparent)',
          borderColor: 'var(--border-color)',
        }}
      >
        <div className="space-y-1.5">
          <div className="text-xs font-mono-code text-sky-400">
            {!isReady
              ? `正在按句缓存并合成无缝整篇音频 (${cachedCount}/${sentences.length})...`
              : isPlaying
              ? `正在连贯朗读 · 当前第 ${currentIdx + 1} / ${sentences.length} 句`
              : completedOnce
              ? '整篇连贯预热已完成！'
              : `全篇 ${sentences.length} 句已无缝拼合 · 点击一键畅听`}
          </div>
          <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--text-muted)' }}>
            已自动裁剪句末冗余静音并拼合为一条自然连贯的整篇播客流；同时每句独立缓存在本地，后续盲听、盲写、复读直接秒播。
          </p>
        </div>

        {/* 呼吸声波 */}
        <div className="flex items-center justify-center gap-1.5 h-14">
          {Array.from({ length: 19 }).map((_, i) => (
            <span
              key={i}
              className={`w-1.5 rounded-full transition-all ${
                isPlaying ? 'animate-wave-bar bg-sky-400' : 'bg-slate-600/40'
              }`}
              style={{
                height: `${16 + ((i * 19) % 34)}px`,
                animationDelay: `${i * 0.06}s`,
              }}
            />
          ))}
        </div>

        {/* 超大主播放/暂停按钮 */}
        <button
          onClick={handleTogglePlay}
          className={`w-20 h-20 rounded-full flex items-center justify-center text-white cursor-pointer transition hover:scale-105 shadow-xl ${
            isPlaying ? 'animate-breathing' : ''
          }`}
          style={{
            background: 'linear-gradient(135deg, #0ea5e9 0%, #10b981 100%)',
            boxShadow: '0 14px 34px -8px rgba(14, 165, 233, 0.5)',
          }}
          title={!isReady ? '整篇缓冲就绪后将自动连贯播放' : isPlaying ? '暂停' : '连贯播放整篇'}
        >
          {!isReady && (pendingAutoPlay || isBuildingStream) ? (
            <Loader2 className="w-8 h-8 animate-spin" />
          ) : isPlaying ? (
            <Pause className="w-8 h-8 fill-white" />
          ) : (
            <Play className="w-8 h-8 fill-white ml-1" />
          )}
        </button>

        {/* 可拖拽整篇播客进度条 */}
        {isReady && mergedStream ? (
          <div className="w-full max-w-lg space-y-1.5">
            <input
              type="range"
              min={0}
              max={mergedStream.durationSec || 1}
              step={0.1}
              value={currentTime}
              onChange={(e) => {
                const nextT = Number(e.target.value);
                setCurrentTime(nextT);
                if (audioElRef.current) audioElRef.current.currentTime = nextT;
              }}
              className="w-full accent-sky-400 cursor-pointer"
            />
            <div className="flex justify-between text-[11px] font-mono-code" style={{ color: 'var(--text-muted)' }}>
              <span>{formatSec(currentTime)}</span>
              <span>{Math.round(progressPct)}%</span>
              <span>{formatSec(mergedStream.durationSec)}</span>
            </div>
          </div>
        ) : (
          <div className="w-full max-w-md space-y-1.5">
            <div className="h-1.5 rounded-full bg-slate-700/60 overflow-hidden">
              <div
                className="h-full bg-sky-400 transition-all duration-300"
                style={{
                  width: `${Math.round((cachedCount / Math.max(1, sentences.length)) * 100)}%`,
                }}
              />
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {pendingAutoPlay
                ? '已预约自动播放：缓冲完毕瞬间立即开播...'
                : '点一下播放按钮可预约就绪后自动开播'}
            </div>
          </div>
        )}

        {/* 下一步入口 */}
        <button
          onClick={() => {
            audioElRef.current?.pause();
            onNextStep();
          }}
          className={`px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold flex items-center gap-2 cursor-pointer transition ${
            completedOnce
              ? 'text-white shadow-lg'
              : 'border hover:border-sky-400 hover:text-sky-400'
          }`}
          style={
            completedOnce
              ? { backgroundColor: 'var(--success)' }
              : { borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }
          }
        >
          {completedOnce && <CheckCircle2 className="w-4 h-4" />}
          <span>{completedOnce ? '预热完成 · 进入下一步：盲听跟读' : '跳过预热 · 直接进入盲听'}</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>

      {/* 按句时间轴跳转点阵 + 缓存状态 */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
          <span>点击任意句号可无缝跳转到该句继续连贯收听</span>
          <span>翠绿点 = 单句已缓存（全模式复用）</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {sentences.map((s, idx) => {
            const isCurr = idx === currentIdx && isPlaying;
            const isCached = cachedFlags[idx];
            return (
              <button
                key={s.id}
                disabled={!isReady}
                onClick={() => handleSeekSentence(idx)}
                className={`px-2.5 h-8 rounded-xl border text-xs font-mono-code font-semibold flex items-center gap-1.5 cursor-pointer disabled:cursor-default transition ${
                  isCurr ? 'text-white scale-105' : 'hover:border-sky-400/60'
                }`}
                style={
                  isCurr
                    ? { backgroundColor: 'var(--accent)', borderColor: 'var(--accent)' }
                    : {
                        backgroundColor: 'var(--bg-secondary)',
                        borderColor: isCached ? 'rgba(16,185,129,0.4)' : 'var(--border-color)',
                        color: isCached ? '#34d399' : 'var(--text-muted)',
                      }
                }
              >
                <span>{idx + 1}</span>
                {isCached && (
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      isCurr ? 'bg-white' : 'bg-emerald-400'
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
