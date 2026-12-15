export interface SpeechWindow {
  startSample: number;
  endSample: number;
  startSec: number;
  endSec: number;
}

const SAMPLE_RATE = 16000;

/**
 * 基于短时 RMS 能量静音谷的轻量 VAD 预分段器：
 * 将长音频（>22s）严格在静音停顿处切分为多个 <=20s 的干净语音段，
 * 彻底规避 Whisper 30s 滑窗（chunk_length_s / stride_length_s）在长停顿处漏识别开头、
 * 词级时间戳倒退和跨句重叠的问题。
 */
export function splitAudioIntoSpeechWindows(
  audio16k: Float32Array,
  sampleRate = SAMPLE_RATE,
  options?: {
    maxWindowSec?: number;
    preferredLongPauseSec?: number;
    minWindowBeforeLongPauseSec?: number;
  }
): SpeechWindow[] {
  const totalSamples = audio16k.length;
  const totalSec = totalSamples / sampleRate;
  if (totalSamples === 0 || totalSec <= 0.05) return [];

  const maxWindowSec = options?.maxWindowSec ?? 20;
  const preferredLongPauseSec = options?.preferredLongPauseSec ?? 0.65;
  const minWindowBeforeLongPauseSec = options?.minWindowBeforeLongPauseSec ?? 2.2;

  // 短音频直接整段识别，无需切分
  if (totalSec <= maxWindowSec + 2) {
    return [
      {
        startSample: 0,
        endSample: totalSamples,
        startSec: 0,
        endSec: Number(totalSec.toFixed(3)),
      },
    ];
  }

  // 1. 计算 20ms RMS 能量帧
  const frameSec = 0.02;
  const frameSamples = Math.max(1, Math.round(sampleRate * frameSec));
  const frameCount = Math.ceil(totalSamples / frameSamples);
  const energies = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const s = f * frameSamples;
    const e = Math.min(totalSamples, s + frameSamples);
    let sumSq = 0;
    for (let i = s; i < e; i++) {
      sumSq += audio16k[i] * audio16k[i];
    }
    energies[f] = Math.sqrt(sumSq / Math.max(1, e - s));
  }

  // 2. 自适应静音阈值（15% 分位底噪 vs 85% 分位语音能量）
  const sorted = Array.from(energies).sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(sorted.length * 0.15)] ?? 0;
  const speechLevel = sorted[Math.floor(sorted.length * 0.85)] ?? 0.05;
  const silenceThresh = Math.min(
    Math.max(speechLevel * 0.35, 0.004),
    Math.max(noiseFloor * 2.2, speechLevel * 0.08, 0.004)
  );

  // 3. 提取所有静音区间（>= 0.22s）
  interface SilenceGap {
    startSec: number;
    endSec: number;
    midSec: number;
    durationSec: number;
  }
  const silences: SilenceGap[] = [];
  let inSilence = false;
  let silStartFrame = 0;

  for (let f = 0; f < frameCount; f++) {
    const quiet = energies[f] <= silenceThresh;
    if (quiet && !inSilence) {
      inSilence = true;
      silStartFrame = f;
    } else if (!quiet && inSilence) {
      inSilence = false;
      const dur = (f - silStartFrame) * frameSec;
      if (dur >= 0.22) {
        const sSec = silStartFrame * frameSec;
        const eSec = f * frameSec;
        silences.push({
          startSec: sSec,
          endSec: eSec,
          midSec: (sSec + eSec) / 2,
          durationSec: dur,
        });
      }
    }
  }
  if (inSilence) {
    const dur = (frameCount - silStartFrame) * frameSec;
    if (dur >= 0.22) {
      const sSec = silStartFrame * frameSec;
      const eSec = totalSec;
      silences.push({
        startSec: sSec,
        endSec: eSec,
        midSec: (sSec + eSec) / 2,
        durationSec: dur,
      });
    }
  }

  // 辅助：查找从 fromSec 起的第一个有效语音起点（保留 0.12s 前置留白）
  const findNextSpeechStart = (fromSec: number): number | null => {
    const startFrame = Math.min(frameCount - 1, Math.max(0, Math.floor(fromSec / frameSec)));
    for (let f = startFrame; f < frameCount; f++) {
      if (energies[f] > silenceThresh) {
        return Math.max(fromSec, f * frameSec - 0.12);
      }
    }
    return null;
  };

  // 4. 贪心切分语音段，确保每段严格 <= maxWindowSec 且切在最深静音谷
  const windows: SpeechWindow[] = [];
  let cursorSec = findNextSpeechStart(0) ?? 0;

  while (cursorSec < totalSec - 0.15) {
    const remaining = totalSec - cursorSec;
    if (remaining <= maxWindowSec) {
      const sSample = Math.max(0, Math.floor(cursorSec * sampleRate));
      windows.push({
        startSample: sSample,
        endSample: totalSamples,
        startSec: Number(cursorSec.toFixed(3)),
        endSec: Number(totalSec.toFixed(3)),
      });
      break;
    }

    const searchMax = Math.min(totalSec, cursorSec + maxWindowSec);
    const candidates = silences.filter(
      (g) => g.midSec >= cursorSec + minWindowBeforeLongPauseSec && g.midSec <= searchMax
    );

    let cutSec: number | null = null;

    // 优先策略 A：在 [cursor + 2.2s, cursor + maxWindowSec] 内找最靠近自然段落边界的长停顿（>= 0.65s）
    const longPauses = candidates.filter((g) => g.durationSec >= preferredLongPauseSec);
    if (longPauses.length > 0) {
      // 取位于 [cursor + 6s, searchMax] 之间最长的停顿；若都在 6s 之前（如 Lesson 1 标题后停顿），取最后一个长停顿
      const midRange = longPauses.filter((g) => g.midSec >= cursorSec + 6);
      const pool = midRange.length > 0 ? midRange : longPauses;
      pool.sort((a, b) => b.durationSec - a.durationSec || b.midSec - a.midSec);
      cutSec = pool[0].midSec;
    }

    // 策略 B：在 [cursor + 8s, searchMax] 找任意静音谷（>= 0.22s）中最长的那个
    if (cutSec === null) {
      const later = candidates.filter((g) => g.midSec >= cursorSec + 8);
      if (later.length > 0) {
        later.sort((a, b) => b.durationSec - a.durationSec || b.midSec - a.midSec);
        cutSec = later[0].midSec;
      } else if (candidates.length > 0) {
        candidates.sort((a, b) => b.midSec - a.midSec);
        cutSec = candidates[0].midSec;
      }
    }

    // 策略 C（极少数连续无停顿快语速兜底）：在 [cursor + 12s, searchMax] 找能量最低的 20ms 帧
    if (cutSec === null) {
      const fFrom = Math.min(frameCount - 1, Math.floor((cursorSec + 12) / frameSec));
      const fTo = Math.min(frameCount - 1, Math.floor(searchMax / frameSec));
      let bestF = fTo;
      let bestE = Infinity;
      for (let f = fFrom; f <= fTo; f++) {
        if (energies[f] < bestE) {
          bestE = energies[f];
          bestF = f;
        }
      }
      cutSec = bestF * frameSec;
    }

    const safeEnd = Math.min(totalSec, Math.max(cursorSec + 0.5, cutSec));
    const sSample = Math.max(0, Math.floor(cursorSec * sampleRate));
    const eSample = Math.min(totalSamples, Math.ceil(safeEnd * sampleRate));

    if (eSample > sSample + sampleRate * 0.15) {
      windows.push({
        startSample: sSample,
        endSample: eSample,
        startSec: Number(cursorSec.toFixed(3)),
        endSec: Number(safeEnd.toFixed(3)),
      });
    }

    const nextStart = findNextSpeechStart(safeEnd);
    if (nextStart === null || nextStart <= cursorSec) {
      break;
    }
    cursorSec = nextStart;
  }

  return windows;
}
