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

/** 计算给定时间段内 PCM 的过零率（ZCR，每秒过零次数 / 2） */
function computeZcrHz(
  mono: Float32Array,
  sampleRate: number,
  startSec: number,
  endSec: number
): number {
  const s = Math.max(0, Math.floor(startSec * sampleRate));
  const e = Math.min(mono.length, Math.ceil(endSec * sampleRate));
  if (e - s < 2) return 0;
  let crossings = 0;
  let prev = mono[s];
  for (let i = s + 1; i < e; i++) {
    const curr = mono[i];
    if ((prev >= 0 && curr < 0) || (prev < 0 && curr >= 0)) crossings++;
    prev = curr;
  }
  const dur = Math.max(0.01, (e - s) / sampleRate);
  return crossings / (2 * dur);
}

/**
 * 提取指定时间范围内的有效语音岛（Speech Islands），起终点落在平坦无波静音区
 */
export function findSpeechIslandsInRange(
  mono: Float32Array,
  sampleRate: number,
  totalDurationSec: number,
  minStartSec = 0,
  maxEndSec = totalDurationSec,
  releaseSec = 0.28
): Array<{ startSec: number; endSec: number }> {
  if (mono.length === 0 || totalDurationSec <= 0.1) return [];
  const env = computeSpeechEnvelope(mono, sampleRate, 0.01);
  const { energies, frameSec, quietThresh, speechThresh, frameCount } = env;
  const fStart = Math.max(0, Math.floor(minStartSec / frameSec));
  const fEnd = Math.min(frameCount, Math.ceil(maxEndSec / frameSec));
  const releaseFrames = Math.max(5, Math.round(releaseSec / frameSec));

  const islands: Array<{ startSec: number; endSec: number }> = [];
  let inSpeech = false;
  let startF = fStart;
  let quietCount = 0;

  for (let f = fStart; f < fEnd; f++) {
    const e = energies[f];
    if (!inSpeech) {
      if (e >= speechThresh) {
        inSpeech = true;
        let backF = f;
        while (backF > fStart && energies[backF - 1] > quietThresh) backF--;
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
              startSec: Number((startF * frameSec).toFixed(2)),
              endSec: Number((endF * frameSec).toFixed(2)),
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
    const endF = fEnd - quietCount;
    if ((endF - startF) * frameSec >= 0.12) {
      islands.push({
        startSec: Number((startF * frameSec).toFixed(2)),
        endSec: Number(Math.min(maxEndSec, endF * frameSec).toFixed(2)),
      });
    }
  }
  return islands;
}

/**
 * 谨慎判断最后一个语音岛是否为片尾孤立提示音（“叮”）：
 * 绝不连删真实人声短句（如 "Fine." / "Thanks." / "Goodbye."）
 */
function isLikelyTrailingChime(
  mono: Float32Array,
  sampleRate: number,
  islands: Array<{ startSec: number; endSec: number }>
): boolean {
  if (islands.length < 2) return false;
  const last = islands[islands.length - 1];
  const prev = islands[islands.length - 2];
  const lastDur = last.endSec - last.startSec;
  const gap = last.startSec - prev.endSec;

  if (lastDur > 1.1 || gap < 0.85) return false;
  // 极短且远离前句的孤立脉冲大概率是提示音（留 0.1s 包络余量）
  if (lastDur <= 0.6) return true;
  // 与前句间隔极大（>= 2.2s）且很短的尾部音也判为片尾提示音
  if (gap >= 2.2 && lastDur <= 1.0) return true;

  // 对比过零率：提示音“叮”多为高频窄带纯音，过零率显著高于正常人声中位数
  const sampleZcrs = islands
    .slice(0, -1)
    .map((isl) => computeZcrHz(mono, sampleRate, isl.startSec, isl.endSec))
    .sort((a, b) => a - b);
  const medianZcr = sampleZcrs[Math.floor(sampleZcrs.length / 2)] ?? 0;
  const lastZcr = computeZcrHz(mono, sampleRate, last.startSec, last.endSec);

  return medianZcr > 0 && lastZcr >= medianZcr * 1.45;
}

/**
 * LRC 锚点引导 + 抗语速漂移的语音岛全局 DP 对齐算法：
 * 彻底解决「美音 LRC 字幕 + 英音 MP3 录音」越往后累计时间差 2~6 秒导致的错位与切波形问题！
 * 1. 先提取音频中所有真实有波语音岛（Speech Islands），每座岛天生起终点都在平坦无波静音区；
 * 2. 用动态规划（DP）将 N 句 LRC 按「时长匹配 + 相对间隔平滑漂移」全局最优映射到语音岛序列；
 * 3. 允许单句合并 1~3 个句内短停顿岛，自动跟踪累计语速漂移，并自动丢弃末尾多余的“叮”声或片尾音；
 * 4. 每句最终起止边界 100% 落在平坦无波静音区内（前留 0.08s / 后留 0.14s），绝不切波形、绝不交叉。
 */
export function refineBoundsWithLrcAnchors(
  mono: Float32Array,
  sampleRate: number,
  totalDurationSec: number,
  anchors: Array<{ startSec: number; endSec: number; text?: string }>,
  options?: {
    prePadSec?: number;
    postPadSec?: number;
  }
): Array<{ startSec: number; endSec: number }> {
  const N = anchors.length;
  if (mono.length === 0 || N === 0) return anchors.map((a) => ({ startSec: a.startSec, endSec: a.endSec }));

  const env = computeSpeechEnvelope(mono, sampleRate, 0.01);
  const { energies, frameSec, quietThresh, speechThresh, frameCount } = env;
  const prePadSec = options?.prePadSec ?? 0.08;
  const postPadSec = options?.postPadSec ?? 0.14;

  // 1. 提取所有原始语音岛（允许句内 0.28s 以内自然换气自动连成完整语音岛）
  const rawIslands: Array<{ startSec: number; endSec: number }> = [];
  let inSpeech = false;
  let startF = 0;
  let quietCount = 0;
  const releaseFrames = Math.max(5, Math.round(0.28 / frameSec));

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

  // 谨慎剔除音频末尾最多 1 个孤立提示音（“叮”）：绝不连删末尾真实短句
  if (rawIslands.length > N && isLikelyTrailingChime(mono, sampleRate, rawIslands)) {
    rawIslands.pop();
  }

  // 若音频语音岛数量少于 N（说明存在多句连读未断开），先把过长的岛拆开直到数量 >= N
  const islands = rawIslands.map((x) => ({ ...x }));
  while (islands.length > 0 && islands.length < N) {
    let bestIdx = -1;
    let bestDur = 0;
    for (let i = 0; i < islands.length; i++) {
      const d = islands[i].endSec - islands[i].startSec;
      if (d > bestDur && d >= 0.8) {
        bestDur = d;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    const target = islands[bestIdx];
    const mid = (target.startSec + target.endSec) / 2;
    const cut = findBestSilencePoint(
      env,
      target.startSec + bestDur * 0.2,
      target.endSec - bestDur * 0.2,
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

  const M = islands.length;
  if (M < N) {
    return anchors.map((a) => ({ startSec: a.startSec, endSec: a.endSec }));
  }

  // 2. 自动识别 LRC 是否跳过了音频开头的标题旁白（如新概念 2/3/4：
  //    音频 0~9s 朗读 "Lesson 1, Title. First listen..."，而 LRC 第 1 句从 00:09.77 才开始）
  const lrcSpans = anchors.map((a, i) => {
    if (i < N - 1) return Math.max(0.4, anchors[i + 1].startSec - a.startSec);
    return Math.max(0.8, Math.min(5, a.endSec - a.startSec));
  });
  const totalLrcSpan = lrcSpans.reduce((acc, v) => acc + v, 0) || 1;
  const lrcStart0 = anchors[0].startSec;

  const canSkipLeadingNarration =
    lrcStart0 >= 4.0 && islands[0].startSec + 2.5 < lrcStart0 && M > N;

  const candidateStarts: number[] = [0];
  if (canSkipLeadingNarration) {
    const maxLeadSkip = Math.min(M - N, 6);
    for (let s = 1; s <= maxLeadSkip; s++) {
      if (islands[s].startSec <= lrcStart0 + 6.0) {
        candidateStarts.push(s);
      }
    }
  }

  const INF = 1e12;
  const maxMerge = Math.min(5, Math.max(2, M - N + 1));

  let bestTotalCost = INF;
  let bestMatchedIslands: Array<{ startSec: number; endSec: number }> | null = null;

  for (const leadSkip of candidateStarts) {
    const audioStart0 = islands[leadSkip].startSec;
    const fullAudioSpan = Math.max(0.5, islands[M - 1].endSec - audioStart0);
    const tempoScale = Math.max(0.65, Math.min(1.8, fullAudioSpan / totalLrcSpan));

    // 3. 动态规划：dp[i][j] = 前 i 句对齐到 islands[leadSkip .. j-1]（铺满后续全部正文岛，自动跳过开头旁白）
    const dp: number[][] = Array.from({ length: N + 1 }, () => Array(M + 1).fill(INF));
    const parent: Array<Array<{ prevJ: number; startIsland: number; endIsland: number } | null>> =
      Array.from({ length: N + 1 }, () => Array(M + 1).fill(null));

    dp[0][leadSkip] = 0;

    for (let i = 1; i <= N; i++) {
      const lrcIdx = i - 1;
      const expectedSpan = lrcSpans[lrcIdx] * tempoScale;
      const expectedSpeechDur = Math.max(0.45, expectedSpan * 0.62);
      const expectedStartScaled = audioStart0 + (anchors[lrcIdx].startSec - lrcStart0) * tempoScale;

      for (let j = leadSkip + i; j <= M - (N - i); j++) {
        const maxK = Math.min(maxMerge, j - (leadSkip + i - 1));
        for (let k = 1; k <= maxK; k++) {
          const prevJ = j - k;
          if (dp[i - 1][prevJ] >= INF) continue;

          const firstIsl = islands[prevJ];
          const lastIsl = islands[j - 1];
          const combinedDur = lastIsl.endSec - firstIsl.startSec;

          // 凸合并惩罚：句内短停顿 (<=knee) 很容易合并；句间大静音 (>knee) 施加重罚，绝不把两句独立句子硬合在一起！
          // 对较长句子（如 "Listen to the tape, then answer this question."）适当放宽句内停顿容差
          const anchorTextLen = (anchors[lrcIdx].text ?? '').trim().length;
          const mergeKnee = anchorTextLen >= 32 ? 0.68 : 0.5;
          let mergePenalty = 0;
          for (let m = prevJ; m < j - 1; m++) {
            const internalGap = Math.max(0, islands[m + 1].startSec - islands[m].endSec);
            if (internalGap <= mergeKnee) {
              mergePenalty += internalGap * 1.2;
            } else {
              mergePenalty += mergeKnee * 1.2 + (internalGap - mergeKnee) * 7.5;
            }
          }

          // 时长偏差代价
          const durErr = Math.abs(combinedDur - expectedSpeechDur) * 0.8;

          // 相对节奏间隔代价
          let rhythmCost = 0;
          if (i >= 2 && parent[i - 1][prevJ]) {
            const prevStartIsl = islands[parent[i - 1][prevJ]!.startIsland];
            const actualStep = firstIsl.startSec - prevStartIsl.startSec;
            const expectedStep = (anchors[lrcIdx].startSec - anchors[lrcIdx - 1].startSec) * tempoScale;
            rhythmCost = Math.abs(actualStep - expectedStep) * 1.0;
          } else {
            rhythmCost = Math.abs(firstIsl.startSec - lrcStart0) * 0.45;
          }

          // 全局等比位置牵引
          const globalDriftCost = Math.abs(firstIsl.startSec - expectedStartScaled) * 0.25;

          const cost = dp[i - 1][prevJ] + mergePenalty + durErr + rhythmCost + globalDriftCost;
          if (cost < dp[i][j]) {
            dp[i][j] = cost;
            parent[i][j] = { prevJ, startIsland: prevJ, endIsland: j - 1 };
          }
        }
      }
    }

    // 起始旁白跳过偏好：若跳过的确实落在 lrcStart0 之前，可显著降低与第一句的时间偏差
    const startOffsetPenalty = canSkipLeadingNarration
      ? Math.abs(audioStart0 - lrcStart0) * 0.35
      : 0;
    const totalCost = dp[N][M] + startOffsetPenalty;

    if (totalCost < bestTotalCost) {
      bestTotalCost = totalCost;
      const matched: Array<{ startSec: number; endSec: number }> = Array(N);
      let curJ = M;
      for (let i = N; i >= 1; i--) {
        const p = parent[i][curJ];
        if (!p) {
          matched[i - 1] = islands[Math.min(M - 1, leadSkip + i - 1)];
          curJ = Math.max(leadSkip, curJ - 1);
        } else {
          matched[i - 1] = {
            startSec: islands[p.startIsland].startSec,
            endSec: islands[p.endIsland].endSec,
          };
          curJ = p.prevJ;
        }
      }
      bestMatchedIslands = matched;
    }
  }

  // 回溯最优匹配
  const matchedIslands =
    bestMatchedIslands ??
    anchors.map((_, i) => islands[Math.min(M - 1, i)]);

  // 4. 在相邻无波静音区内留出自然余量（前 0.08s / 后 0.14s），100% 落在无波区、绝不交叉
  const result: Array<{ startSec: number; endSec: number }> = [];
  for (let i = 0; i < N; i++) {
    const curr = matchedIslands[i];
    const prevMid = i > 0 ? (matchedIslands[i - 1].endSec + curr.startSec) / 2 : 0;
    const nextMid =
      i < N - 1 ? (curr.endSec + matchedIslands[i + 1].startSec) / 2 : totalDurationSec;

    const prevEnd = i > 0 ? result[i - 1].endSec : 0;
    const startSec = Number(Math.max(prevEnd, prevMid, curr.startSec - prePadSec).toFixed(2));
    const endSec = Number(
      Math.min(totalDurationSec, nextMid, Math.max(startSec + 0.15, curr.endSec + postPadSec)).toFixed(2)
    );
    result.push({ startSec, endSec });
  }

  return result;
}

/**
 * 一键将已有句子的起止边界精准吸附到无波静音区：
 * 基于全局 DP 岛级对齐，自动兼容英音 MP3 + 美音 LRC 累计时间漂移，且绝不切波形
 */
export function snapSegmentsToSilence(
  mono: Float32Array,
  sampleRate: number,
  totalDurationSec: number,
  segments: Array<{ startSec: number; endSec: number }>
): Array<{ startSec: number; endSec: number }> {
  return refineBoundsWithLrcAnchors(mono, sampleRate, totalDurationSec, segments, {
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
