import { encodePcmToWav } from './audioMerger';
import { normalizeWords } from './diffEngine';
import type { WhisperWordChunk } from './whisperAligner';

export interface AudioSliceSegment {
  index: number;
  startSec: number;
  endSec: number;
  blob: Blob;
  url: string;
}

export interface DecodedLessonAudio {
  mono: Float32Array;
  sampleRate: number;
  durationSec: number;
  /** 用于前端绘制波形概览的 120 根归一化振幅柱 */
  waveformPeaks: number[];
}

/** 估算一句英文的相对朗读时长权重（基于有效字母数与句内停顿标点） */
export function estimateSentenceWeight(enText: string): number {
  const letters = enText.replace(/[^a-zA-Z0-9]/g, '').length;
  const commas = (enText.match(/[,;:—–-]/g) ?? []).length;
  const words = enText.trim().split(/\s+/).filter(Boolean).length;
  return Math.max(4, letters + words * 1.6 + commas * 4.5);
}

/**
 * 核心纯算法：基于能量包络静音谷点 + 句长权重比例，自动计算 N 句的最佳起止切点（秒）
 */
export function computeAutoSliceBoundaries(
  frameEnergies: Float32Array,
  frameDurationSec: number,
  totalDurationSec: number,
  sentences: string[],
  startOffsetSec = 0
): Array<{ startSec: number; endSec: number }> {
  const n = sentences.length;
  if (n === 0) return [];

  const safeOffset = Math.max(0, Math.min(totalDurationSec - 0.5, startOffsetSec));
  const startFrame = Math.min(
    frameEnergies.length - 1,
    Math.floor(safeOffset / frameDurationSec)
  );

  // 自动找到有效语音的起止点（避开开头/结尾纯空白）
  let maxEnergy = 0;
  for (let i = startFrame; i < frameEnergies.length; i++) {
    if (frameEnergies[i] > maxEnergy) maxEnergy = frameEnergies[i];
  }
  const silenceThreshold = Math.max(0.005, maxEnergy * 0.085);

  let speechStartFrame = startFrame;
  while (
    speechStartFrame < frameEnergies.length - 1 &&
    frameEnergies[speechStartFrame] < silenceThreshold
  ) {
    speechStartFrame++;
  }

  let speechEndFrame = frameEnergies.length - 1;
  while (speechEndFrame > speechStartFrame && frameEnergies[speechEndFrame] < silenceThreshold) {
    speechEndFrame--;
  }

  const effectiveStart = Math.max(safeOffset, (speechStartFrame - 2) * frameDurationSec);
  const effectiveEnd = Math.min(totalDurationSec, (speechEndFrame + 3) * frameDurationSec);
  const effectiveSpan = Math.max(0.5, effectiveEnd - effectiveStart);

  if (n === 1) {
    return [{ startSec: Number(effectiveStart.toFixed(2)), endSec: Number(effectiveEnd.toFixed(2)) }];
  }

  // 1. 扫描语音区间内的所有静音谷点（连续低能量 >= 4 帧，即 ~80ms 以上）
  const valleys: Array<{ timeSec: number; silenceDur: number; energy: number }> = [];
  let inSilence = false;
  let silStart = speechStartFrame;
  for (let f = speechStartFrame + 1; f <= speechEndFrame; f++) {
    const isQuiet = frameEnergies[f] < silenceThreshold;
    if (isQuiet && !inSilence) {
      inSilence = true;
      silStart = f;
    } else if (!isQuiet && inSilence) {
      inSilence = false;
      const len = f - silStart;
      if (len >= 4) {
        const mid = Math.floor((silStart + f) / 2);
        valleys.push({
          timeSec: mid * frameDurationSec,
          silenceDur: len * frameDurationSec,
          energy: frameEnergies[mid],
        });
      }
    }
  }

  // 2. 计算每句理论累计比例位置
  const weights = sentences.map(estimateSentenceWeight);
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const expectedCuts: number[] = [];
  let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    acc += weights[i];
    expectedCuts.push(effectiveStart + (acc / totalWeight) * effectiveSpan);
  }

  // 3. 在每个理论切点附近窗口内寻找最佳静音谷点（保证严格单调递增，避免切在单词中间）
  const cuts: number[] = [];
  let prevCut = effectiveStart;

  for (let k = 0; k < expectedCuts.length; k++) {
    const expected = expectedCuts[k];
    const avgSegDur = effectiveSpan / n;
    const searchRadius = Math.max(0.8, Math.min(3.5, avgSegDur * 0.72));
    const minAllowed = prevCut + 0.25;
    const maxAllowed = Math.min(effectiveEnd - 0.25 * (n - 1 - k), expected + searchRadius);
    const windowStart = Math.max(minAllowed, expected - searchRadius);

    let bestTime = Math.max(minAllowed, Math.min(maxAllowed, expected));
    let bestScore = Infinity;

    for (const v of valleys) {
      if (v.timeSec < windowStart || v.timeSec > maxAllowed) continue;
      // 距离理论位置越近 + 静音持续越长，得分越优（越小越好）
      const distPenalty = Math.abs(v.timeSec - expected) / Math.max(0.5, searchRadius);
      const silenceBonus = Math.min(0.65, v.silenceDur * 0.85);
      const score = distPenalty - silenceBonus;
      if (score < bestScore) {
        bestScore = score;
        bestTime = v.timeSec;
      }
    }

    // 若窗口内未发现明显静音区间，则退化为寻找窗口内能量最低的局部帧
    if (bestScore === Infinity) {
      const fStart = Math.max(0, Math.floor(windowStart / frameDurationSec));
      const fEnd = Math.min(frameEnergies.length - 1, Math.floor(maxAllowed / frameDurationSec));
      let minE = Infinity;
      let minF = Math.floor(bestTime / frameDurationSec);
      for (let f = fStart; f <= fEnd; f++) {
        if (frameEnergies[f] < minE) {
          minE = frameEnergies[f];
          minF = f;
        }
      }
      bestTime = Math.max(minAllowed, Math.min(maxAllowed, minF * frameDurationSec));
    }

    cuts.push(bestTime);
    prevCut = bestTime;
  }

  const boundaries: Array<{ startSec: number; endSec: number }> = [];
  let segStart = effectiveStart;
  for (const c of cuts) {
    boundaries.push({
      startSec: Number(segStart.toFixed(2)),
      endSec: Number(c.toFixed(2)),
    });
    segStart = c;
  }
  boundaries.push({
    startSec: Number(segStart.toFixed(2)),
    endSec: Number(effectiveEnd.toFixed(2)),
  });

  return boundaries;
}

