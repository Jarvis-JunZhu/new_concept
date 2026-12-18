export interface LrcSentenceSegment {
  en: string;
  zh: string;
  startSec: number;
  endSec: number;
}

export interface ParsedLrcResult {
  title?: string;
  artist?: string;
  album?: string;
  segments: LrcSentenceSegment[];
}

const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/;
const LATIN_RE = /[a-zA-Z]/;
const LRC_AD_RE = /(tysoft\.net|新概念英语学习软件|https?:\/\/|www\.)/i;

/**
 * 读取 LRC 字幕文件文本：优先 UTF-8（含 BOM 兼容），若存在非 UTF-8 字节则自动回退 GB18030/GBK，防止中文乱码
 */
export async function readLrcFileText(file: Blob): Promise<string> {
  const buf = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf).replace(/^\uFEFF/, '');
    } catch {
      return new TextDecoder('utf-8').decode(buf).replace(/^\uFEFF/, '');
    }
  }
}

function splitBilingualLine(raw: string): { en: string; zh: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { en: '', zh: '' };

  // 1. 显式分隔符：| ｜ // / \t
  const sepMatch = trimmed.match(/^(.+?)\s*(?:\|\|?|\｜|\/\/|\t|\/(?=\s*[\u4e00-\u9fff]))\s*(.+)$/);
  if (sepMatch) {
    const left = sepMatch[1].trim();
    const right = sepMatch[2].trim();
    if (LATIN_RE.test(left) && CJK_RE.test(right)) {
      return { en: left, zh: right };
    }
    if (CJK_RE.test(left) && LATIN_RE.test(right)) {
      return { en: right, zh: left };
    }
  }

  // 2. 纯英文行 / 纯中文行
  if (!CJK_RE.test(trimmed)) {
    return { en: trimmed, zh: '' };
  }
  if (!LATIN_RE.test(trimmed)) {
    return { en: '', zh: trimmed };
  }

  // 3. 同行英汉混排（如：Last week I went to the theatre. 上星期我去看戏。）
  const firstCjkIdx = trimmed.search(CJK_RE);
  if (firstCjkIdx > 0) {
    const enPart = trimmed.slice(0, firstCjkIdx).trim();
    const zhPart = trimmed.slice(firstCjkIdx).trim();
    if (LATIN_RE.test(enPart) && CJK_RE.test(zhPart)) {
      return { en: enPart, zh: zhPart };
    }
  }

  return { en: trimmed, zh: '' };
}

function parseTimestampSec(minStr: string, secStr: string, fracStr?: string): number {
  const min = Number(minStr);
  const sec = Number(secStr);
  let frac = 0;
  if (fracStr) {
    // .5 -> 0.5s, .50 -> 0.50s, .500 -> 0.500s
    frac = Number(fracStr) / Math.pow(10, fracStr.length);
  }
  return min * 60 + sec + frac;
}

/**
 * 解析 LRC 字幕内容，生成按时间排序的英汉双语句子起止时间表
 */
export function parseLrcContent(
  lrcText: string,
  totalDurationSec?: number
): ParsedLrcResult {
  const lines = lrcText.replace(/\r\n?/g, '\n').split('\n');
  let title: string | undefined;
  let artist: string | undefined;
  let album: string | undefined;
  let offsetSec = 0;

  interface RawEntry {
    timeSec: number;
    text: string;
    order: number;
  }

  const rawEntries: RawEntry[] = [];
  let order = 0;

  const timeTagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const metaTagRe = /^\[(ti|ar|al|by|offset):(.*?)\]$/i;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // 元数据标签
    const metaMatch = metaTagRe.exec(line);
    if (metaMatch) {
      const tag = metaMatch[1].toLowerCase();
      const val = metaMatch[2].trim();
      if (tag === 'ti' && val) title = val;
      else if (tag === 'ar' && val) artist = val;
      else if (tag === 'al' && val) album = val;
      else if (tag === 'offset' && val && !Number.isNaN(Number(val))) {
        // LRC 规范：offset 单位为毫秒，正值表示整体提前，负值表示整体延后
        offsetSec = -Number(val) / 1000;
      }
      continue;
    }

    const timestamps: number[] = [];
    timeTagRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = timeTagRe.exec(line)) !== null) {
      timestamps.push(parseTimestampSec(m[1], m[2], m[3]));
    }

    if (timestamps.length === 0) continue;

    // 移除所有时间标签（含逐字卡拉OK内嵌时间标签 <mm:ss.xx>）
    const cleanText = line
      .replace(timeTagRe, '')
      .replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, '')
      .trim();

    if (!cleanText || LRC_AD_RE.test(cleanText)) continue;

    for (const ts of timestamps) {
      rawEntries.push({
        timeSec: Math.max(0, ts + offsetSec),
        text: cleanText,
        order: order++,
      });
    }
  }

  rawEntries.sort((a, b) => a.timeSec - b.timeSec || a.order - b.order);

  // 合并同一时间戳（误差 <= 0.08s）的双语两行
  interface MergedEntry {
    timeSec: number;
    en: string;
    zh: string;
  }

  const merged: MergedEntry[] = [];
  for (const entry of rawEntries) {
    const { en, zh } = splitBilingualLine(entry.text);
    const prev = merged[merged.length - 1];

    if (prev && Math.abs(entry.timeSec - prev.timeSec) <= 0.08) {
      if (en && !prev.en && prev.zh) {
        prev.en = en;
        if (zh) prev.zh = `${prev.zh} ${zh}`.trim();
        continue;
      }
      if (zh && !en && prev.en && !prev.zh) {
        prev.zh = zh;
        continue;
      }
      if (en && prev.en && !zh) {
        prev.en = `${prev.en} ${en}`.trim();
        continue;
      }
    }

    if (en || zh) {
      merged.push({
        timeSec: entry.timeSec,
        en: en || entry.text,
        zh,
      });
    }
  }

  const maxDur =
    typeof totalDurationSec === 'number' && totalDurationSec > 0
      ? totalDurationSec
      : undefined;

  const segments: LrcSentenceSegment[] = [];
  for (let i = 0; i < merged.length; i++) {
    const curr = merged[i];
    const next = merged[i + 1];

    let startSec = curr.timeSec;
    if (segments.length > 0) {
      startSec = Math.max(startSec, segments[segments.length - 1].endSec);
    }
    if (maxDur !== undefined && startSec >= maxDur - 0.05) {
      break;
    }

    let endSec = next ? next.timeSec : maxDur ?? startSec + 4;
    if (maxDur !== undefined) {
      endSec = Math.min(maxDur, endSec);
    }
    if (endSec <= startSec + 0.12) {
      endSec = maxDur !== undefined ? Math.min(maxDur, startSec + 0.5) : startSec + 0.5;
    }

    if (endSec > startSec + 0.05) {
      segments.push({
        en: curr.en.trim(),
        zh: curr.zh.trim(),
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
      });
    }
  }

  return {
    title,
    artist,
    album,
    segments,
  };
}
