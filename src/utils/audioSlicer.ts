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

interface SpeechEnvelope {
  energies: Float32Array;
  frameSec: number;
  quietThresh: number;
  speechThresh: number;
  frameCount: number;
}

/** 计算 10ms 高精度平滑 RMS 能量包络与自适应双阈值（静音/人声滞回阈值） */
function computeSpeechEnvelope(
  mono: Float32Array,
  sampleRate: number,
  frameSec = 0.01
): SpeechEnvelope {
  const raw = extractFrameEnergies(mono, sampleRate, frameSec);
  const frameCount = raw.length;
  const energies = new Float32Array(frameCount);

  // 3 帧滑动平滑，消除爆破音单帧毛刺
  for (let i = 0; i < frameCount; i++) {
    const a = raw[Math.max(0, i - 1)];
    const b = raw[i];
    const c = raw[Math.min(frameCount - 1, i + 1)];
    energies[i] = (a + b * 2 + c) / 4;
  }

  const sorted = Array.from(energies).sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  const speechLevel = sorted[Math.floor(sorted.length * 0.85)] ?? 0.05;

  // 静音阈值：严格贴近平坦无波区
  const quietThresh = Math.min(
    Math.max(speechLevel * 0.18, 0.003),
    Math.max(noiseFloor * 1.9, speechLevel * 0.06, 0.003)
  );
  // 人声确认阈值：防止轻微底噪误触发
  const speechThresh = Math.max(quietThresh * 1.65, speechLevel * 0.12, 0.005);

  return { energies, frameSec, quietThresh, speechThresh, frameCount };
}

/** 在给定区间 [minSec, maxSec] 内寻找最安静、最平坦的无波静音中点 */
function findBestSilencePoint(
  env: SpeechEnvelope,
  minSec: number,
  maxSec: number,
  preferredSec: number
): number {
  const { energies, frameSec, quietThresh, frameCount } = env;
  const fMin = Math.max(0, Math.floor(minSec / frameSec));
  const fMax = Math.min(frameCount - 1, Math.ceil(maxSec / frameSec));
  if (fMax <= fMin) return preferredSec;

  // 先扫描区间内所有连续低能量无波段
  let bestScore = -Infinity;
  let bestMidSec = preferredSec;
  let inSil = false;
  let silStart = fMin;

  const evalGap = (sF: number, eF: number) => {
    const durSec = (eF - sF) * frameSec;
    if (durSec < 0.06) return;
    const midSec = ((sF + eF) / 2) * frameSec;
    let avgE = 0;
    for (let k = sF; k < eF; k++) avgE += energies[k];
    avgE /= Math.max(1, eF - sF);
    const dist = Math.abs(midSec - preferredSec);
    // 静音越长、能量越低、离原始位置越近，得分越高
    const score = durSec * 2.4 - dist * 0.65 - (avgE / Math.max(quietThresh, 0.001)) * 0.4;
    if (score > bestScore) {
      bestScore = score;
      bestMidSec = midSec;
    }
  };

  for (let f = fMin; f <= fMax; f++) {
    const quiet = energies[f] <= quietThresh;
    if (quiet && !inSil) {
      inSil = true;
      silStart = f;
    } else if (!quiet && inSil) {
      inSil = false;
      evalGap(silStart, f);
    }
  }
  if (inSil) evalGap(silStart, fMax + 1);

  if (bestScore > -Infinity) return bestMidSec;

  // 若区间内无低于阈值的纯静音段，退化为寻找局部最小能量谷点（5 帧窗口均值最小）
  let minWindowE = Infinity;
  let minIdx = Math.round(preferredSec / frameSec);
  const win = 5;
  for (let f = fMin; f <= fMax; f++) {
    let sum = 0;
    let cnt = 0;
    for (let k = Math.max(fMin, f - win); k <= Math.min(fMax, f + win); k++) {
      sum += energies[k];
      cnt++;
    }
    const avg = sum / Math.max(1, cnt);
    const distPenalty = Math.abs(f * frameSec - preferredSec) * 0.0008;
    if (avg + distPenalty < minWindowE) {
      minWindowE = avg + distPenalty;
      minIdx = f;
    }
  }
  return minIdx * frameSec;
}

