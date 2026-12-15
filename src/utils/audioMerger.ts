/**
 * 纯前端多段录音拼接合成器：
 * 将用户在复读过程中每句的最后一次录音 Blob 按顺序解码、插入自然句间停顿，
 * 最终编码为一个完整的标准 WAV 音频文件，供全文预览播放与下载。
 */

/** 将单声道/多声道 PCM Float32 数据编码为标准 16-bit PCM WAV Blob */
export function encodePcmToWav(samples: Float32Array, sampleRate: number): Blob {
  const numChannels = 1;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = samples.length * 2;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * 自动裁剪单句音频首尾过长的静音空白，保留自然呼吸边缘，消除句间割裂感
 */
export function trimPcmSilence(
  samples: Float32Array,
  sampleRate: number,
  threshold = 0.008,
  padSec = 0.035
): Float32Array {
  if (samples.length === 0) return samples;
  let start = 0;
  let end = samples.length - 1;

  while (start < end && Math.abs(samples[start]) < threshold) {
    start++;
  }
  while (end > start && Math.abs(samples[end]) < threshold) {
    end--;
  }
  if (end <= start) return samples;

  const pad = Math.round(sampleRate * padSec);
  const safeStart = Math.max(0, start - pad);
  const safeEnd = Math.min(samples.length, end + pad + 1);
  return samples.slice(safeStart, safeEnd);
}

/** 将多段 Float32Array 按指定采样率与句间静音秒数拼接为一段连续波形，同时返回每句起始秒数 */
export function concatPcmSegmentsWithTimeline(
  segments: Float32Array[],
  sampleRate: number,
  gapSeconds = 0.25
): { merged: Float32Array; startTimes: number[] } {
  if (segments.length === 0) return { merged: new Float32Array(0), startTimes: [] };
  const gapSamples = Math.max(0, Math.round(sampleRate * gapSeconds));
  const totalLength =
    segments.reduce((sum, seg) => sum + seg.length, 0) +
    gapSamples * Math.max(0, segments.length - 1);

  const merged = new Float32Array(totalLength);
  const startTimes: number[] = [];
  let cursor = 0;
  segments.forEach((seg, idx) => {
    startTimes.push(cursor / sampleRate);
    merged.set(seg, cursor);
    cursor += seg.length;
    if (idx < segments.length - 1) {
      cursor += gapSamples;
    }
  });
  return { merged, startTimes };
}

/** 将多段 Float32Array 按指定采样率与句间静音秒数拼接为一段连续波形 */
export function concatPcmSegments(
  segments: Float32Array[],
  sampleRate: number,
  gapSeconds = 0.45
): Float32Array {
  return concatPcmSegmentsWithTimeline(segments, sampleRate, gapSeconds).merged;
}

/** 将 AudioBuffer 下混为单声道 Float32Array */
function mixToMono(audioBuffer: AudioBuffer): Float32Array {
  const length = audioBuffer.length;
  if (audioBuffer.numberOfChannels === 1) {
    return audioBuffer.getChannelData(0).slice();
  }
  const mono = new Float32Array(length);
  const channels = audioBuffer.numberOfChannels;
  for (let ch = 0; ch < channels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] / channels;
    }
  }
  return mono;
}

/**
 * 将多个音频 Blob 按顺序无缝拼接为一个完整的 WAV 音频 Blob、ObjectURL 以及每句精确时间轴
 */
export async function mergeAudioBlobsToWav(
  blobs: Blob[],
  gapSeconds = 0.45,
  trimSilence = false
): Promise<{ blob: Blob; url: string; durationSec: number; startTimes: number[] }> {
  if (blobs.length === 0) {
    throw new Error('没有可合成的录音片段');
  }

  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) {
    throw new Error('当前浏览器不支持 Web Audio API 音频合成');
  }

  const ctx = new Ctx();
  try {
    const targetSampleRate = ctx.sampleRate;
    const monoSegments: Float32Array[] = [];

    for (const blob of blobs) {
      const arrayBuf = await blob.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      const mono = mixToMono(decoded);
      monoSegments.push(trimSilence ? trimPcmSilence(mono, targetSampleRate) : mono);
    }

    const { merged, startTimes } = concatPcmSegmentsWithTimeline(
      monoSegments,
      targetSampleRate,
      gapSeconds
    );
    const wavBlob = encodePcmToWav(merged, targetSampleRate);
    const url = URL.createObjectURL(wavBlob);
    const durationSec = Number((merged.length / targetSampleRate).toFixed(1));
    return { blob: wavBlob, url, durationSec, startTimes };
  } finally {
    await ctx.close().catch(() => {});
  }
}
