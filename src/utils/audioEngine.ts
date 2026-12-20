import type { AccentType, KokoroVoiceId } from '../types/lesson';
import {
  getCachedAudioUrl,
  getRealAudioBlob,
  getRealAudioUrl,
  setRealAudioBlob,
} from './audioCache';

export type ModelStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface KokoroModelState {
  status: ModelStatus;
  progress: number;
  detail: string;
  isOfflineCached: boolean;
}

type ModelListener = (state: KokoroModelState) => void;

const modelState: KokoroModelState = {
  status: 'ready',
  progress: 100,
  detail: '云端原声 MP3 播放模式 · 本地自动缓存',
  isOfflineCached: false,
};

export function getModelState(): KokoroModelState {
  return modelState;
}

export function subscribeModelState(listener: ModelListener): () => void {
  listener(modelState);
  return () => {};
}

/** 保留兼容空实现：项目已全面使用原版 MP3，不再下载或初始化本地 TTS 模型 */
export function initKokoroModel(): Promise<void> {
  return Promise.resolve();
}

const inFlightCloudFetches = new Map<string, Promise<string>>();

async function fetchAndCacheCloudAudio(text: string, audioUrl: string): Promise<string> {
  const existingUrl = await getRealAudioUrl(text, audioUrl);
  if (existingUrl) return existingUrl;

  const inflight = inFlightCloudFetches.get(audioUrl);
  if (inflight) return inflight;

  const task = (async () => {
    const res = await fetch(audioUrl);
    if (!res.ok) {
      throw new Error(`Cloud audio fetch failed: ${res.status}`);
    }
    const blob = await res.blob();
    return await setRealAudioBlob(text, blob, audioUrl);
  })();

  inFlightCloudFetches.set(audioUrl, task);
  try {
    return await task;
  } finally {
    inFlightCloudFetches.delete(audioUrl);
  }
}

let activePrefetchRunId = 0;

export interface PrefetchProgress {
  done: number;
  total: number;
}

const prefetchListeners = new Set<(info: PrefetchProgress | null) => void>();

export function subscribePrefetchProgress(
  listener: (info: PrefetchProgress | null) => void
): () => void {
  prefetchListeners.add(listener);
  return () => {
    prefetchListeners.delete(listener);
  };
}

function notifyPrefetchProgress(info: PrefetchProgress | null): void {
  prefetchListeners.forEach((fn) => fn(info));
}

/** 取消尚未开始的后台预缓存任务 */
export function cancelPrefetch(): void {
  activePrefetchRunId += 1;
}

/**
 * 后台流水线静默预缓存云端音频到 IndexedDB
 */
export type PrefetchTarget = string | { text: string; audioUrl?: string };