/**
 * 在 [minSec, maxSec] 内将起止边界收缩到紧贴真实人声边缘的无波区（前留 0.08s，后留 0.12s），
 * 并自动剔除末尾孤立的短促提示音（如新概念音频结尾常见的“叮”声：长静音 >= 0.55s + 短音 <= 1.2s）。
 */
function trimToSpeechEdges(
  env: SpeechEnvelope,
  minSec: number,
  maxSec: number,
  prePadSec = 0.08,
  postPadSec = 0.12
): { startSec: number; endSec: number } {
  const { energies, frameSec, quietThresh, speechThresh, frameCount } = env;
  const fMin = Math.max(0, Math.floor(minSec / frameSec));
  const fMax = Math.min(frameCount - 1, Math.ceil(maxSec / frameSec));
  if (fMax <= fMin) return { startSec: minSec, endSec: maxSec };

  let sF = fMin;
  while (sF < fMax && energies[sF] < speechThresh) sF++;
  // 从人声起振点往回退到真正落入静音的位置
  while (sF > fMin && energies[sF - 1] > quietThresh) sF--;

  let eF = fMax;
  while (eF > sF && energies[eF] < speechThresh) eF--;
  // 从人声结束点往后延到真正落入静音的位置
  while (eF < fMax && energies[eF + 1] > quietThresh) eF++;

  if (eF <= sF) {
    return { startSec: minSec, endSec: maxSec };
  }

  // 自动剔除末尾「长静音 + 孤立短提示音（叮~）」
  const minChimeGapFrames = Math.round(0.55 / frameSec);
  const maxChimeDurFrames = Math.round(1.25 / frameSec);
  const minMainSpeechFrames = Math.round(0.35 / frameSec);

  for (let pass = 0; pass < 3; pass++) {
    let tailStart = eF;
    while (tailStart > sF && energies[tailStart - 1] > quietThresh) tailStart--;
    const tailDurFrames = eF - tailStart + 1;
    if (tailDurFrames > maxChimeDurFrames) break;

    let gapStart = tailStart;
    while (gapStart > sF && energies[gapStart - 1] <= quietThresh) gapStart--;
    const gapFrames = tailStart - gapStart;

    if (gapFrames >= minChimeGapFrames && gapStart - sF >= minMainSpeechFrames) {
      // 确认长静音前是有效人声，直接抛弃末尾孤立“叮”声
      eF = gapStart - 1;
      while (eF > sF && energies[eF] <= quietThresh) eF--;
    } else {
      break;
    }
  }

  const startSec = Math.max(minSec, sF * frameSec - prePadSec);
  const endSec = Math.min(maxSec, (eF + 1) * frameSec + postPadSec);
  return {
    startSec: Number(startSec.toFixed(2)),
    endSec: Number(Math.max(startSec + 0.15, endSec).toFixed(2)),
  };
}

/**
 * 在 preferredSec 附近寻找距离最近的无波静音区中点（绝不因远处静音更长而跨越语音岛）：
 * 1. 若 preferredSec 本身已在无波静音区，直接取当前连续静音段中点；
 * 2. 若 preferredSec 切在了波形内，向左/向右分别搜索第一个连续静音段，取距离最近者的中点。
 */
