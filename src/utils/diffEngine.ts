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

const NUMBER_ONES: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};

const NUMBER_TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

const NUMBER_SCALES: Record<string, number> = {
  hundred: 100,
  thousand: 1000,
  million: 1000000,
};

const ORDINAL_MAP: Record<string, string> = {
  first: '1st',
  second: '2nd',
  third: '3rd',
  fourth: '4th',
  fifth: '5th',
  sixth: '6th',
  seventh: '7th',
  eighth: '8th',
  ninth: '9th',
  tenth: '10th',
  eleventh: '11th',
  twelfth: '12th',
};

/**
 * 将英文数字词序列（如 one, twenty five, five thousand）与千分位数字（5,000）统一归一化为阿拉伯数字，
 * 使听写与口语评分同时兼容 1 和 one、5,000 和 five thousand 等等价表达
 */
export function canonicalizeNumberTokens(words: string[]): string[] {
  const out: string[] = [];
  let i = 0;

  while (i < words.length) {
    const w = words[i];
    if (ORDINAL_MAP[w]) {
      out.push(ORDINAL_MAP[w]);
      i += 1;
      continue;
    }

    const isNumWord =
      w in NUMBER_ONES || w in NUMBER_TENS || w in NUMBER_SCALES || w === 'and';
    if (!isNumWord || w === 'and') {
      out.push(w);
      i += 1;
      continue;
    }

    // 尝试解析连续英文数字词组
    let total = 0;
    let current = 0;
    let consumed = 0;
    let hasDigitWord = false;
    let j = i;

    while (j < words.length) {
      const tok = words[j];
      if (tok === 'and' && hasDigitWord && j + 1 < words.length && (words[j + 1] in NUMBER_ONES || words[j + 1] in NUMBER_TENS)) {
        j += 1;
        consumed += 1;
        continue;
      }
      if (tok in NUMBER_ONES) {
        current += NUMBER_ONES[tok];
        hasDigitWord = true;
      } else if (tok in NUMBER_TENS) {
        current += NUMBER_TENS[tok];
        hasDigitWord = true;
      } else if (tok === 'hundred') {
        current = (current === 0 ? 1 : current) * 100;
        hasDigitWord = true;
      } else if (tok === 'thousand' || tok === 'million') {
        const scale = NUMBER_SCALES[tok];
        total += (current === 0 ? 1 : current) * scale;
        current = 0;
        hasDigitWord = true;
      } else {
        break;
      }
      consumed += 1;
      j += 1;
    }

    if (hasDigitWord && consumed > 0) {
      out.push(String(total + current));
      i += consumed;
    } else {
      out.push(w);
      i += 1;
    }
  }

  return out;
}

/** 规范化英文句子用于单词切分（去除标点与千分位逗号、统一小写、合并空格并兼容数字词） */
export function normalizeWords(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
    .replace(/[.,!?;:"“”‘’()[\]{}—–-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  return canonicalizeNumberTokens(raw);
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
