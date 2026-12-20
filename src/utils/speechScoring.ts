import type { AccentType } from '../types/lesson';
import { normalizeWords } from './diffEngine';

export type SpokenWordStatus = 'exact' | 'close' | 'missed';

export interface SpokenWordScore {
  word: string;
  recognized?: string;
  status: SpokenWordStatus;
  similarity: number;
}

export type SpeakGrade = 'S' | 'A+' | 'A' | 'B' | 'C';

export interface SpeechScoreReport {
  mode: 'scored' | 'self-check';
  overall: number;
  accuracy: number;
  completeness: number;
  fluency: number;
  grade: SpeakGrade;
  feedback: string;
  recognizedText: string;
  words: SpokenWordScore[];
}

/** 计算两个英文单词的编辑距离 */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

/** 简化版英文近似音归一化，用于容忍识别器对同音词/弱读的轻微偏差 */
function phoneticRoughKey(word: string): string {
  return word
    .toLowerCase()
    .replace(/[^a-z]/g, '')
    .replace(/ph/g, 'f')
    .replace(/ck/g, 'k')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/[aeiouy]+/g, 'a')
    .replace(/(.)\1+/g, '$1');
}

/**
 * 常见数字同音词与高频口语识别混淆词等价组：
 * 解决浏览器 SpeechRecognition 将 "Lesson one" 识别成 "lesson won" / "listen one"，
 * 或 "two" -> "to/too"、"four" -> "for"、"eight" -> "ate" 导致误判漏读打低分的问题。
 */
const HOMOPHONE_GROUPS: string[][] = [
  ['1', 'one', 'won'],
  ['2', 'two', 'too', 'to'],
  ['4', 'four', 'for', 'fore'],
  ['8', 'eight', 'ate'],
  ['0', 'zero', 'oh', 'o'],
  ['lesson', 'listen'],
  ['here', 'hear'],
  ['there', 'their', 'theyre'],
  ['no', 'know'],
  ['right', 'write'],
  ['sea', 'see'],
  ['sun', 'son'],
  ['meet', 'meat'],
  ['hour', 'our'],
  ['by', 'buy', 'bye'],
  ['your', 'youre'],
  ['its', 'it'],
  ['wait', 'weight'],
  ['week', 'weak'],
  ['read', 'red'],
];

const HOMOPHONE_MAP = new Map<string, number>();
HOMOPHONE_GROUPS.forEach((group, idx) => {
  group.forEach((w) => HOMOPHONE_MAP.set(w, idx));
});

function wordSimilarity(expected: string, actual: string): number {
  if (expected === actual) return 1;
  if (!expected || !actual) return 0;

  const g1 = HOMOPHONE_MAP.get(expected);
  const g2 = HOMOPHONE_MAP.get(actual);
  if (g1 !== undefined && g1 === g2) return 0.96;

  const dist = levenshtein(expected, actual);
  const charSim = 1 - dist / Math.max(expected.length, actual.length);
  const phoneticBoost = phoneticRoughKey(expected) === phoneticRoughKey(actual) ? 0.88 : 0;

  return Math.max(charSim, phoneticBoost);
}

/**
 * 极速口语跟读多维评分引擎：
 * 结合 LCS + 近似音相似度，给出逐词绿/黄/红反馈与三维评分
 */