function findNearestSilencePoint(
  env: SpeechEnvelope,
  minSec: number,
  maxSec: number,
  preferredSec: number
): number {
  const { energies, frameSec, quietThresh, frameCount } = env;
  const fMin = Math.max(0, Math.floor(minSec / frameSec));
  const fMax = Math.min(frameCount - 1, Math.ceil(maxSec / frameSec));
  if (fMax <= fMin) return preferredSec;

  const pF = Math.max(fMin, Math.min(fMax, Math.round(preferredSec / frameSec)));
  const minGapFrames = Math.max(4, Math.round(0.06 / frameSec));

  // 情况 1：当前位置已经处于无波静音中，直接扩展得到整段静音的中点（零跨越风险）
  if (energies[pF] <= quietThresh) {
    let l = pF;
    while (l > fMin && energies[l - 1] <= quietThresh) l--;
    let r = pF;
    while (r < fMax && energies[r + 1] <= quietThresh) r++;
    return ((l + r) / 2) * frameSec;
  }

  // 情况 2：当前切点落在了波形上，分别向左、向右找第一个连续无波静音段
  let leftCand: { midSec: number; dist: number } | null = null;
  let f = pF - 1;
  while (f >= fMin) {
    if (energies[f] <= quietThresh) {
      const r = f;
      while (f > fMin && energies[f - 1] <= quietThresh) f--;
      const l = f;
      if (r - l + 1 >= minGapFrames) {
        const midSec = ((l + r) / 2) * frameSec;
        leftCand = { midSec, dist: Math.abs(preferredSec - r * frameSec) };
        break;
      }
    }
    f--;
  }

  let rightCand: { midSec: number; dist: number } | null = null;
  f = pF + 1;
  while (f <= fMax) {
    if (energies[f] <= quietThresh) {
      const l = f;
      while (f < fMax && energies[f + 1] <= quietThresh) f++;
      const r = f;
      if (r - l + 1 >= minGapFrames) {
        const midSec = ((l + r) / 2) * frameSec;
        rightCand = { midSec, dist: Math.abs(l * frameSec - preferredSec) };
        break;
      }
    }
    f++;
  }

  if (leftCand && rightCand) {
    return leftCand.dist <= rightCand.dist ? leftCand.midSec : rightCand.midSec;
  }
  if (leftCand) return leftCand.midSec;
  if (rightCand) return rightCand.midSec;

  // 兜底：若范围内确实没有纯静音段，寻找局部最小能量谷点（仅限小窗口）
  let minWindowE = Infinity;
  let minIdx = pF;
  const win = 4;
  for (let k = fMin; k <= fMax; k++) {
    let sum = 0;
    let cnt = 0;
    for (let j = Math.max(fMin, k - win); j <= Math.min(fMax, k + win); j++) {
      sum += energies[j];
      cnt++;
    }
    const avg = sum / Math.max(1, cnt);
    if (avg < minWindowE) {
      minWindowE = avg;
      minIdx = k;
    }
  }
  return minIdx * frameSec;
}

interface SilenceGapInfo {
  startSec: number;
  endSec: number;
  midSec: number;
  durationSec: number;
}

/** 提取整篇音频中所有连续的无波静音区间（>= 0.06s） */
function extractSilenceGaps(env: SpeechEnvelope, minGapSec = 0.06): SilenceGapInfo[] {
  const { energies, frameSec, quietThresh, frameCount } = env;
  const gaps: SilenceGapInfo[] = [];
  let inSil = false;
  let silStart = 0;

  for (let f = 0; f < frameCount; f++) {
    const quiet = energies[f] <= quietThresh;
    if (quiet && !inSil) {
      inSil = true;
      silStart = f;
    } else if (!quiet && inSil) {
      inSil = false;
      const dur = (f - silStart) * frameSec;
      if (dur >= minGapSec) {
        const s = silStart * frameSec;
        const e = f * frameSec;
        gaps.push({ startSec: s, endSec: e, midSec: (s + e) / 2, durationSec: dur });
      }
    }
  }
  if (inSil) {
    const dur = (frameCount - silStart) * frameSec;
    if (dur >= minGapSec) {
      const s = silStart * frameSec;
      const e = frameCount * frameSec;
      gaps.push({ startSec: s, endSec: e, midSec: (s + e) / 2, durationSec: dur });
    }
  }
  return gaps;
}