/** 从单声道 PCM 构建 DecodedLessonAudio（生成归一化波形峰图） */
export function buildDecodedAudioFromPcm(
  mono: Float32Array,
  sampleRate: number
): DecodedLessonAudio {
  const length = mono.length;
  const peakCount = 240;
  const step = Math.max(1, Math.floor(length / peakCount));
  const peaks: number[] = [];
  let globalMax = 0.001;
  for (let p = 0; p < peakCount; p++) {
    let maxVal = 0;
    const s = p * step;
    const e = Math.min(length, s + step);
    for (let i = s; i < e; i++) {
      const v = Math.abs(mono[i]);
      if (v > maxVal) maxVal = v;
    }
    peaks.push(maxVal);
    if (maxVal > globalMax) globalMax = maxVal;
  }

  return {
    mono,
    sampleRate,
    durationSec: length / sampleRate,
    waveformPeaks: peaks.map((v) => Math.max(0.08, v / globalMax)),
  };
}

/** 解码整篇音频文件/Blob 为单声道 PCM 并生成波形预览峰图 */
export async function decodeLessonAudioFile(file: Blob): Promise<DecodedLessonAudio> {
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) {
    throw new Error('当前浏览器不支持 Web Audio API 解码音频');
  }

  const ctx = new Ctx();
  try {
    const arrayBuffer = await file.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const length = audioBuffer.length;
    const mono = new Float32Array(length);
    const channels = audioBuffer.numberOfChannels;

    for (let ch = 0; ch < channels; ch++) {
      const chData = audioBuffer.getChannelData(ch);
      for (let i = 0; i < length; i++) {
        mono[i] += chData[i] / channels;
      }
    }

    return buildDecodedAudioFromPcm(mono, audioBuffer.sampleRate);
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** 将多段云端单句音频 Blob 解码拼接为完整波形工程，并返回每句对应的起止时间 */
export async function decodeAndConcatAudioBlobs(
  blobs: Blob[]
): Promise<{
  decoded: DecodedLessonAudio;
  fullWavBlob: Blob;
  bounds: Array<{ startSec: number; endSec: number }>;
}> {
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) {
    throw new Error('当前浏览器不支持 Web Audio API 解码音频');
  }

  const ctx = new Ctx();
  try {
    let targetSampleRate = 22050;
    const decodedChunks: Float32Array[] = [];

    for (let idx = 0; idx < blobs.length; idx++) {
      const arr = await blobs[idx].arrayBuffer();
      const ab = await ctx.decodeAudioData(arr.slice(0));
      if (idx === 0) targetSampleRate = ab.sampleRate;

      const mono = new Float32Array(ab.length);
      for (let ch = 0; ch < ab.numberOfChannels; ch++) {
        const chData = ab.getChannelData(ch);
        for (let i = 0; i < ab.length; i++) {
          mono[i] += chData[i] / ab.numberOfChannels;
        }
      }

      if (ab.sampleRate === targetSampleRate) {
        decodedChunks.push(mono);
      } else {
        const targetLen = Math.max(1, Math.round((mono.length * targetSampleRate) / ab.sampleRate));
        const resampled = new Float32Array(targetLen);
        const ratio = ab.sampleRate / targetSampleRate;
        for (let i = 0; i < targetLen; i++) {
          const src = i * ratio;
          const lo = Math.floor(src);
          const hi = Math.min(mono.length - 1, lo + 1);
          const frac = src - lo;
          resampled[i] = mono[lo] * (1 - frac) + mono[hi] * frac;
        }
        decodedChunks.push(resampled);
      }
    }

    const totalLen = decodedChunks.reduce((acc, c) => acc + c.length, 0);
    const mergedMono = new Float32Array(totalLen);
    const bounds: Array<{ startSec: number; endSec: number }> = [];
    let offset = 0;
    for (const chunk of decodedChunks) {
      mergedMono.set(chunk, offset);
      const startSec = Number((offset / targetSampleRate).toFixed(2));
      const endSec = Number(((offset + chunk.length) / targetSampleRate).toFixed(2));
      bounds.push({ startSec, endSec });
      offset += chunk.length;
    }

    const decoded = buildDecodedAudioFromPcm(mergedMono, targetSampleRate);
    const fullWavBlob = encodePcmToWav(mergedMono, targetSampleRate);
    return { decoded, fullWavBlob, bounds };
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** 计算短时 RMS 能量帧（每帧 20ms） */
export function extractFrameEnergies(
  mono: Float32Array,
  sampleRate: number,
  frameDurationSec = 0.02
): Float32Array {
  const frameSamples = Math.max(1, Math.round(sampleRate * frameDurationSec));
  const frameCount = Math.ceil(mono.length / frameSamples);
  const energies = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const start = f * frameSamples;
    const end = Math.min(mono.length, start + frameSamples);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      sumSq += mono[i] * mono[i];
    }
    energies[f] = Math.sqrt(sumSq / Math.max(1, end - start));
  }
  return energies;
}