export function scoreSpokenSentence(
  expectedText: string,
  recognizedText: string,
  spokenDurationMs?: number
): SpeechScoreReport {
  const expected = normalizeWords(expectedText);
  const actual = normalizeWords(recognizedText);

  if (expected.length === 0) {
    return {
      mode: 'scored',
      overall: 100,
      accuracy: 100,
      completeness: 100,
      fluency: 100,
      grade: 'S',
      feedback: '表达自然流畅！',
      recognizedText,
      words: [],
    };
  }

  if (actual.length === 0) {
    return {
      mode: 'self-check',
      overall: 0,
      accuracy: 0,
      completeness: 0,
      fluency: 0,
      grade: 'C',
      feedback: '未识别到清晰人声，你可以直接回放对比原音，或靠近麦克风再试一次。',
      recognizedText: '',
      words: expected.map((w) => ({ word: w, status: 'missed', similarity: 0 })),
    };
  }

  // 动态规划软对齐 expected 与 actual（最大化累计相似度）
  const m = expected.length;
  const n = actual.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const sim = wordSimilarity(expected[i - 1], actual[j - 1]);
      const matchScore = sim >= 0.62 ? dp[i - 1][j - 1] + sim : dp[i - 1][j - 1];
      dp[i][j] = Math.max(matchScore, dp[i - 1][j], dp[i][j - 1]);
    }
  }

  const aligned: SpokenWordScore[] = [];
  let i = m;
  let j = n;
  while (i > 0) {
    if (j > 0) {
      const sim = wordSimilarity(expected[i - 1], actual[j - 1]);
      if (sim >= 0.62 && Math.abs(dp[i][j] - (dp[i - 1][j - 1] + sim)) < 1e-6) {
        aligned.push({
          word: expected[i - 1],
          recognized: actual[j - 1],
          status: sim >= 0.92 ? 'exact' : 'close',
          similarity: sim,
        });
        i--;
        j--;
        continue;
      }
      if (dp[i][j] === dp[i][j - 1]) {
        j--;
        continue;
      }
    }
    aligned.push({
      word: expected[i - 1],
      status: 'missed',
      similarity: 0,
    });
    i--;
  }

  const words = aligned.reverse();
  const exactCount = words.filter((w) => w.status === 'exact').length;
  const closeCount = words.filter((w) => w.status === 'close').length;
  const hitCount = exactCount + closeCount;

  const completeness = Math.round((hitCount / expected.length) * 100);
  const accuracy = Math.round(((exactCount + closeCount * 0.72) / expected.length) * 100);

  // 流利度估算：扣除点击「开始/结束」按钮的人手反应时间（短句宽容 ~900ms 缓冲），避免 Lesson 1 等短句误扣流利分
  let fluency = 94;
  if (spokenDurationMs && spokenDurationMs > 300) {
    const overheadMs = expected.length <= 4 ? 950 : 650;
    const effectiveMs = Math.max(expected.length * 280, spokenDurationMs - overheadMs);
    const msPerWord = effectiveMs / Math.max(1, expected.length);
    if (msPerWord >= 220 && msPerWord <= 1050) {
      fluency = Math.min(100, Math.max(85, Math.round(90 + (hitCount / expected.length) * 10)));
    } else if (msPerWord < 220) {
      fluency = Math.max(72, Math.round(80 + (hitCount / expected.length) * 10));
    } else {
      const slowRatio = Math.min(1, 1050 / msPerWord);
      fluency = Math.max(65, Math.round(94 * slowRatio));
    }
  }

  const overall = Math.min(
    100,
    Math.round(accuracy * 0.55 + completeness * 0.25 + fluency * 0.2)
  );

  const grade: SpeakGrade =
    overall >= 93 ? 'S' : overall >= 85 ? 'A+' : overall >= 76 ? 'A' : overall >= 62 ? 'B' : 'C';

  const feedback =
    overall >= 93
      ? '发音非常地道！节奏和清晰度堪称母语级，继续保持！'
      : overall >= 85
      ? '很棒！绝大多数单词非常清晰，可以点亮琥珀色单词微调一下细节。'
      : overall >= 72
      ? '整体不错！已经能清晰表达句意，建议对比原音多跟读两遍红色漏读词。'
      : '迈出开口第一步就很赞！先听一遍慢速原音，再逐词跟读试试看。';

  return {
    mode: 'scored',
    overall,
    accuracy,
    completeness,
    fluency,
    grade,
    feedback,
    recognizedText,
    words,
  };
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export interface OverallShadowingSummary {
  scoredCount: number;
  totalCount: number;
  overall: number;
  accuracy: number;
  completeness: number;
  fluency: number;
  grade: SpeakGrade;
  feedback: string;
  weakSentenceIndices: number[];
}

/**
 * 汇总复读过程中每一句的打分，生成整篇/区间综合评分报告
 */
export function aggregateShadowingScores(
  reportsByIndex: Record<number, SpeechScoreReport>,
  targetIndices: number[]
): OverallShadowingSummary {
  const scoredEntries = targetIndices
    .map((idx) => ({ idx, report: reportsByIndex[idx] }))
    .filter((item): item is { idx: number; report: SpeechScoreReport } =>
      Boolean(item.report && item.report.mode === 'scored')
    );

  const totalCount = targetIndices.length;
  const scoredCount = scoredEntries.length;

  if (scoredCount === 0) {
    return {
      scoredCount: 0,
      totalCount,
      overall: 0,
      accuracy: 0,
      completeness: 0,
      fluency: 0,
      grade: 'C',
      feedback: '暂无有效人声评分记录，请打开麦克风在留白阶段大声跟读。',
      weakSentenceIndices: [],
    };
  }

  const avg = (getter: (r: SpeechScoreReport) => number) =>
    Math.round(scoredEntries.reduce((sum, e) => sum + getter(e.report), 0) / scoredCount);

  const accuracy = avg((r) => r.accuracy);
  const completeness = avg((r) => r.completeness);
  const fluency = avg((r) => r.fluency);
  const overall = avg((r) => r.overall);

  const grade: SpeakGrade =
    overall >= 93 ? 'S' : overall >= 85 ? 'A+' : overall >= 76 ? 'A' : overall >= 62 ? 'B' : 'C';

  const weakSentenceIndices = scoredEntries
    .filter((e) => e.report.overall < 82)
    .sort((a, b) => a.report.overall - b.report.overall)
    .slice(0, 3)
    .map((e) => e.idx);

  const feedback =
    overall >= 93
      ? '整篇跟读行云流水！发音饱满、断句自然，可以挑战下一课了！'
      : overall >= 85
      ? '非常出色的整体表现！绝大部分句子都清晰流利，微调少数薄弱句就能冲 S 级。'
      : overall >= 72
      ? '整体节奏已初步成型！建议针对下方薄弱句再重点跟读两遍。'
      : '坚持完整跟读完就是巨大进步！可以先把语速调到 0.75x，逐句打磨发音。';

  return {
    scoredCount,
    totalCount,
    overall,
    accuracy,
    completeness,
    fluency,
    grade,
    feedback,
    weakSentenceIndices,
  };
}

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

/**
 * 封装浏览器原生实时语音识别会话，供录音期间同步出字
 */
export function createSpeechRecognizer(
  accent: AccentType,
  onTranscript: (text: string) => void
): { start: () => void; stop: () => void } | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) return null;

  const rec = new Ctor();
  rec.lang = accent;
  rec.continuous = true;
  rec.interimResults = true;

  rec.onresult = (event) => {
    let combined = '';
    for (let i = 0; i < event.results.length; i++) {
      combined += event.results[i][0].transcript + ' ';
    }
    onTranscript(combined.trim());
  };

  return {
    start: () => {
      try {
        rec.start();
      } catch {
        // 忽略重复启动异常
      }
    },
    stop: () => {
      try {
        rec.stop();
      } catch {
        // 忽略停止异常
      }
    },
  };
}