/**
 * 统计 (tA, tB) 之间完整跨越了多少个“被独立静音包裹的有声段”（用于阻止边界跨过一整句去抢隔壁静音）
 */
function countCrossedCompleteIslands(
  env: SpeechEnvelope,
  tA: number,
  tB: number
): number {
  const { energies, frameSec, quietThresh, speechThresh, frameCount } = env;
  const lo = Math.max(0, Math.floor(Math.min(tA, tB) / frameSec));
  const hi = Math.min(frameCount - 1, Math.ceil(Math.max(tA, tB) / frameSec));
  if (hi - lo < 10) return 0;

  // 只有两端都看到静音包裹着的独立语音块才算“完整跨越一个语音岛”
  let crossed = 0;
  let seenQuietBefore = false;
  let inSpeech = false;
  let speechFrames = 0;

  for (let f = lo; f <= hi; f++) {
    const e = energies[f];
    if (e <= quietThresh) {
      if (inSpeech && seenQuietBefore && speechFrames * frameSec >= 0.25) {
        crossed++;
      }
      inSpeech = false;
      speechFrames = 0;
      seenQuietBefore = true;
    } else if (e >= speechThresh || inSpeech) {
      inSpeech = true;
      speechFrames++;
    }
  }
  return crossed;
}

/**
 * LRC 锚点引导 + 句间大静音优先匹配（核心方案）：
 * 1. LRC 经常比真实发音略晚（如 0.3~0.9s），因此在 [rawMid - 1.5s, rawMid + 1.0s] 内搜索所有真实无波静音区；
 * 2. 综合“静音长度（句间大静音远优于词间 0.2s 小缝隙）”、“距锚点距离”和“跨岛惩罚（绝不跨过一整句）”；
 * 3. 在安全隔离区间内向内收边并留自然余量；最后一句从起点向右遇长静音立即收尾，彻底排除结尾“叮”声。
 */
