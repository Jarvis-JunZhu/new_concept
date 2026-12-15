export type DiffStatus = 'correct' | 'wrong' | 'missing' | 'extra';

export interface DiffToken {
  word: string;
  expected?: string;
  status: DiffStatus;
}

export interface DiffResult {
  tokens: DiffToken[];
  accuracy: number;
  correctCount: number;
  totalExpected: number;
  isExactMatch: boolean;
}

/** 规范化英文句子用于单词切分（去除标点、统一小写、合并空格） */
export function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[.,!?;:"“”‘’()[\]{}—–-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/**
 * 基于 LCS 的单词级 Diff 比对引擎
 * 用于听写与中译英默写的精准红/绿/橙实时反馈
 */
export function diffSentence(expectedText: string, actualText: string): DiffResult {
  const expected = normalizeWords(expectedText);
  const actual = normalizeWords(actualText);

  if (expected.length === 0) {
    return {
      tokens: [],
      accuracy: actual.length === 0 ? 100 : 0,
      correctCount: 0,
      totalExpected: 0,
      isExactMatch: actual.length === 0,
    };
  }

  const m = expected.length;
  const n = actual.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (expected[i - 1] === actual[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  // 回溯 LCS 生成对齐结果
  const aligned: DiffToken[] = [];
  let i = m;
  let j = n;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && expected[i - 1] === actual[j - 1]) {
      aligned.push({ word: expected[i - 1], status: 'correct' });
      i--;
      j--;
    } else if (i > 0 && j > 0 && dp[i - 1][j] === dp[i][j - 1]) {
      // 同一位置替换错误
      aligned.push({ word: actual[j - 1], expected: expected[i - 1], status: 'wrong' });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
      aligned.push({ word: actual[j - 1], status: 'extra' });
      j--;
    } else if (i > 0) {
      aligned.push({ word: expected[i - 1], status: 'missing' });
      i--;
    }
  }

  const tokens = aligned.reverse();
  const correctCount = tokens.filter((t) => t.status === 'correct').length;
  const extraCount = tokens.filter((t) => t.status === 'extra').length;
  const penaltyDenominator = Math.max(expected.length, expected.length + extraCount * 0.5);
  const accuracy = Math.max(0, Math.min(100, Math.round((correctCount / penaltyDenominator) * 100)));

  return {
    tokens,
    accuracy,
    correctCount,
    totalExpected: expected.length,
    isExactMatch: correctCount === expected.length && extraCount === 0,
  };
}