export async function prefetchSentences(
  targets: PrefetchTarget[],
  _voiceId: KokoroVoiceId,
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  const runId = ++activePrefetchRunId;
  const normalized = targets
    .map((item) =>
      typeof item === 'string' ? { text: item.trim(), audioUrl: undefined } : { text: item.text.trim(), audioUrl: item.audioUrl }
    )
    .filter((item) => item.text.length > 0 && Boolean(item.audioUrl));

  const uniqueMap = new Map<string, { text: string; audioUrl?: string }>();
  normalized.forEach((item) => {
    const key = `url::${item.audioUrl}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, item);
    }
  });
  const queue = Array.from(uniqueMap.values());
  const total = queue.length;
  if (total === 0) return;

  let done = 0;
  for (const item of queue) {
    if (runId !== activePrefetchRunId) return;

    try {
      if (item.audioUrl) {
        const existingBlob = await getRealAudioBlob(item.text, item.audioUrl);
        if (!existingBlob) {
          await fetchAndCacheCloudAudio(item.text, item.audioUrl);
        }
      }
    } catch {
      // 单句预缓存失败不影响后续句子
    }

    if (runId !== activePrefetchRunId) return;
    done += 1;
    onProgress?.(done, total);
    notifyPrefetchProgress({ done, total });
  }
}

/**
 * 生成以当前句的“下一句”为最优先级的预缓存序列：[i+1, i+2, ..., end, 0...i]
 */
export function buildUpcomingOrder(allTexts: string[], currentIndex: number): string[] {
  if (allTexts.length <= 1) return allTexts;
  const safeIdx = Math.max(0, Math.min(allTexts.length - 1, currentIndex));
  return [...allTexts.slice(safeIdx + 1), ...allTexts.slice(0, safeIdx + 1)];
}

let currentAudio: HTMLAudioElement | null = null;
let playbackToken = 0;
let clipRafId = 0;

export function stopAudio(): void {
  playbackToken += 1;
  if (clipRafId) {
    window.cancelAnimationFrame(clipRafId);
    clipRafId = 0;
  }
  if (currentAudio) {
    currentAudio.onplay = null;
    currentAudio.onended = null;
    currentAudio.onerror = null;
    currentAudio.ontimeupdate = null;
    currentAudio.onloadedmetadata = null;
    currentAudio.pause();
    currentAudio.currentTime = 0;
    currentAudio = null;
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

export interface PlayOptions {
  text: string;
  audioUrl?: string;
  /** 若 audioUrl 为整篇原版 MP3，按 [startSec, endSec] 区间无损播放 */
  startSec?: number;
  endSec?: number;
  voiceId?: KokoroVoiceId;
  accent?: AccentType;
  rate?: number;
  /** 播放当前句的同时，优先在后台依次预缓存的后续句子列表 */
  upcomingTexts?: string[];
  onStart?: () => void;
  onEnd?: () => void;
  onError?: () => void;
  onCacheHit?: (hit: boolean) => void;
  onSynthesizing?: (synthesizing: boolean) => void;
}

function playAudioUrl(
  url: string,
  rate: number,
  token: number,
  onStart?: () => void,
  onEnd?: () => void,
  onFallback?: () => void,
  clipStartSec?: number,
  clipEndSec?: number
): void {
  if (token !== playbackToken) return;
  const audio = new Audio(url);
  audio.playbackRate = rate;
  currentAudio = audio;

  const hasRange =
    typeof clipStartSec === 'number' &&
    typeof clipEndSec === 'number' &&
    clipEndSec > clipStartSec;

  let finished = false;
  const finishOnce = () => {
    if (finished || token !== playbackToken) return;
    finished = true;
    if (clipRafId) {
      window.cancelAnimationFrame(clipRafId);
      clipRafId = 0;
    }
    audio.pause();
    onEnd?.();
  };

  const watchClipEnd = () => {
    if (!hasRange || finished || token !== playbackToken) return;
    if (audio.currentTime >= clipEndSec! - 0.015) {
      finishOnce();
      return;
    }
    clipRafId = window.requestAnimationFrame(watchClipEnd);
  };

  audio.onplay = () => {
    if (token !== playbackToken) return;
    onStart?.();
    if (hasRange) {
      clipRafId = window.requestAnimationFrame(watchClipEnd);
    }
  };
  audio.ontimeupdate = () => {
    if (hasRange && audio.currentTime >= clipEndSec! - 0.015) {
      finishOnce();
    }
  };
  audio.onended = () => {
    finishOnce();
  };
  audio.onerror = () => {
    if (token !== playbackToken) return;
    onFallback?.();
  };

  const startPlayback = () => {
    if (token !== playbackToken) return;
    if (hasRange && clipStartSec! > 0) {
      try {
        audio.currentTime = clipStartSec!;
      } catch {
        // 忽略尚未就绪的 seek 异常
      }
    }
    audio.play().catch(() => {
      if (token !== playbackToken) return;
      onFallback?.();
    });
  };

  if (hasRange && audio.readyState < 1) {
    audio.onloadedmetadata = () => {
      audio.onloadedmetadata = null;
      startPlayback();
    };
    audio.load();
  } else {
    startPlayback();
  }
}

/**
 * 语音播放引擎：
 * 1. 优先播放预设真实音频 URL
 * 2. 查询本地两级缓存（内存 + IndexedDB），命中则毫秒级直接播放
 * 3. 在 Web Worker 中异步调用 Kokoro-82M 推理并写入缓存（主线程 0 卡顿）
 * 4. 若模型异常则降级为浏览器 Web Speech API
 */
export function playSentence(options: PlayOptions): void {
  const {
    text,
    audioUrl,
    startSec,
    endSec,
    voiceId = 'bf_emma',
    accent = 'en-GB',
    rate = 1.0,
    upcomingTexts,
    onStart,
    onEnd,
    onError,
    onCacheHit,
    onSynthesizing,
  } = options;

  stopAudio();
  const token = playbackToken;

  if (audioUrl) {
    void playCloudAudioWithCache(
      text,
      audioUrl,
      voiceId,
      accent,
      rate,
      token,
      upcomingTexts,
      onStart,
      onEnd,
      onError,
      onCacheHit,
      onSynthesizing,
      startSec,
      endSec
    );
    return;
  }

  void playWithKokoroOrFallback(
    text,
    voiceId,
    accent,
    rate,
    token,
    upcomingTexts,
    onStart,
    onEnd,
    onError,
    onCacheHit,
    onSynthesizing
  );
}

async function playCloudAudioWithCache(
  text: string,
  audioUrl: string,
  voiceId: KokoroVoiceId,
  accent: AccentType,
  rate: number,
  token: number,
  upcomingTexts?: string[],
  onStart?: () => void,
  onEnd?: () => void,
  onError?: () => void,
  onCacheHit?: (hit: boolean) => void,
  onSynthesizing?: (synthesizing: boolean) => void,
  startSec?: number,
  endSec?: number
): Promise<void> {
  const triggerUpcoming = () => {
    if (upcomingTexts && upcomingTexts.length > 0) {
      void prefetchSentences(upcomingTexts, voiceId);
    }
  };

  const fallback = () => {
    void playWithKokoroOrFallback(
      text,
      voiceId,
      accent,
      rate,
      token,
      upcomingTexts,
      onStart,
      onEnd,
      onError,
      onCacheHit,
      onSynthesizing
    );
  };

  try {
    const cachedUrl = await getRealAudioUrl(text, audioUrl);
    if (token !== playbackToken) return;

    if (cachedUrl) {
      onCacheHit?.(true);
      onSynthesizing?.(false);
      triggerUpcoming();
      playAudioUrl(cachedUrl, rate, token, onStart, onEnd, fallback, startSec, endSec);
      return;
    }

    onCacheHit?.(false);
    const localUrl = await fetchAndCacheCloudAudio(text, audioUrl);
    if (token !== playbackToken) return;

    triggerUpcoming();
    playAudioUrl(localUrl, rate, token, onStart, onEnd, fallback, startSec, endSec);
  } catch {
    if (token !== playbackToken) return;
    fallback();
  }
}

async function playWithKokoroOrFallback(
  text: string,
  voiceId: KokoroVoiceId,
  accent: AccentType,
  rate: number,
  token: number,
  upcomingTexts?: string[],
  onStart?: () => void,
  onEnd?: () => void,
  onError?: () => void,
  onCacheHit?: (hit: boolean) => void,
  onSynthesizing?: (synthesizing: boolean) => void
): Promise<void> {
  const triggerUpcoming = () => {
    if (upcomingTexts && upcomingTexts.length > 0) {
      void prefetchSentences(upcomingTexts, voiceId);
    }
  };

  try {
    // 1. 最高优先级：用户导入裁剪的真人单句录音
    const realUrl = await getRealAudioUrl(text);
    if (token !== playbackToken) return;
    if (realUrl) {
      onCacheHit?.(true);
      onSynthesizing?.(false);
      triggerUpcoming();
      playAudioUrl(realUrl, rate, token, onStart, onEnd, () => {
        speakWithBrowserTTS(text, accent, rate, token, onStart, onEnd, onError);
      });
      return;
    }

    // 2. 次优先级：当前 AI 音色的本地缓存
    const cachedUrl = await getCachedAudioUrl(voiceId, text);
    if (token !== playbackToken) return;

    if (cachedUrl) {
      onCacheHit?.(true);
      onSynthesizing?.(false);
      triggerUpcoming();
      playAudioUrl(cachedUrl, rate, token, onStart, onEnd, () => {
        speakWithBrowserTTS(text, accent, rate, token, onStart, onEnd, onError);
      });
      return;
    }

    // 3. 无原声与本地缓存时，直接走浏览器内置英文语音兜底（单字点读等场景）
    onCacheHit?.(false);
    onSynthesizing?.(false);
    speakWithBrowserTTS(text, accent, rate, token, onStart, onEnd, onError);
  } catch {
    onSynthesizing?.(false);
    if (token !== playbackToken) return;
    speakWithBrowserTTS(text, accent, rate, token, onStart, onEnd, onError);
  }
}

function speakWithBrowserTTS(
  text: string,
  accent: AccentType,
  rate: number,
  token: number,
  onStart?: () => void,
  onEnd?: () => void,
  onError?: () => void
): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    if (token === playbackToken) {
      onError?.();
      onEnd?.();
    }
    return;
  }

  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = accent;
  utterance.rate = rate;

  const voices = window.speechSynthesis.getVoices();
  const matchedVoice = voices.find((v) => v.lang.toLowerCase().startsWith(accent.toLowerCase()));
  if (matchedVoice) {
    utterance.voice = matchedVoice;
  }

  utterance.onstart = () => {
    if (token === playbackToken) onStart?.();
  };
  utterance.onend = () => {
    if (token === playbackToken) onEnd?.();
  };
  utterance.onerror = () => {
    if (token === playbackToken) {
      onError?.();
      onEnd?.();
    }
  };

  window.speechSynthesis.speak(utterance);
}