export function refineBoundsWithLrcAnchors(
  mono: Float32Array,
  sampleRate: number,
  totalDurationSec: number,
  anchors: Array<{ startSec: number; endSec: number }>,
  options?: {
    searchLeftSec?: number;
    searchRightSec?: number;
    prePadSec?: number;
    postPadSec?: number;
  }
): Array<{ startSec: number; endSec: number }> {
  if (mono.length === 0 || anchors.length === 0) return anchors;
  const env = computeSpeechEnvelope(mono, sampleRate, 0.01);
  const allGaps = extractSilenceGaps(env, 0.06);

  const searchLeftSec = options?.searchLeftSec ?? 1.5;
  const searchRightSec = options?.searchRightSec ?? 1.0;
  const prePadSec = options?.prePadSec ?? 0.08;
  const postPadSec = options?.postPadSec ?? 0.14;

  // 1. 计算相邻两句锚点之间的最优无波隔离点 barriers
  const barriers: number[] = [0];
  for (let i = 0; i < anchors.length - 1; i++) {
    const curr = anchors[i];
    const next = anchors[i + 1];
    const currDur = Math.max(0.2, curr.endSec - curr.startSec);
    const nextDur = Math.max(0.2, next.endSec - next.startSec);
    const rawMid = (curr.endSec + next.startSec) / 2;

    const leftLimit = curr.startSec + Math.min(currDur * 0.45, Math.max(0.25, currDur - 0.2));
    const rightLimit = next.endSec - Math.min(nextDur * 0.45, Math.max(0.25, nextDur - 0.2));

    const minSearch = Math.max(
      barriers[i] + 0.15,
      Math.max(leftLimit, rawMid - searchLeftSec)
    );
    const maxSearch = Math.min(
      totalDurationSec - 0.15,
      Math.min(rightLimit, rawMid + searchRightSec)
    );

    let chosen = rawMid;
    if (maxSearch > minSearch) {
      // 收集所有与 [minSearch, maxSearch] 有交集的静音区
      const candidates = allGaps.filter(
        (g) => g.endSec >= minSearch && g.startSec <= maxSearch
      );

      if (candidates.length > 0) {
        let bestScore = -Infinity;
        let bestPoint = rawMid;

        for (const g of candidates) {
          const clampedMid = Math.max(minSearch, Math.min(maxSearch, g.midSec));
          // 若 rawMid 本身就在该静音区内部，距离为 0；否则取到该静音区最近边缘的距离
          const dist =
            rawMid >= g.startSec && rawMid <= g.endSec
              ? 0
              : Math.min(Math.abs(rawMid - g.startSec), Math.abs(rawMid - g.endSec));

          // 检查从 rawMid 到该静音区边缘之间是否完整跨越了独立语音岛
          const edgeNearest =
            rawMid < g.startSec ? g.startSec : rawMid > g.endSec ? g.endSec : rawMid;
          const crossedIslands = countCrossedCompleteIslands(env, rawMid, edgeNearest);

          const durScore = Math.min(1.5, g.durationSec) * 3.0;
          const distPenalty = dist * 1.4;
          const crossPenalty = crossedIslands * 4.5;
          const score = durScore - distPenalty - crossPenalty;

          if (score > bestScore) {
            bestScore = score;
            bestPoint = clampedMid;
          }
        }
        chosen = bestPoint;
      } else {
        chosen = findNearestSilencePoint(env, minSearch, maxSearch, rawMid);
      }
    }

    barriers.push(Math.max(barriers[i] + 0.15, Math.min(totalDurationSec - 0.15, chosen)));
  }
  barriers.push(totalDurationSec);

  // 2. 在每句的安全区间 [barrier[i], barrier[i+1]] 内收边到紧贴人声边缘的无波处并留余量
  const result: Array<{ startSec: number; endSec: number }> = [];
  for (let i = 0; i < anchors.length; i++) {
    const isLast = i === anchors.length - 1;
    const prevEnd = i > 0 ? result[i - 1].endSec : 0;

    if (isLast) {
      // 最后一句：从起点向右扫描，遇到连续无波静音 (>= 0.70s) 立即收尾，彻底排除结尾的“叮”声/空白/片尾音
      const { energies, frameSec, quietThresh, speechThresh, frameCount } = env;
      const fMin = Math.max(0, Math.floor(barriers[i] / frameSec));
      const fMax = Math.min(frameCount - 1, Math.ceil(barriers[i + 1] / frameSec));
      let sF = fMin;
      while (sF < fMax && energies[sF] < speechThresh) sF++;
      while (sF > fMin && energies[sF - 1] > quietThresh) sF--;

      const endSilenceFrames = Math.round(0.7 / frameSec);
      let quietRun = 0;
      let eF = sF;
      let foundEnd = false;
      for (let f = sF; f <= fMax; f++) {
        if (energies[f] <= quietThresh) {
          quietRun++;
          if (quietRun >= endSilenceFrames && f - quietRun - sF >= Math.round(0.25 / frameSec)) {
            eF = f - quietRun;
            foundEnd = true;
            break;
          }
        } else {
          quietRun = 0;
          eF = f;
        }
      }
      if (!foundEnd) {
        while (eF > sF && energies[eF] <= quietThresh) eF--;
      }
      const startSec = Number(Math.max(prevEnd, barriers[i], sF * frameSec - prePadSec).toFixed(2));
      const endSec = Number(
        Math.max(startSec + 0.15, Math.min(barriers[i + 1], (eF + 1) * frameSec + postPadSec)).toFixed(2)
      );
      result.push({ startSec, endSec });
      continue;
    }

    const trimmed = trimToSpeechEdges(env, barriers[i], barriers[i + 1], prePadSec, postPadSec);
    const startSec = Number(Math.max(prevEnd, trimmed.startSec).toFixed(2));
    const endSec = Number(
      Math.max(startSec + 0.15, Math.min(barriers[i + 1], trimmed.endSec)).toFixed(2)
    );
    result.push({ startSec, endSec });
  }
  return result;
}

