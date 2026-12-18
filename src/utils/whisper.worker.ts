import { env, pipeline } from '@huggingface/transformers';
import { splitAudioIntoSpeechWindows } from './audioVad';

const WHISPER_MODEL_ID = 'onnx-community/whisper-tiny.en_timestamped';
const HF_MIRROR_HOST = 'https://hf-mirror.com/';
const HF_OFFICIAL_HOST = 'https://huggingface.co/';

// 默认优先走国内镜像，避免直连 huggingface.co 超时等待
env.remoteHost = HF_MIRROR_HOST;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let asrPipeline: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let initPromise: Promise<any> | null = null;

type WorkerMsg = {
  type: 'align';
  requestId: number;
  audio16k: Float32Array;
};

async function createWhisperPipeline() {
  const fileProgress = new Map<string, { loaded: number; total: number }>();

  return pipeline('automatic-speech-recognition', WHISPER_MODEL_ID, {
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
          fileProgress.set(info.file, { loaded: info.loaded, total: info.total });
          let loaded = 0;
          let total = 0;
          fileProgress.forEach((v) => {
            loaded += v.loaded;
            total += v.total;
          });
          const pct = Math.min(99, Math.max(1, Math.round((loaded / total) * 100)));
          const shortName = info.file.split('/').pop() ?? info.file;
          self.postMessage({
            type: 'progress',
            stage: 'loading',
            progress: pct,
            detail: `正在下载 Whisper 对齐模型 ${shortName} (${pct}%)`,
          });
        } else if (typeof info.progress === 'number') {
          const pct = Math.min(99, Math.max(1, Math.round(info.progress)));
          self.postMessage({
            type: 'progress',
            stage: 'loading',
            progress: pct,
            detail: `正在加载 Whisper 模型 (${pct}%)`,
          });
        }
      } else if (info.status === 'ready') {
        self.postMessage({
          type: 'progress',
          stage: 'loading',
          progress: 99,
          detail: 'Whisper 模型加载完成，准备识别词级时间戳...',
        });
      }
    },
  });
}

async function getTranscriber() {
  if (asrPipeline) return asrPipeline;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const pipe = await createWhisperPipeline();
      asrPipeline = pipe;
      return pipe;
    } catch (firstErr) {
      // 国内镜像源异常时回退官方源重试
      if (env.remoteHost !== HF_OFFICIAL_HOST) {
        env.remoteHost = HF_OFFICIAL_HOST;
        self.postMessage({
          type: 'progress',
          stage: 'loading',
          progress: 3,
          detail: '镜像源加载异常，正在回退官方节点加载 Whisper 模型...',
        });
        const pipe = await createWhisperPipeline();
        asrPipeline = pipe;
        return pipe;
      }
      throw firstErr;
    }
  })().catch((err) => {
    initPromise = null;
    throw err;
  });

  return initPromise;
}

self.onmessage = async (event: MessageEvent<WorkerMsg>) => {
  const msg = event.data;
  if (msg.type !== 'align') return;

  try {
    const transcriber = await getTranscriber();
    const windows = splitAudioIntoSpeechWindows(msg.audio16k, 16000);
    if (windows.length === 0) {
      throw new Error('音频过短或未检测到有效语音片段');
    }
    const allChunks: Array<{ text: string; timestamp: [number, number | null] }> = [];
    const textParts: string[] = [];
    let lastGlobalEnd = 0;

    for (let i = 0; i < windows.length; i++) {
      const win = windows[i];
      const pct = Math.min(99, Math.round((i / Math.max(1, windows.length)) * 100));
      self.postMessage({
        type: 'progress',
        stage: 'transcribing',
        progress: pct,
        detail:
          windows.length > 1
            ? `正在分段精准识别第 ${i + 1}/${windows.length} 段 (${win.startSec.toFixed(1)}s–${win.endSec.toFixed(1)}s)...`
            : '正在精准识别每个单词的时间戳...',
      });

      const slice = msg.audio16k.subarray(win.startSample, win.endSample);
      // 每段均严格 <= 20s，直接单窗解码，彻底避开 30s 滑窗 stride 拼接丢字/时间倒退 Bug
      const result = await transcriber(slice, {
        return_timestamps: 'word',
      });

      const segText = typeof result?.text === 'string' ? result.text.trim() : '';
      if (segText) textParts.push(segText);

      const segChunks = Array.isArray(result?.chunks) ? result.chunks : [];
      if (segChunks.length === 0 && segText) {
        const fallbackStart = Math.max(win.startSec, lastGlobalEnd);
        const fallbackEnd = Math.max(fallbackStart, win.endSec);
        allChunks.push({
          text: segText,
          timestamp: [
            Number(fallbackStart.toFixed(3)),
            Number(fallbackEnd.toFixed(3)),
          ],
        });
        lastGlobalEnd = fallbackEnd;
        continue;
      }
      for (const raw of segChunks) {
        const text = typeof raw?.text === 'string' ? raw.text : '';
        if (!text.trim()) continue;
        const localStart = typeof raw?.timestamp?.[0] === 'number' ? raw.timestamp[0] : 0;
        const localEnd =
          typeof raw?.timestamp?.[1] === 'number' ? raw.timestamp[1] : null;

        let globalStart = Math.max(win.startSec, Math.min(win.endSec, win.startSec + localStart));
        if (globalStart < lastGlobalEnd - 0.02) {
          globalStart = lastGlobalEnd;
        }
        let globalEnd =
          localEnd !== null
            ? Math.max(globalStart, Math.min(win.endSec, win.startSec + localEnd))
            : null;
        if (globalEnd !== null && globalEnd < globalStart) {
          globalEnd = globalStart;
        }

        allChunks.push({
          text,
          timestamp: [
            Number(globalStart.toFixed(3)),
            globalEnd !== null ? Number(globalEnd.toFixed(3)) : null,
          ],
        });
        lastGlobalEnd = globalEnd ?? Math.max(lastGlobalEnd, globalStart);
      }
    }

    self.postMessage({
      type: 'done',
      requestId: msg.requestId,
      chunks: allChunks,
      text: textParts.join(' ').replace(/\s+/g, ' ').trim(),
    });
  } catch (err) {
    self.postMessage({
      type: 'error',
      requestId: msg.requestId,
      error: err instanceof Error ? err.message : 'Whisper 音频识别失败',
    });
  }
};
