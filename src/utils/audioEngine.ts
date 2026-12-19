import type { AccentType, KokoroVoiceId } from '../types/lesson';
import {
  getCachedAudioUrl,
  getRealAudioBlob,
  getRealAudioUrl,
  setCachedAudioBlob,
  setRealAudioBlob,
} from './audioCache';

const OFFLINE_FLAG_KEY = 'nce2_kokoro_offline_ready_v1';

export type ModelStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface KokoroModelState {
  status: ModelStatus;
  progress: number;
  detail: string;
  isOfflineCached: boolean;
}

type ModelListener = (state: KokoroModelState) => void;

let modelState: KokoroModelState = {
  status: 'idle',
  progress: 0,
  detail: '准备加载 Kokoro-82M 语音模型...',
  isOfflineCached:
    typeof localStorage !== 'undefined' && localStorage.getItem(OFFLINE_FLAG_KEY) === '1',
};

const listeners = new Set<ModelListener>();
let worker: Worker | null = null;
let initWaiters: Array<{ resolve: () => void; reject: (e: Error) => void }> = [];
let nextRequestId = 1;
const pendingGenerates = new Map<
  number,
  { resolve: (blob: Blob) => void; reject: (e: Error) => void }
>();

function notifyModelState(patch: Partial<KokoroModelState>): void {
  modelState = { ...modelState, ...patch };
  listeners.forEach((fn) => fn(modelState));
}

export function getModelState(): KokoroModelState {
  return modelState;
}

export function subscribeModelState(listener: ModelListener): () => void {
  listeners.add(listener);
  listener(modelState);
  return () => {
    listeners.delete(listener);
  };
}

function ensureWorker(): Worker {
  if (worker) return worker;

  worker = new Worker(new URL('./kokoro.worker.ts', import.meta.url), {
    type: 'module',
  });

  worker.onmessage = (event: MessageEvent) => {
    const msg = event.data as
      | { type: 'init-progress'; progress: number; detail: string }
      | { type: 'init-ready' }
      | { type: 'init-error'; error: string }
      | { type: 'generate-done'; requestId: number; buffer: ArrayBuffer; mimeType: string }
      | { type: 'generate-error'; requestId: number; error: string };

    if (msg.type === 'init-progress') {
      notifyModelState({
        status: 'loading',
        progress: msg.progress,
        detail: msg.detail,
      });
      return;
    }

    if (msg.type === 'init-ready') {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(OFFLINE_FLAG_KEY, '1');
      }
      notifyModelState({
        status: 'ready',
        progress: 100,
        isOfflineCached: true,
        detail: 'Kokoro-82M 模型已就绪 · 支持离线使用',
      });
      const waiters = initWaiters;
      initWaiters = [];
      waiters.forEach((w) => w.resolve());
      return;
    }

    if (msg.type === 'init-error') {
      notifyModelState({
        status: 'error',
        detail: `Kokoro-82M 加载失败，已自动切换浏览器备用语音 (${msg.error})`,
      });
      const waiters = initWaiters;
      initWaiters = [];
      waiters.forEach((w) => w.reject(new Error(msg.error)));
      return;
    }

    if (msg.type === 'generate-done') {
      const pending = pendingGenerates.get(msg.requestId);
      if (pending) {
        pendingGenerates.delete(msg.requestId);
        pending.resolve(new Blob([msg.buffer], { type: msg.mimeType }));
      }
      return;
    }

    if (msg.type === 'generate-error') {
      const pending = pendingGenerates.get(msg.requestId);
      if (pending) {
        pendingGenerates.delete(msg.requestId);
        pending.reject(new Error(msg.error));
      }
    }
  };

  return worker;
}

/**
 * 在后台 Web Worker 中初始化 Kokoro-82M-ONNX，绝不阻塞主线程 UI
 */
export function initKokoroModel(): Promise<void> {
  if (modelState.status === 'ready') return Promise.resolve();

  const isCachedBefore =
    typeof localStorage !== 'undefined' && localStorage.getItem(OFFLINE_FLAG_KEY) === '1';

  if (modelState.status === 'idle' || modelState.status === 'error') {
    notifyModelState({
      status: 'loading',
      progress: isCachedBefore ? 30 : 2,
      detail: isCachedBefore
        ? '正在后台从本地离线缓存唤醒 Kokoro-82M...'
        : '首次使用需下载 Kokoro-82M 模型 (约86MB，完成后可离线使用)...',
    });
    const w = ensureWorker();
    w.postMessage({ type: 'init' });
  }

  return new Promise<void>((resolve, reject) => {
    initWaiters.push({ resolve, reject });
  });
}

function generateInWorker(
  text: string,
  voice: KokoroVoiceId,
  priority: 'high' | 'low' = 'high'
): Promise<Blob> {
  const w = ensureWorker();
  const requestId = nextRequestId++;
  return new Promise<Blob>((resolve, reject) => {
    pendingGenerates.set(requestId, { resolve, reject });
    w.postMessage({ type: 'generate', requestId, text, voice, priority });
  });
}

const inFlightSyntheses = new Map<string, Promise<string>>();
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

function makeInFlightKey(voiceId: KokoroVoiceId, text: string): string {
  return `${voiceId}::${text.trim()}`;
}