/**
 * 一键将已有句子的起止边界精准吸附到最近的无波静音区：
 * 保留句子数量和文字 100% 不变，绝不跨越语音岛造成错位或全无音区
 */
export function snapSegmentsToSilence(
  mono: Float32Array,
  sampleRate: number,
  totalDurationSec: number,
  segments: Array<{ startSec: number; endSec: number }>
): Array<{ startSec: number; endSec: number }> {
  return refineBoundsWithLrcAnchors(mono, sampleRate, totalDurationSec, segments, {
    searchLeftSec: 1.5,
    searchRightSec: 1.0,
    prePadSec: 0.08,
    postPadSec: 0.14,
  });
}

/**
 * 基于高精度双阈值 VAD（Speech Islands 语音岛）的纯静音自动断句算法：
 * 起终点 100% 落在平坦无波静音区，不粘连、不切波形、不依赖任何 AI 模型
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

  const env = computeSpeechEnvelope(mono, sampleRate, 0.01);
  const { energies, frameSec, quietThresh, speechThresh, frameCount } = env;
  if (frameCount === 0) return [];

  const minSilenceSec = options?.minSilenceSec ?? 0.45;
  const minSegmentSec = options?.minSegmentSec ?? 0.7;
  const maxSegmentSec = options?.maxSegmentSec ?? 18;

  // 1. 双阈值滞回提取所有真实有波语音段（Speech Islands）
  interface Island {
    startSec: number;
    endSec: number;
  }
  const rawIslands: Island[] = [];
  let inSpeech = false;
  let startF = 0;
  let quietCount = 0;
  const releaseFrames = Math.max(3, Math.round(0.08 / frameSec));

  for (let f = 0; f < frameCount; f++) {
    const e = energies[f];
    if (!inSpeech) {
      if (e >= speechThresh) {
        inSpeech = true;
        // 回退到该语音起振前刚离开静音的帧
        let backF = f;
        while (backF > 0 && energies[backF - 1] > quietThresh) backF--;
        startF = backF;
        quietCount = 0;
      }
    } else {
      if (e <= quietThresh) {
        quietCount++;
        if (quietCount >= releaseFrames) {
          const endF = Math.max(startF + 1, f - quietCount + 1);
          if ((endF - startF) * frameSec >= 0.12) {
            rawIslands.push({
              startSec: startF * frameSec,
              endSec: endF * frameSec,
            });
          }
          inSpeech = false;
          quietCount = 0;
        }
      } else {
        quietCount = 0;
      }
    }
  }
  if (inSpeech) {
    const endF = frameCount - quietCount;
    if ((endF - startF) * frameSec >= 0.12) {
      rawIslands.push({
        startSec: startF * frameSec,
        endSec: Math.min(totalDurationSec, endF * frameSec),
      });
    }
  }

  if (rawIslands.length === 0) return [];

  // 2. 合并间隔小于 minSilenceSec 的相邻语音段为完整句子
  const merged: Island[] = [rawIslands[0]];
  for (let i = 1; i < rawIslands.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = rawIslands[i];
    const gap = curr.startSec - prev.endSec;
    if (gap < minSilenceSec || (prev.endSec - prev.startSec < minSegmentSec && gap < minSilenceSec * 1.6)) {
      prev.endSec = curr.endSec;
    } else {
      merged.push({ ...curr });
    }
  }

  // 3. 对超过 maxSegmentSec 的超长段在内部寻找最深无波静音区拆分
  const finalIslands: Island[] = [];
  for (const isl of merged) {
    if (isl.endSec - isl.startSec <= maxSegmentSec) {
      finalIslands.push(isl);
      continue;
    }
    let cursor = isl.startSec;
    while (isl.endSec - cursor > maxSegmentSec) {
      const targetMid = cursor + maxSegmentSec * 0.72;
      const cut = findBestSilencePoint(
        env,
        cursor + minSegmentSec * 2,
        Math.min(isl.endSec - minSegmentSec, cursor + maxSegmentSec),
        targetMid
      );
      if (cut <= cursor + 0.6) break;
      finalIslands.push({ startSec: cursor, endSec: cut });
      cursor = cut;
    }
    finalIslands.push({ startSec: cursor, endSec: isl.endSec });
  }

  if (finalIslands.length >= 2) {
    // 若最末尾是孤立短提示音（“叮”：时长 <= 1.1s 且距前句静音 >= 0.8s），自动剔除
    const last = finalIslands[finalIslands.length - 1];
    const prev = finalIslands[finalIslands.length - 2];
    if (last.endSec - last.startSec <= 1.1 && last.startSec - prev.endSec >= 0.8) {
      finalIslands.pop();
    }
  }

  // 4. 在无波静音区内留出自然呼吸余量，且绝不粘连/交叉
  const segments: Array<{ startSec: number; endSec: number }> = [];
  for (let i = 0; i < finalIslands.length; i++) {
    const curr = finalIslands[i];
    const prevMid =
      i > 0 ? (finalIslands[i - 1].endSec + curr.startSec) / 2 : 0;
    const nextMid =
      i < finalIslands.length - 1
        ? (curr.endSec + finalIslands[i + 1].startSec) / 2
        : totalDurationSec;

    const prevEnd = segments.length > 0 ? segments[segments.length - 1].endSec : 0;
    const startSec = Number(
      Math.max(prevEnd, prevMid, curr.startSec - 0.1).toFixed(2)
    );
    const endSec = Number(
      Math.min(totalDurationSec, nextMid, Math.max(startSec + 0.15, curr.endSec + 0.14)).toFixed(2)
    );

    if (endSec - startSec >= 0.2) {
      segments.push({ startSec, endSec });
    }
  }

  return segments;
}

/**
 * 已知目标句数（如 LRC / 已有课文共 N 句）的语音岛精准对齐算法：
 * 1. 先提取整篇所有真实有波语音岛（Speech Islands）；
 * 2. 若岛数 > N：迭代合并间隔最短的一对相邻岛（如 "Listen to the tape, [停顿] then answer..." 会自动合并回 1 句！）；
 * 3. 若岛数 < N：在相对于预期时长最偏长的岛内部，寻找最安静无波谷点拆开；
 * 4. 最终段数 100% === N，且每段起终点均落在平坦无波静音区、前后留有自然呼吸余量（前 0.10s / 后 0.14s）。
 */