/** 按指定起止秒数从已解码的整篇 PCM 中裁剪出单句 WAV Blob 与试听 URL */
export function sliceSingleSegment(
  decoded: DecodedLessonAudio,
  index: number,
  startSec: number,
  endSec: number
): AudioSliceSegment {
  const safeStart = Math.max(0, Math.min(decoded.durationSec, startSec));
  const safeEnd = Math.max(safeStart + 0.1, Math.min(decoded.durationSec, endSec));
  const sIdx = Math.floor(safeStart * decoded.sampleRate);
  const eIdx = Math.min(decoded.mono.length, Math.ceil(safeEnd * decoded.sampleRate));
  const pcmSlice = decoded.mono.slice(sIdx, eIdx);
  const blob = encodePcmToWav(pcmSlice, decoded.sampleRate);
  const url = URL.createObjectURL(blob);

  return {
    index,
    startSec: Number(safeStart.toFixed(2)),
    endSec: Number(safeEnd.toFixed(2)),
    blob,
    url,
  };
}

export interface RecognizedSentenceSegment {
  en: string;
  startSec: number;
  endSec: number;
}

/**
 * 直接将 Whisper 输出的词级时间戳按自然句末标点（. ! ?）或长静音停顿（>= 1.1s）切分为句子，
 * 确保每句话的文字与起止时间 100% 源自音频本身、严丝合缝，并允许人工增删校准。
 */