/**
 * 统一合成并持久化写入两级缓存（内存 + IndexedDB）：
 * 1. 先查缓存，命中则毫秒返回
 * 2. 若同一音色+同一句正在 Worker 中合成，直接复用该 Promise 避免重复推理
 * 3. Worker 只要生成了 Blob，无条件立即落盘缓存，绝不因中途切换句子而白白丢弃
 */
async function synthesizeAndCache(
  text: string,
  voiceId: KokoroVoiceId,
  priority: 'high' | 'low'
): Promise<{ url: string; fromCache: boolean }> {
  // 最高优先级：若用户导入并自动裁剪了该句真人录音，直接返回，跳过 AI 推理
  const realUrl = await getRealAudioUrl(text);
  if (realUrl) {
    return { url: realUrl, fromCache: true };
  }

  const existingUrl = await getCachedAudioUrl(voiceId, text);
  if (existingUrl) {
    return { url: existingUrl, fromCache: true };
  }

  const key = makeInFlightKey(voiceId, text);
  const inflight = inFlightSyntheses.get(key);
  if (inflight) {
    const url = await inflight;
    return { url, fromCache: false };
  }

  const taskPromise = (async () => {
    await initKokoroModel();
    const blob = await generateInWorker(text, voiceId, priority);
    return await setCachedAudioBlob(voiceId, text, blob);
  })();

  inFlightSyntheses.set(key, taskPromise);
  try {
    const url = await taskPromise;
    return { url, fromCache: false };
  } finally {
    inFlightSyntheses.delete(key);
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

/**
 * 取消尚未开始的后台预合成任务（如切换音色或离开课程时）
 */
export function cancelPrefetch(): void {
  activePrefetchRunId += 1;
  if (worker) {
    worker.postMessage({ type: 'clear-low-priority' });
  }
}

/**
 * 供管理员后台使用的纯前端语音合成导出接口：生成标准 WAV Blob 以便上传 R2 云端存储
 */
export async function synthesizeVoiceBlob(text: string, voiceId: KokoroVoiceId): Promise<Blob> {
  await initKokoroModel();
  return generateInWorker(text, voiceId, 'high');
}

/**
 * 后台流水线静默预缓存句子队列：
 * - 带云端 audioUrl 的句子：直接轻量化 fetch 拉取云端音频写入 IndexedDB，零本地模型依赖
 * - 无 audioUrl 的句子：仅在本地已缓存 Kokoro 模型时才进行预合成；否则跳过，彻底免除普通用户本地模型下载
 */
export type PrefetchTarget = string | { text: string; audioUrl?: string };

export async function prefetchSentences(
  targets: PrefetchTarget[],
  voiceId: KokoroVoiceId,
  onProgress?: (done: number, total: number) => void
): Promise<void> {
  if (worker) {
    worker.postMessage({ type: 'clear-low-priority' });
  }
  const runId = ++activePrefetchRunId;
  const normalized = targets
    .map((item) =>
      typeof item === 'string' ? { text: item.trim(), audioUrl: undefined } : { text: item.text.trim(), audioUrl: item.audioUrl }
    )
    .filter((item) => item.text.length > 0);

  const uniqueMap = new Map<string, { text: string; audioUrl?: string }>();
  normalized.forEach((item) => {
    const key = item.audioUrl ? `url::${item.audioUrl}` : `text::${item.text}`;
    if (!uniqueMap.has(key)) {
      uniqueMap.set(key, item);
    }
  });
  const queue = Array.from(uniqueMap.values());
  const total = queue.length;
  if (total === 0) return;

  const hasAnyCloudUrl = queue.some((q) => Boolean(q.audioUrl));
  if (!hasAnyCloudUrl && !modelState.isOfflineCached) {
    // 无云端音频且本地未缓存过模型：不主动下载 80MB+ 本地模型
    return;
  }

  let done = 0;
  for (const item of queue) {
    if (runId !== activePrefetchRunId) return;

    try {
      if (item.audioUrl) {
        const existingBlob = await getRealAudioBlob(item.text, item.audioUrl);
        if (!existingBlob) {
          await fetchAndCacheCloudAudio(item.text, item.audioUrl);
        }
      } else if (modelState.isOfflineCached) {
        await synthesizeAndCache(item.text, voiceId, 'low');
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

    // 3. 彻底云端化：普通用户端不主动触发 80MB+ 本地 AI 模型下载，未配置云端音频时直接走浏览器系统英文语音兜底
    if (!modelState.isOfflineCached) {
      onCacheHit?.(false);
      onSynthesizing?.(false);
      speakWithBrowserTTS(text, accent, rate, token, onStart, onEnd, onError);
      return;
    }

    onCacheHit?.(false);
    onSynthesizing?.(true);

    const { url } = await synthesizeAndCache(text, voiceId, 'high');
    onSynthesizing?.(false);
    if (token !== playbackToken) return;

    // 当前句刚合成完毕开始播放时，立刻把下面的句子排入后台预缓存
    triggerUpcoming();
    playAudioUrl(url, rate, token, onStart, onEnd, () => {
      speakWithBrowserTTS(text, accent, rate, token, onStart, onEnd, onError);
    });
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