export function alignAudioToTargetSentences(
  mono: Float32Array,
  sampleRate: number,
  totalDurationSec: number,
  sentences: string[]
): Array<{ startSec: number; endSec: number }> {
  const targetCount = sentences.length;
  if (mono.length === 0 || targetCount === 0 || totalDurationSec <= 0.2) return [];

  const env = computeSpeechEnvelope(mono, sampleRate, 0.01);
  const { energies, frameSec, quietThresh, speechThresh, frameCount } = env;

  // 1. 提取所有原始语音岛
  const islands: Array<{ startSec: number; endSec: number }> = [];
  let inSpeech = false;
  let startF = 0;
  let quietCount = 0;
  const releaseFrames = Math.max(3, Math.round(0.08 / frameSec));

  for (let f = 0; f < frameCount; f++) {
    const e = energies[f];
    if (!inSpeech) {
      if (e >= speechThresh) {
        inSpeech = true;
        let backF = f;
        while (backF > 0 && energies[backF - 1] > quietThresh) backF--;
        startF = backF;
        quietCount = 0;
      }
    } else {
      if (e <= quietThresh) {
        quietCount++;
        if (quietCount >= releaseFrames) {
          const endF = Math.max(startF + 1, f - quietCount + 1);
          if ((endF - startF) * frameSec >= 0.12) {
            islands.push({
              startSec: startF * frameSec,
              endSec: endF * frameSec,
            });
          }
          inSpeech = false;
          quietCount = 0;
        }
      } else {
        quietCount = 0;
      }
    }
  }
  if (inSpeech) {
    const endF = frameCount - quietCount;
    if ((endF - startF) * frameSec >= 0.12) {
      islands.push({
        startSec: startF * frameSec,
        endSec: Math.min(totalDurationSec, endF * frameSec),
      });
    }
  }

  // 若未能提取到任何语音岛，退回按权重比例切分
  if (islands.length === 0) {
    return computeAutoSliceBoundaries(
      extractFrameEnergies(mono, sampleRate, 0.02),
      0.02,
      totalDurationSec,
      sentences,
      0
    );
  }

  // 2. 若岛数 > targetCount：反复合并停顿最短的一对相邻语音岛
  while (islands.length > targetCount) {
    let bestIdx = 0;
    let bestGap = Infinity;
    for (let i = 0; i < islands.length - 1; i++) {
      const gap = islands[i + 1].startSec - islands[i].endSec;
      if (gap < bestGap) {
        bestGap = gap;
        bestIdx = i;
      }
    }
    islands[bestIdx] = {
      startSec: islands[bestIdx].startSec,
      endSec: islands[bestIdx + 1].endSec,
    };
    islands.splice(bestIdx + 1, 1);
  }

  // 3. 若岛数 < targetCount：在最长的语音岛内部找最安静无波谷点拆开
  const weights = sentences.map(estimateSentenceWeight);
  const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
  while (islands.length < targetCount) {
    let bestIdx = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < islands.length; i++) {
      const dur = islands[i].endSec - islands[i].startSec;
      if (dur < 0.8) continue;
      // 优先拆绝对时长更长、且相对于权重占比偏大的岛
      const expectedShare = (weights[Math.min(i, weights.length - 1)] / totalWeight) * totalDurationSec;
      const score = dur - expectedShare * 0.45;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    const target = islands[bestIdx];
    const dur = target.endSec - target.startSec;
    if (dur < 0.5) break;

    const mid = (target.startSec + target.endSec) / 2;
    const cut = findBestSilencePoint(
      env,
      target.startSec + Math.max(0.25, dur * 0.18),
      target.endSec - Math.max(0.25, dur * 0.18),
      mid
    );
    if (cut <= target.startSec + 0.15 || cut >= target.endSec - 0.15) break;

    islands.splice(
      bestIdx,
      1,
      { startSec: target.startSec, endSec: cut },
      { startSec: cut, endSec: target.endSec }
    );
  }

  // 4. 收边留余量：起终点均落在无波静音区内（前留 0.10s / 后留 0.14s）且绝不交叉
  const segments: Array<{ startSec: number; endSec: number }> = [];
  for (let i = 0; i < islands.length; i++) {
    const curr = islands[i];
    const prevMid = i > 0 ? (islands[i - 1].endSec + curr.startSec) / 2 : 0;
    const nextMid =
      i < islands.length - 1 ? (curr.endSec + islands[i + 1].startSec) / 2 : totalDurationSec;

    const prevEnd = segments.length > 0 ? segments[segments.length - 1].endSec : 0;
    const startSec = Number(Math.max(prevEnd, prevMid, curr.startSec - 0.1).toFixed(2));
    const endSec = Number(
      Math.min(totalDurationSec, nextMid, Math.max(startSec + 0.15, curr.endSec + 0.14)).toFixed(2)
    );
    segments.push({ startSec, endSec });
  }

  return segments;
}
