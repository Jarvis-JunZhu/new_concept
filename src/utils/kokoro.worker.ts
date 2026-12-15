import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';

const KOKORO_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const HF_MIRROR_HOST = 'https://hf-mirror.com/';
const HF_OFFICIAL_HOST = 'https://huggingface.co/';

// 默认优先走国内镜像，避免直连 huggingface.co 超时等待
env.remoteHost = HF_MIRROR_HOST;

let ttsInstance: KokoroTTS | null = null;
let initPromise: Promise<KokoroTTS> | null = null;

interface GenerateTask {
  requestId: number;
  text: string;
  voice: string;
  priority: 'high' | 'low';
}

type WorkerRequest =
  | { type: 'init' }
  | { type: 'generate'; requestId: number; text: string; voice: string; priority?: 'high' | 'low' }
  | { type: 'clear-low-priority' };

const highQueue: GenerateTask[] = [];
const lowQueue: GenerateTask[] = [];
let isProcessing = false;

async function loadKokoroPipeline(): Promise<KokoroTTS> {
  const fileProgressMap = new Map<string, { loaded: number; total: number }>();

  return KokoroTTS.from_pretrained(KOKORO_MODEL_ID, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (info: {
      status?: string;
      file?: string;
      progress?: number;
      loaded?: number;
      total?: number;
    }) => {
      if (info.status === 'progress' && info.file) {
        if (typeof info.loaded === 'number' && typeof info.total === 'number' && info.total > 0) {
          fileProgressMap.set(info.file, { loaded: info.loaded, total: info.total });
          let totalLoaded = 0;
          let totalBytes = 0;
          fileProgressMap.forEach((v) => {
            totalLoaded += v.loaded;
            totalBytes += v.total;
          });
          const pct = Math.min(99, Math.max(1, Math.round((totalLoaded / totalBytes) * 100)));
          const shortName = info.file.split('/').pop() ?? info.file;
          self.postMessage({
            type: 'init-progress',
            progress: pct,
            detail: `正在加载 ${shortName} (${pct}%)`,
          });
        } else if (typeof info.progress === 'number') {
          const pct = Math.min(99, Math.max(1, Math.round(info.progress)));
          self.postMessage({
            type: 'init-progress',
            progress: pct,
            detail: `正在加载模型资源 (${pct}%)`,
          });
        }
      } else if (info.status === 'ready') {
        self.postMessage({
          type: 'init-progress',
          progress: 99,
          detail: '正在初始化语音推理引擎...',
        });
      }
    },
  });
}

async function getTTS(): Promise<KokoroTTS> {
  if (ttsInstance) return ttsInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const instance = await loadKokoroPipeline();
      ttsInstance = instance;
      self.postMessage({ type: 'init-ready' });
      return instance;
    } catch (firstErr) {
      if (env.remoteHost !== HF_OFFICIAL_HOST) {
        env.remoteHost = HF_OFFICIAL_HOST;
        self.postMessage({
          type: 'init-progress',
          progress: 3,
          detail: '镜像源加载异常，正在尝试回退官方节点加载 Kokoro 语音...',
        });
        const instance = await loadKokoroPipeline();
        ttsInstance = instance;
        self.postMessage({ type: 'init-ready' });
        return instance;
      }
      throw firstErr;
    }
  })().catch((err) => {
    initPromise = null;
    self.postMessage({
      type: 'init-error',
      error: err instanceof Error ? err.message : '模型加载失败',
    });
    throw err;
  });

  return initPromise;
}

async function processQueue(): Promise<void> {
  if (isProcessing) return;
  isProcessing = true;

  try {
    while (highQueue.length > 0 || lowQueue.length > 0) {
      // 高优先级（当前立即要播的句子）永远优先插队
      const task = highQueue.shift() ?? lowQueue.shift();
      if (!task) break;

      try {
        const tts = await getTTS();
        const rawAudio = await tts.generate(task.text, {
          voice: task.voice as Parameters<typeof tts.generate>[1] extends { voice?: infer V }
            ? V
            : never,
        });
        const blob = rawAudio.toBlob();
        const buffer = await blob.arrayBuffer();
        self.postMessage(
          {
            type: 'generate-done',
            requestId: task.requestId,
            buffer,
            mimeType: blob.type || 'audio/wav',
          },
          { transfer: [buffer] }
        );
      } catch (err) {
        self.postMessage({
          type: 'generate-error',
          requestId: task.requestId,
          error: err instanceof Error ? err.message : '语音合成失败',
        });
      }
    }
  } finally {
    isProcessing = false;
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;

  if (msg.type === 'init') {
    try {
      await getTTS();
    } catch {
      // 错误已在 init-error 中通知主线程
    }
    return;
  }

  if (msg.type === 'clear-low-priority') {
    lowQueue.length = 0;
    return;
  }

  if (msg.type === 'generate') {
    const task: GenerateTask = {
      requestId: msg.requestId,
      text: msg.text,
      voice: msg.voice,
      priority: msg.priority ?? 'high',
    };
    if (task.priority === 'high') {
      // 若低优先级队列里正好有同一句，移除它避免重复合成
      const dupIdx = lowQueue.findIndex(
        (t) => t.text === task.text && t.voice === task.voice
      );
      if (dupIdx !== -1) lowQueue.splice(dupIdx, 1);
      highQueue.push(task);
    } else {
      lowQueue.push(task);
    }
    void processQueue();
  }
};
