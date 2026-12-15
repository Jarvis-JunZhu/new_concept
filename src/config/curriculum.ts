import type { BookId, BookMeta, CurriculumConfig, LessonData, StageMeta } from '../types/lesson';

export function makeLessonKey(bookId: BookId, lessonId: number): string {
  return `${bookId}::${lessonId}`;
}

/**
 * 根据总课数与每阶段课数自动生成清晰的分阶段目录配置
 */
export function buildAutoStages(totalLessons: number, perStage = 20): StageMeta[] {
  const safeTotal = Math.max(1, Math.min(500, Math.round(totalLessons)));
  const safeStep = Math.max(1, Math.min(safeTotal, Math.round(perStage)));
  const stages: StageMeta[] = [];
  let unit = 1;
  for (let start = 1; start <= safeTotal; start += safeStep) {
    const end = Math.min(safeTotal, start + safeStep - 1);
    stages.push({
      unit,
      name: `Unit ${unit}`,
      subtitle: `Lesson ${start}–${end}`,
      range: [start, end],
    });
    unit += 1;
  }
  return stages;
}

/**
 * 内置默认教材与示范文章配置包（可随时在配置或界面中增删改，或替换为任意自定义英语教材）
 */
export const DEFAULT_BOOKS: BookMeta[] = [
  {
    id: 'nce-1',
    shortName: '新概念 1',
    name: '第一册 · 英语初阶',
    enName: 'First Things First',
    totalLessons: 144,
    description: '日常交际对话与基础语法入门',
    stages: [
      { unit: 1, name: 'Stage 1 · 语音与日常问候', subtitle: 'Lesson 1–36', range: [1, 36] },
      { unit: 2, name: 'Stage 2 · 场景交际与动词时态', subtitle: 'Lesson 37–72', range: [37, 72] },
      { unit: 3, name: 'Stage 3 · 过去时与生活表达', subtitle: 'Lesson 73–108', range: [73, 108] },
      { unit: 4, name: 'Stage 4 · 复合句与初阶综合', subtitle: 'Lesson 109–144', range: [109, 144] },
    ],
  },
  {
    id: 'nce-2',
    shortName: '新概念 2',
    name: '第二册 · 实践与进步',
    enName: 'Practice and Progress',
    totalLessons: 96,
    description: '构建核心英语语法骨架与经典短文',
    stages: [
      { unit: 1, name: 'Stage 1 · 基础筑基', subtitle: 'Lesson 1–24', range: [1, 24] },
      { unit: 2, name: 'Stage 2 · 进阶突破', subtitle: 'Lesson 25–48', range: [25, 48] },
      { unit: 3, name: 'Stage 3 · 高阶熟练', subtitle: 'Lesson 49–72', range: [49, 72] },
      { unit: 4, name: 'Stage 4 · 融会贯通', subtitle: 'Lesson 73–96', range: [73, 96] },
    ],
  },
  {
    id: 'nce-3',
    shortName: '新概念 3',
    name: '第三册 · 培养技能',
    enName: 'Developing Skills',
    totalLessons: 60,
    description: '高阶词汇、复杂长难句与段落写作精炼',
    stages: [
      { unit: 1, name: 'Unit 1 · 叙事与句式拓展', subtitle: 'Lesson 1–20', range: [1, 20] },
      { unit: 2, name: 'Unit 2 · 修辞与复杂从句', subtitle: 'Lesson 21–40', range: [21, 40] },
      { unit: 3, name: 'Unit 3 · 深度议论与精炼表达', subtitle: 'Lesson 41–60', range: [41, 60] },
    ],
  },
  {
    id: 'nce-4',
    shortName: '新概念 4',
    name: '第四册 · 流利英语',
    enName: 'Fluency in English',
    totalLessons: 48,
    description: '人文社科原版名篇精读与地道母语流利度',
    stages: [
      { unit: 1, name: 'Unit 1 · 科学探索与人类文明', subtitle: 'Lesson 1–12', range: [1, 12] },
      { unit: 2, name: 'Unit 2 · 社会观察与自然哲学', subtitle: 'Lesson 13–24', range: [13, 24] },
      { unit: 3, name: 'Unit 3 · 经济、艺术与现代思潮', subtitle: 'Lesson 25–36', range: [25, 36] },
      { unit: 4, name: 'Unit 4 · 经典文论与高阶思辨', subtitle: 'Lesson 37–48', range: [37, 48] },
    ],
  },
];

export const DEFAULT_LESSONS: LessonData[] = [];

/**
 * 仅管理员后台点击“一键迁移经典新概念2上云”时按需动态加载，普通用户端首屏零加载
 */
export async function loadBuiltinNce2SeedLessons(): Promise<LessonData[]> {
  const mod = await import('./nce2Lessons.json');
  return ((mod.default ?? []) as LessonData[]).map((item) => ({
    ...item,
    grammarClozes: item.grammarClozes ?? [],
    syntaxOrders: item.syntaxOrders ?? [],
  }));
}

export const DEFAULT_CURRICULUM_CONFIG: CurriculumConfig = {
  version: 1,
  books: DEFAULT_BOOKS,
  lessons: DEFAULT_LESSONS,
};

