import type {
  BookId,
  BookMeta,
  GrammarClozeItem,
  LessonData,
  SentenceItem,
  SyntaxOrderItem,
} from '../types/lesson';
import { DEFAULT_BOOKS, findBookMeta } from '../config/curriculum';

const ABBR_PATTERN =
  /\b(Mr|Mrs|Ms|Miss|Dr|Prof|Sr|Jr|St|Mt|Capt|Col|Gen|Lt|Sgt|Rev|Hon|Pres|Gov|Sen|Rep|vs|etc|eg|ie|No|Vol|Fig|Inc|Ltd|Co|Corp|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\./gi;

const MULTI_DOT_ABBR_PATTERN = /\b(e\.g\.|i\.e\.|a\.m\.|p\.m\.|U\.S\.A\.|U\.S\.|U\.K\.|Ph\.D\.)/gi;

const DOT_PLACEHOLDER = '∯';

function splitSingleEnglishParagraph(paragraph: string): string[] {
  const normalized = paragraph.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  // 保护常见缩写、多点缩写、省略号和小数点，避免误断
  const protectedText = normalized
    .replace(/\.\.\./g, `${DOT_PLACEHOLDER}${DOT_PLACEHOLDER}${DOT_PLACEHOLDER}`)
    .replace(MULTI_DOT_ABBR_PATTERN, (m) => m.replace(/\./g, DOT_PLACEHOLDER))
    .replace(ABBR_PATTERN, (m) => m.replace(/\./g, DOT_PLACEHOLDER))
    .replace(/(\d)\.(\d)/g, `$1${DOT_PLACEHOLDER}$2`);

  const sentences: string[] = [];
  let start = 0;
  let i = 0;
  const len = protectedText.length;
  const closers = new Set(['"', '”', "'", '’', ')', ']']);

  while (i < len) {
    const ch = protectedText[i];
    if (ch === '.' || ch === '!' || ch === '?') {
      let end = i + 1;
      // 吃掉连续句末标点（如 ?! / !!）
      while (end < len && (protectedText[end] === '.' || protectedText[end] === '!' || protectedText[end] === '?')) {
        end++;
      }
      // 吃掉紧贴标点的闭合引号/括号
      while (end < len && closers.has(protectedText[end])) {
        end++;
      }

      // 查看后面的第一个非空白字符
      let nextNonSpace = end;
      while (nextNonSpace < len && /\s/.test(protectedText[nextNonSpace])) {
        nextNonSpace++;
      }

      const nextChar = protectedText[nextNonSpace] ?? '';
      const isEndOfPara = nextNonSpace >= len;
      const startsNewSentence =
        isEndOfPara ||
        /[A-Z0-9“‘(\[]/.test(nextChar) ||
        ((nextChar === '"' || nextChar === "'") && nextNonSpace > end);

      if (startsNewSentence) {
        const piece = protectedText
          .slice(start, end)
          .replaceAll(DOT_PLACEHOLDER, '.')
          .trim();
        if (piece) sentences.push(piece);
        start = nextNonSpace;
        i = nextNonSpace;
        continue;
      }

      i = end;
      continue;
    }
    i++;
  }

  if (start < len) {
    const tail = protectedText.slice(start).replaceAll(DOT_PLACEHOLDER, '.').trim();
    if (tail) sentences.push(tail);
  }

  return sentences;
}

function splitSingleChineseParagraph(paragraph: string): string[] {
  const normalized = paragraph.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];

  return normalized
    .replace(/([。！？]+[”’」』）)]*)/g, '$1\n')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function splitSentences(text: string, isChinese: boolean): string[] {
  const paragraphs = text
    .split(/\r?\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (paragraphs.length === 0) return [];

  const result: string[] = [];
  for (const para of paragraphs) {
    const pieces = isChinese
      ? splitSingleChineseParagraph(para)
      : splitSingleEnglishParagraph(para);
    result.push(...pieces);
  }
  return result;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'in', 'on', 'at', 'to', 'of',
  'and', 'or', 'but', 'it', 'i', 'you', 'he', 'she', 'they', 'we', 'my', 'your',
  'his', 'her', 'this', 'that', 'for', 'with', 'not',
]);

function pickKeyWords(en: string): string[] {
  const words = en
    .replace(/[.,!?;:"“”‘’()]/g, '')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w.toLowerCase()));
  return words.slice(0, 3);
}

function generateClozes(lessonId: number, sentences: SentenceItem[]): GrammarClozeItem[] {
  const clozes: GrammarClozeItem[] = [];
  for (let i = 0; i < sentences.length && clozes.length < 4; i++) {
    const s = sentences[i];
    const words = s.en.split(/\s+/);
    // 挑选一个长度>=4的实词作为盲填目标
    const targetIdx = words.findIndex((w) => {
      const clean = w.replace(/[^a-zA-Z]/g, '');
      return clean.length >= 4 && !STOP_WORDS.has(clean.toLowerCase());
    });
    if (targetIdx === -1) continue;

    const rawWord = words[targetIdx];
    const cleanWord = rawWord.replace(/[^a-zA-Z'-]/g, '');
    const maskedWords = words.slice();
    maskedWords[targetIdx] = rawWord.replace(cleanWord, '___');

    clozes.push({
      id: `l${lessonId}-g${clozes.length + 1}`,
      promptEn: maskedWords.join(' '),
      zh: s.zh,
      hint: `(首字母 ${cleanWord[0]}，共 ${cleanWord.length} 个字母)`,
      answers: [cleanWord],
      grammarTag: '核心词汇拼写',
      explanation: `原句：${s.en}（${s.zh}）`,
    });
  }
  return clozes;
}

function generateSyntaxOrders(lessonId: number, sentences: SentenceItem[]): SyntaxOrderItem[] {
  const orders: SyntaxOrderItem[] = [];
  for (let i = 0; i < sentences.length && orders.length < 3; i++) {
    const s = sentences[i];
    const words = s.en.split(/\s+/);
    if (words.length < 5) continue;

    // 均分为 4 个短语块
    const size = Math.ceil(words.length / 4);
    const chunks: string[] = [];
    for (let k = 0; k < words.length; k += size) {
      chunks.push(words.slice(k, k + size).join(' '));
    }

    if (chunks.length >= 3) {
      orders.push({
        id: `l${lessonId}-o${orders.length + 1}`,
        zh: s.zh,
        chunks,
        grammarTag: '句型语序重构',
        explanation: `标准语序：${s.en}`,
      });
    }
  }
  return orders;
}

export interface BuildLessonInput {
  bookId: BookId;
  id: number;
  title: string;
  zhTitle: string;
  enText: string;
  zhText: string;
  grammarFocus?: string[];
  books?: BookMeta[];
}

export function buildLessonFromText(input: BuildLessonInput): LessonData {
  const enList = splitSentences(input.enText, false);
  const zhList = splitSentences(input.zhText, true);

  if (enList.length === 0) {
    throw new Error('请至少输入一句英文课文');
  }

  const sentences: SentenceItem[] = enList.map((en, idx) => ({
    id: `${input.bookId}-l${input.id}-s${idx + 1}`,
    en,
    zh: zhList[idx] ?? '（未提供对应中文翻译）',
    keyWords: pickKeyWords(en),
  }));

  const bookMeta = findBookMeta(input.books ?? DEFAULT_BOOKS, input.bookId);
  const stage =
    bookMeta.stages.find((s) => input.id >= s.range[0] && input.id <= s.range[1]) ??
    bookMeta.stages[0];

  return {
    bookId: input.bookId,
    id: input.id,
    unit: stage?.unit ?? 1,
    title: input.title.trim() || `Lesson ${input.id}`,
    zhTitle: input.zhTitle.trim() || `第 ${input.id} 课`,
    grammarFocus:
      input.grammarFocus && input.grammarFocus.length > 0
        ? input.grammarFocus
        : ['精听听写', '核心句型'],
    isPlayable: true,
    isBossCheckpoint: input.id % 6 === 0,
    sentences,
    grammarClozes: generateClozes(input.id, sentences),
    syntaxOrders: generateSyntaxOrders(input.id, sentences),
  };
}

export function parseLessonJson(
  raw: string,
  fallbackBookId: BookId = 'nce-2',
  books: BookMeta[] = DEFAULT_BOOKS
): LessonData[] {
  const parsed = JSON.parse(raw) as Partial<LessonData> | Partial<LessonData>[];
  const items = Array.isArray(parsed) ? parsed : [parsed];

  if (items.length === 0) {
    throw new Error('JSON 数组为空');
  }

  return items.map((item) => {
    const rawBookId = item.bookId ?? fallbackBookId;
    const bookId =
      typeof rawBookId === 'number' ? `nce-${rawBookId}` : String(rawBookId);
    const bookMeta = findBookMeta(books, bookId);
    const maxLessons = Math.max(bookMeta.totalLessons, 500);
    if (
      typeof item.id !== 'number' ||
      item.id < 1 ||
      item.id > maxLessons ||
      !Array.isArray(item.sentences) ||
      item.sentences.length === 0
    ) {
      throw new Error(
        `JSON 格式无效：必须包含 1~${maxLessons} 的课号 id 以及非空的 sentences 数组`
      );
    }

    const stage =
      bookMeta.stages.find((s) => item.id! >= s.range[0] && item.id! <= s.range[1]) ??
      bookMeta.stages[0];

    return {
      bookId,
      id: item.id,
      unit: stage?.unit ?? 1,
      title: item.title || `Lesson ${item.id}`,
      zhTitle: item.zhTitle || `第 ${item.id} 课`,
      grammarFocus: Array.isArray(item.grammarFocus) ? item.grammarFocus : ['自定义关卡'],
      isPlayable: true,
      isBossCheckpoint: item.id % 6 === 0,
      audioUrl: item.audioUrl,
      sentences: item.sentences,
      grammarClozes: Array.isArray(item.grammarClozes)
        ? item.grammarClozes
        : generateClozes(item.id, item.sentences),
      syntaxOrders: Array.isArray(item.syntaxOrders)
        ? item.syntaxOrders
        : generateSyntaxOrders(item.id, item.sentences),
    };
  });
}

export function getLessonJsonTemplate(
  bookId: BookId,
  lessonId: number,
  books: BookMeta[] = DEFAULT_BOOKS
): string {
  const bookMeta = findBookMeta(books, bookId);
  const stage =
    bookMeta.stages.find((s) => lessonId >= s.range[0] && lessonId <= s.range[1]) ??
    bookMeta.stages[0];

  const template: LessonData = {
    bookId,
    id: lessonId,
    unit: stage?.unit ?? 1,
    title: 'Sample Lesson Title',
    zhTitle: '示例文章标题',
    grammarFocus: ['核心表达', '精听训练'],
    isPlayable: true,
    sentences: [
      {
        id: `${bookId}-l${lessonId}-s1`,
        en: 'Practice makes progress every single day.',
        zh: '每天练习都会带来进步。',
        keyWords: ['Practice', 'progress'],
      },
      {
        id: `${bookId}-l${lessonId}-s2`,
        en: 'Listening carefully helps you speak with confidence.',
        zh: '认真精听能帮你自信开口。',
        keyWords: ['Listening', 'confidence'],
      },
    ],
    grammarClozes: [],
    syntaxOrders: [],
  };

  return JSON.stringify(template, null, 2);
}