export function groupWhisperChunksIntoSentences(
  chunks: WhisperWordChunk[],
  totalDurationSec: number
): RecognizedSentenceSegment[] {
  if (chunks.length === 0) return [];

  const result: RecognizedSentenceSegment[] = [];
  let bufText: string[] = [];
  let segStart: number | null = null;
  let segEnd = 0;

  let prevSentenceEnd = 0;

  const flush = () => {
    const en = bufText
      .join(' ')
      .replace(/\s+([.,!?;:])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim();
    if (en && segStart !== null) {
      // 严格保证相邻句子单调不重叠，防止任何边界串音
      const safeStart = Math.max(prevSentenceEnd, Math.max(0, segStart - 0.05));
      const safeEnd = Math.min(
        totalDurationSec,
        Math.max(safeStart + 0.15, segEnd + 0.08)
      );
      result.push({
        en,
        startSec: Number(safeStart.toFixed(2)),
        endSec: Number(safeEnd.toFixed(2)),
      });
      prevSentenceEnd = safeEnd;
    }
    bufText = [];
    segStart = null;
  };

  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    const word = (c.text ?? '').trim();
    if (!word) continue;

    const start = c.timestamp?.[0] ?? segEnd;
    const rawEnd = c.timestamp?.[1];
    const nextStart = chunks[i + 1]?.timestamp?.[0];
    const end =
      typeof rawEnd === 'number' && rawEnd >= start
        ? rawEnd
        : typeof nextStart === 'number' && nextStart >= start
        ? nextStart
        : Math.min(totalDurationSec, start + 0.35);

    // 若与上一词之间存在 >= 1.15s 长停顿，自然分句
    if (segStart !== null && start - segEnd >= 1.15 && bufText.length > 0) {
      flush();
    }

    if (segStart === null) segStart = start;
    bufText.push(word);
    segEnd = end;

    // 遇到句末标点（排除 Mr./Mrs./Dr. 等常见缩写）则成句
    const isAbbr = /\b(Mr|Mrs|Ms|Dr|Prof|St|No|vs)\.$/.test(word);
    if (/[.!?]["”'’)]*$/.test(word) && !isAbbr) {
      flush();
    }
  }

  flush();
  return result;
}

export interface AlignedSentenceBoundary {
  startSec: number;
  endSec: number;
  /** 本句通过 Whisper 词级对齐的匹配率 (0-100) */
  confidence: number;
}

function simpleWordMatchScore(a: string, b: string): number {
  if (a === b) return 3.0;
  if (!a || !b) return -1.5;
  if (a.length >= 3 && b.length >= 3 && (a.startsWith(b.slice(0, 3)) || b.startsWith(a.slice(0, 3)))) {
    return 1.6;
  }
  return -1.4;
}

/**
 * 基于 Semi-Global 序列动态规划的词级强制对齐算法：
 * - 自动免费跳过音频开头/结尾的多余旁白（如 "Lesson 1, A private conversation. First listen..."）
 * - 将文章每一句精准锁定到该句首词 start ~ 尾词 end 的真实时间戳
 * - 对偶发漏识别的短句按相邻真实锚点平滑插值，确保严格单调、零切词
 */
export function alignSentencesWithWhisperWords(
  sentences: string[],
  whisperChunks: WhisperWordChunk[],
  totalDurationSec: number
): AlignedSentenceBoundary[] {
  const nSent = sentences.length;
  if (nSent === 0) return [];

  // 1. 展平目标文章词序列，并记录每个词所属的句号
  const targetTokens: Array<{ word: string; sentIdx: number }> = [];
  const sentWordCounts: number[] = [];
  sentences.forEach((s, sentIdx) => {
    const words = normalizeWords(s);
    sentWordCounts.push(words.length);
    words.forEach((w) => targetTokens.push({ word: w, sentIdx }));
  });

  // 2. 规范化 Whisper 输出的词级时间戳
  const asrTokens: Array<{ word: string; start: number; end: number }> = [];
  for (let idx = 0; idx < whisperChunks.length; idx++) {
    const chunk = whisperChunks[idx];
    const start = chunk.timestamp?.[0] ?? 0;
    const rawEnd = chunk.timestamp?.[1];
    const fallbackEnd =
      whisperChunks[idx + 1]?.timestamp?.[0] ?? Math.min(totalDurationSec, start + 0.35);
    const end = typeof rawEnd === 'number' && rawEnd >= start ? rawEnd : Math.max(start, fallbackEnd);

    const words = normalizeWords(chunk.text ?? '');
    if (words.length === 0) continue;
    const durPerWord = (end - start) / words.length;
    words.forEach((w, wIdx) => {
      asrTokens.push({
        word: w,
        start: start + wIdx * durPerWord,
        end: start + (wIdx + 1) * durPerWord,
      });
    });
  }

  if (targetTokens.length === 0 || asrTokens.length === 0) {
    const step = totalDurationSec / nSent;
    return sentences.map((_, i) => ({
      startSec: Number((i * step).toFixed(2)),
      endSec: Number(((i + 1) * step).toFixed(2)),
      confidence: 0,
    }));
  }

  // 3. Semi-Global DP：跳过 asrTokens 开头任意多余旁白零惩罚（dp[0][j] = 0），跳过结尾零惩罚
  const m = targetTokens.length;
  const n = asrTokens.length;
  const dp: Float32Array[] = Array.from({ length: m + 1 }, () => new Float32Array(n + 1));
  const trace: Uint8Array[] = Array.from({ length: m + 1 }, () => new Uint8Array(n + 1));
  // 1 = diag (match/mismatch), 2 = up (skip target word), 3 = left (skip asr word)

  const GAP_TARGET = -1.2;
  const GAP_ASR = -0.8;

  for (let i = 1; i <= m; i++) {
    dp[i][0] = i * GAP_TARGET;
    trace[i][0] = 2;
  }
  for (let j = 0; j <= n; j++) {
    dp[0][j] = 0; // 免费跳过开头任意旁白
  }

  for (let i = 1; i <= m; i++) {
    const tWord = targetTokens[i - 1].word;
    const row = dp[i];
    const prevRow = dp[i - 1];
    const tRow = trace[i];
    for (let j = 1; j <= n; j++) {
      const diag = prevRow[j - 1] + simpleWordMatchScore(tWord, asrTokens[j - 1].word);
      const up = prevRow[j] + GAP_TARGET;
      const left = row[j - 1] + GAP_ASR;

      if (diag >= up && diag >= left) {
        row[j] = diag;
        tRow[j] = 1;
      } else if (up >= left) {
        row[j] = up;
        tRow[j] = 2;
      } else {
        row[j] = left;
        tRow[j] = 3;
      }
    }
  }

  // 在最后一行找最高分列（允许免费跳过音频末尾的多余尾声）
  let bestJ = n;
  let bestScore = -Infinity;
  for (let j = 1; j <= n; j++) {
    if (dp[m][j] > bestScore) {
      bestScore = dp[m][j];
      bestJ = j;
    }
  }

  // 4. 回溯每个目标词匹配到的 ASR 词索引
  const sentMatches: Array<Array<{ start: number; end: number }>> = Array.from(
    { length: nSent },
    () => []
  );

  let i = m;
  let j = bestJ;
  while (i > 0 && j > 0) {
    const dir = trace[i][j];
    if (dir === 1) {
      const score = simpleWordMatchScore(targetTokens[i - 1].word, asrTokens[j - 1].word);
      if (score > 0) {
        sentMatches[targetTokens[i - 1].sentIdx].push({
          start: asrTokens[j - 1].start,
          end: asrTokens[j - 1].end,
        });
      }
      i--;
      j--;
    } else if (dir === 2) {
      i--;
    } else {
      j--;
    }
  }

  // 5. 根据每句匹配到的首尾词时间计算边界，并对未匹配句做平滑插值
  const rawBounds: Array<{ startSec: number | null; endSec: number | null; confidence: number }> =
    sentMatches.map((matches, sIdx) => {
      const totalW = Math.max(1, sentWordCounts[sIdx]);
      if (matches.length === 0) {
        return { startSec: null, endSec: null, confidence: 0 };
      }
      let minStart = Infinity;
      let maxEnd = -Infinity;
      for (const item of matches) {
        if (item.start < minStart) minStart = item.start;
        if (item.end > maxEnd) maxEnd = item.end;
      }
      return {
        startSec: Math.max(0, minStart - 0.06),
        endSec: Math.min(totalDurationSec, maxEnd + 0.1),
        confidence: Math.min(100, Math.round((matches.length / totalW) * 100)),
      };
    });

  // 填补缺失边界并保证单调不重叠
  const finalBounds: AlignedSentenceBoundary[] = [];
  for (let s = 0; s < nSent; s++) {
    let start = rawBounds[s].startSec;
    let end = rawBounds[s].endSec;

    if (start === null || end === null) {
      const prevEnd = s > 0 ? finalBounds[s - 1].endSec : 0;
      let nextKnownStart = totalDurationSec;
      let gapCount = 1;
      for (let k = s + 1; k < nSent; k++) {
        if (rawBounds[k].startSec !== null) {
          nextKnownStart = rawBounds[k].startSec!;
          break;
        }
        gapCount++;
      }
      const sliceDur = Math.max(0.3, (nextKnownStart - prevEnd) / gapCount);
      start = prevEnd;
      end = Math.min(totalDurationSec, prevEnd + sliceDur);
    }

    // 消除与上一句的轻微重叠（取中点作为自然分界）
    if (s > 0 && start < finalBounds[s - 1].endSec) {
      const mid = (start + finalBounds[s - 1].endSec) / 2;
      finalBounds[s - 1].endSec = Number(mid.toFixed(2));
      start = mid;
    }

    if (end <= start + 0.12) {
      end = Math.min(totalDurationSec, start + 0.3);
    }

    finalBounds.push({
      startSec: Number(start.toFixed(2)),
      endSec: Number(end.toFixed(2)),
      confidence: rawBounds[s].confidence,
    });
  }

  return finalBounds;
}

/**
 * 纯静音谷自由自动断句（无需预先提供课文或下载 AI 模型）：
 * 根据 20ms RMS 能量自适应底噪，按静音停顿长度自动切分句子起止时间
 */
export function autoSegmentBySilence(
  mono: Float32Array,
  sampleRate: number,
  totalDurationSec: number,
  options?: {
    minSilenceSec?: number;
    minSegmentSec?: number;
    maxSegmentSec?: number;
  }
): Array<{ startSec: number; endSec: number }> {
  if (mono.length === 0 || totalDurationSec <= 0.2) return [];

  const frameSec = 0.02;
  const energies = extractFrameEnergies(mono, sampleRate, frameSec);
  const frameCount = energies.length;
  if (frameCount === 0) return [];

  const minSilenceSec = options?.minSilenceSec ?? 0.48;
  const minSegmentSec = options?.minSegmentSec ?? 0.85;
  const maxSegmentSec = options?.maxSegmentSec ?? 18;

  const sorted = Array.from(energies).sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(sorted.length * 0.15)] ?? 0;
  const speechLevel = sorted[Math.floor(sorted.length * 0.85)] ?? 0.05;
  const silenceThresh = Math.min(
    Math.max(speechLevel * 0.25, 0.004),
    Math.max(noiseFloor * 2.2, speechLevel * 0.09, 0.004)
  );

  let firstSpeech = 0;
  while (firstSpeech < frameCount - 1 && energies[firstSpeech] <= silenceThresh) {
    firstSpeech++;
  }
  let lastSpeech = frameCount - 1;
  while (lastSpeech > firstSpeech && energies[lastSpeech] <= silenceThresh) {
    lastSpeech--;
  }

  const effectiveStart = Math.max(0, (firstSpeech - 3) * frameSec);
  const effectiveEnd = Math.min(totalDurationSec, (lastSpeech + 4) * frameSec);
  if (effectiveEnd - effectiveStart <= minSegmentSec) {
    return [
      {
        startSec: Number(effectiveStart.toFixed(2)),
        endSec: Number(effectiveEnd.toFixed(2)),
      },
    ];
  }

  interface SilenceGap {
    midSec: number;
    durationSec: number;
  }
  const gaps: SilenceGap[] = [];
  let inSil = false;
  let silStart = firstSpeech;
  for (let f = firstSpeech + 1; f <= lastSpeech; f++) {
    const quiet = energies[f] <= silenceThresh;
    if (quiet && !inSil) {
      inSil = true;
      silStart = f;
    } else if (!quiet && inSil) {
      inSil = false;
      const dur = (f - silStart) * frameSec;
      if (dur >= minSilenceSec * 0.55) {
        const mid = ((silStart + f) / 2) * frameSec;
        gaps.push({ midSec: mid, durationSec: dur });
      }
    }
  }

  const cutPoints: number[] = [effectiveStart];
  let cursor = effectiveStart;

  while (effectiveEnd - cursor > maxSegmentSec || gaps.some((g) => g.midSec >= cursor + minSegmentSec && g.midSec <= effectiveEnd - minSegmentSec && g.durationSec >= minSilenceSec)) {
    const normalCuts = gaps.filter(
      (g) =>
        g.midSec >= cursor + minSegmentSec &&
        g.midSec <= Math.min(effectiveEnd - minSegmentSec, cursor + maxSegmentSec) &&
        g.durationSec >= minSilenceSec
    );

    if (normalCuts.length > 0) {
      const nextCut = normalCuts[0].midSec;
      cutPoints.push(nextCut);
      cursor = nextCut;
      continue;
    }

    // 超长段兜底：在 [cursor + minSegmentSec, cursor + maxSegmentSec] 内找最长短停顿
    if (effectiveEnd - cursor > maxSegmentSec) {
      const fallbackPool = gaps
        .filter((g) => g.midSec >= cursor + 3 && g.midSec <= cursor + maxSegmentSec)
        .sort((a, b) => b.durationSec - a.durationSec);
      const nextCut =
        fallbackPool.length > 0
          ? fallbackPool[0].midSec
          : Math.min(effectiveEnd - minSegmentSec, cursor + maxSegmentSec * 0.8);
      if (nextCut <= cursor + 0.5) break;
      cutPoints.push(nextCut);
      cursor = nextCut;
    } else {
      break;
    }
  }
  cutPoints.push(effectiveEnd);

  const segments: Array<{ startSec: number; endSec: number }> = [];
  for (let i = 0; i < cutPoints.length - 1; i++) {
    const s = Number(cutPoints[i].toFixed(2));
    const e = Number(cutPoints[i + 1].toFixed(2));
    if (e - s >= 0.2) {
      segments.push({ startSec: s, endSec: e });
    }
  }
  return segments;
}