const DEFAULT_LESSON_MAP: Record<string, LessonData> = Object.fromEntries(
  DEFAULT_LESSONS.map((l) => [makeLessonKey(l.bookId, l.id), l])
);

export function findBookMeta(books: BookMeta[], bookId: BookId): BookMeta {
  return books.find((b) => b.id === bookId) ?? books[0] ?? DEFAULT_BOOKS[0];
}

export function resolveLesson(
  books: BookMeta[],
  bookId: BookId,
  lessonId: number,
  customLessons?: Record<string, LessonData>
): LessonData | undefined {
  const key = makeLessonKey(bookId, lessonId);
  if (customLessons && customLessons[key]) {
    return customLessons[key];
  }
  if (DEFAULT_LESSON_MAP[key]) {
    return DEFAULT_LESSON_MAP[key];
  }
  const book = books.find((b) => b.id === bookId);
  if (!book || lessonId < 1 || lessonId > book.totalLessons) return undefined;

  const stage =
    book.stages.find((s) => lessonId >= s.range[0] && lessonId <= s.range[1]) ?? book.stages[0];

  return {
    bookId,
    id: lessonId,
    unit: stage?.unit ?? 1,
    title: `Lesson ${lessonId}`,
    zhTitle: `第 ${lessonId} 课（点击导入文章内容）`,
    grammarFocus: ['待导入课文'],
    isPlayable: false,
    sentences: [],
    grammarClozes: [],
    syntaxOrders: [],
  };
}

/**
 * 动态生成某本教材的全部课表（基于配置的 totalLessons + 自定义/默认课文叠加）
 */
export function getLessonsForBook(
  book: BookMeta,
  customLessons?: Record<string, LessonData>
): LessonData[] {
  const list: LessonData[] = [];
  for (let i = 1; i <= book.totalLessons; i++) {
    const key = makeLessonKey(book.id, i);
    const custom = customLessons?.[key];
    if (custom) {
      list.push(custom);
      continue;
    }
    const preset = DEFAULT_LESSON_MAP[key];
    if (preset) {
      list.push(preset);
      continue;
    }
    const stage =
      book.stages.find((s) => i >= s.range[0] && i <= s.range[1]) ?? book.stages[0];
    list.push({
      bookId: book.id,
      id: i,
      unit: stage?.unit ?? 1,
      title: `Lesson ${i}`,
      zhTitle: `第 ${i} 课（点击导入文章内容）`,
      grammarFocus: ['待导入课文'],
      isPlayable: false,
      sentences: [],
      grammarClozes: [],
      syntaxOrders: [],
    });
  }
  return list;
}

/**
 * 获取当前所有教材下的全部已就绪可学课文
 */
export function getAllReadyLessons(
  books: BookMeta[],
  customLessons?: Record<string, LessonData>
): LessonData[] {
  const ready: LessonData[] = [];
  for (const book of books) {
    const lessons = getLessonsForBook(book, customLessons);
    for (const l of lessons) {
      if (l.isPlayable) ready.push(l);
    }
  }
  return ready;
}

/**
 * 解析整套外部教材配置包 JSON（books + lessons）
 */
export function parseCurriculumConfig(raw: string): CurriculumConfig {
  const parsed = JSON.parse(raw) as Partial<CurriculumConfig>;
  if (!Array.isArray(parsed.books) || parsed.books.length === 0) {
    throw new Error('配置包格式无效：必须包含非空的 books 教材数组');
  }

  const books: BookMeta[] = parsed.books.map((b, idx) => {
    if (!b || typeof b.id !== 'string' || !b.id.trim()) {
      throw new Error(`第 ${idx + 1} 本教材缺少有效的字符串 id`);
    }
    const totalLessons = Math.max(1, Math.min(500, Number(b.totalLessons) || 10));
    const stages =
      Array.isArray(b.stages) && b.stages.length > 0
        ? b.stages
        : buildAutoStages(totalLessons, Math.min(20, totalLessons));

    return {
      id: b.id.trim(),
      shortName: (b.shortName || b.name || b.id).trim(),
      name: (b.name || b.shortName || b.id).trim(),
      enName: (b.enName || '').trim(),
      totalLessons,
      description: (b.description || '').trim(),
      stages,
    };
  });

  const lessons: LessonData[] = Array.isArray(parsed.lessons)
    ? parsed.lessons
        .filter((l) => l && typeof l.bookId === 'string' && typeof l.id === 'number')
        .map((l) => ({
          ...l,
          isPlayable: Array.isArray(l.sentences) && l.sentences.length > 0,
          grammarFocus: Array.isArray(l.grammarFocus) ? l.grammarFocus : [],
          grammarClozes: Array.isArray(l.grammarClozes) ? l.grammarClozes : [],
          syntaxOrders: Array.isArray(l.syntaxOrders) ? l.syntaxOrders : [],
        }))
    : [];

  return {
    version: parsed.version ?? 1,
    books,
    lessons,
  };
}

export function buildExportCurriculumConfig(
  books: BookMeta[],
  customLessons: Record<string, LessonData>
): CurriculumConfig {
  return {
    version: 1,
    books,
    lessons: getAllReadyLessons(books, customLessons),
  };
}
