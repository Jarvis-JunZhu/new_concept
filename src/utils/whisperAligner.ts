export interface WhisperWordChunk {
  text: string;
  timestamp: [number, number | null];
}

export interface WhisperProgressInfo {
  stage: 'loading' | 'transcribing';
  progress: number;
  detail: string;
}

let whisperWorker: Worker | null = null;
let nextReqId = 1;

function getWhisperWorker(): Worker {
  if (!whisperWorker) {
    whisperWorker = new Worker(new URL('./whisper.worker.ts', import.meta.url), {
      type: 'module',
    });
  }
  return whisperWorker;
}

/**
 * 将任意采样率的单声道 PCM 重采样为 Whisper 所需的 16kHz Float32Array
 */
export async function resampleTo16k(mono: Float32Array, sampleRate: number): Promise<Float32Array> {
  if (sampleRate === 16000) return mono.slice();

  const targetLength = Math.max(1, Math.ceil((mono.length * 16000) / sampleRate));
  if (typeof OfflineAudioContext !== 'undefined') {
    const offline = new OfflineAudioContext(1, targetLength, 16000);
    const buffer = offline.createBuffer(1, mono.length, sampleRate);
    buffer.copyToChannel(new Float32Array(mono), 0);
    const source = offline.createBufferSource();
    source.buffer = buffer;
    source.connect(offline.destination);
    source.start(0);
    const rendered = await offline.startRendering();
    return rendered.getChannelData(0).slice();
  }

  // 纯 JS 线性插值降级
  const out = new Float32Array(targetLength);
  const ratio = sampleRate / 16000;
  for (let i = 0; i < targetLength; i++) {
    const srcIdx = i * ratio;
    const low = Math.floor(srcIdx);
    const high = Math.min(mono.length - 1, low + 1);
    const frac = srcIdx - low;
    out[i] = mono[low] * (1 - frac) + mono[high] * frac;
  }
  return out;
}

/**
 * 在后台 Web Worker 运行 Whisper-tiny.en 识别词级时间戳（绝不卡顿主线程）
 */
export async function transcribeWithWhisperWords(
  mono: Float32Array,
  sampleRate: number,
  onProgress?: (info: WhisperProgressInfo) => void
): Promise<{ chunks: WhisperWordChunk[]; text: string }> {
  onProgress?.({
    stage: 'loading',
    progress: 5,
    detail: '正在重采样音频至 16kHz 并唤醒 Whisper 模型...',
  });

  const audio16k = await resampleTo16k(mono, sampleRate);
  const worker = getWhisperWorker();
  const requestId = nextReqId++;

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      worker.removeEventListener('message', handleMessage);
      worker.removeEventListener('error', handleError);
      worker.removeEventListener('messageerror', handleMessageError);
    };

    const handleError = (err: ErrorEvent) => {
      cleanup();
      if (whisperWorker === worker) {
        worker.terminate();
        whisperWorker = null;
      }
      reject(new Error(err.message || 'Whisper 后台识别线程异常崩溃'));
    };

    const handleMessageError = () => {
      cleanup();
      if (whisperWorker === worker) {
        worker.terminate();
        whisperWorker = null;
      }
      reject(new Error('Whisper 后台线程消息传输失败'));
    };

    const handleMessage = (event: MessageEvent) => {
      const msg = event.data as
        | { type: 'progress'; stage: 'loading' | 'transcribing'; progress: number; detail: string }
        | { type: 'done'; requestId: number; chunks: WhisperWordChunk[]; text: string }
        | { type: 'error'; requestId: number; error: string };

      if (msg.type === 'progress') {
        onProgress?.({
          stage: msg.stage,
          progress: msg.progress,
          detail: msg.detail,
        });
        return;
      }

      if (msg.type === 'done' && msg.requestId === requestId) {
        cleanup();
        resolve({ chunks: msg.chunks, text: msg.text });
        return;
      }

      if (msg.type === 'error' && msg.requestId === requestId) {
        cleanup();
        reject(new Error(msg.error));
      }
    };

    worker.addEventListener('message', handleMessage);
    worker.addEventListener('error', handleError);
    worker.addEventListener('messageerror', handleMessageError);
    worker.postMessage({ type: 'align', requestId, audio16k }, { transfer: [audio16k.buffer] });
  });
}

/**
 * 将用户录制的单句音频 Blob 解码并交由本地 Whisper Worker 识别文字
 * 用于浏览器原生 SpeechRecognition 在国内网络/无网环境下返回空时的 100% 稳定兜底
 */
export async function transcribeBlobWithWhisper(blob: Blob): Promise<string> {
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return '';

  const ctx = new Ctx();
  try {
    const arr = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arr.slice(0));
    const mono = new Float32Array(decoded.length);
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      const data = decoded.getChannelData(ch);
      for (let i = 0; i < decoded.length; i++) {
        mono[i] += data[i] / decoded.numberOfChannels;
      }
    }
    const { text } = await transcribeWithWhisperWords(mono, decoded.sampleRate);
    return text.trim();
  } catch {
    return '';
  } finally {
    await ctx.close().catch(() => {});
  }
}
