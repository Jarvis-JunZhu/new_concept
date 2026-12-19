export type BookId = string;
export type ThemeMode = 'dark' | 'paper';

export interface StageMeta {
  unit: number;
  name: string;
  subtitle: string;
  range: [number, number];
}

export interface BookMeta {
  id: BookId;
  shortName: string;
  name: string;
  enName: string;
  totalLessons: number;
  description: string;
  stages: StageMeta[];
}

export interface CurriculumConfig {
  version: number;
  books: BookMeta[];
  lessons: LessonData[];
}
export type AccentType = 'en-GB' | 'en-US';
export type KokoroVoiceId =
  | 'bf_emma'
  | 'bf_isabella'
  | 'bm_george'
  | 'bm_lewis'
  | 'af_heart'
  | 'af_bella'
  | 'am_michael'
  | 'am_adam';

export interface VoiceOption {
  id: KokoroVoiceId;
  label: string;
  accent: AccentType;
  gender: '女声' | '男声';
}

export const KOKORO_VOICES: VoiceOption[] = [
  { id: 'bf_emma', label: 'Emma (英音女声)', accent: 'en-GB', gender: '女声' },
  { id: 'bm_george', label: 'George (英音男声)', accent: 'en-GB', gender: '男声' },
  { id: 'bf_isabella', label: 'Isabella (英音女声)', accent: 'en-GB', gender: '女声' },
  { id: 'bm_lewis', label: 'Lewis (英音男声)', accent: 'en-GB', gender: '男声' },
  { id: 'af_heart', label: 'Heart (美音女声)', accent: 'en-US', gender: '女声' },
  { id: 'am_michael', label: 'Michael (美音男声)', accent: 'en-US', gender: '男声' },
  { id: 'af_bella', label: 'Bella (美音女声)', accent: 'en-US', gender: '女声' },
  { id: 'am_adam', label: 'Adam (美音男声)', accent: 'en-US', gender: '男声' },
];

export type StageType = 'dictation' | 'grammar' | 'recall' | 'boss';
export type StudioMode = 'warmup' | 'listen' | 'dictation' | 'shadowing';
export type GradeRank = 'S' | 'A' | 'B' | 'C';

export interface SentenceItem {
  id: string;
  en: string;
  zh: string;
  /** 盲听挖空提示词索引（可选，用于关键词听写模式，整句模式则全盲） */
  keyWords?: string[];
  /** 预留真实音频切片 URL 或整篇原版 MP3 URL */
  audioUrl?: string;
  /** 当 audioUrl 指向整篇原版 MP3 时，本句的起止时间（秒） */
  startSec?: number;
  endSec?: number;
}

export interface GrammarClozeItem {
  id: string;
  /** 用 ___ 表示挖空位置 */
  promptEn: string;
  zh: string;
  /** 词根或语法提示，如 "(go - 一般过去时)" */
  hint: string;
  /** 允许的正确答案（支持多种等价形式，如缩写或同义） */
  answers: string[];
  grammarTag: string;
  explanation: string;
}

export interface SyntaxOrderItem {
  id: string;
  zh: string;
  /** 正确语序的短语块 */
  chunks: string[];
  grammarTag: string;
  explanation: string;
}

export interface LessonData {
  /** 全局唯一键，格式 `${bookId}-${id}` 或兼容旧数据 */
  bookId: BookId;
  id: number;
  unit: number;
  title: string;
  zhTitle: string;
  grammarFocus: string[];
  isPlayable: boolean;
  isBossCheckpoint?: boolean;
  audioUrl?: string;
  sentences: SentenceItem[];
  grammarClozes: GrammarClozeItem[];
  syntaxOrders: SyntaxOrderItem[];
}

export interface StageRecord {
  completed: boolean;
  bestAccuracy: number; // 0 - 100
  stars: 0 | 1 | 2 | 3;
  lastAttemptAt?: number;
}

export interface LessonProgress {
  bookId: BookId;
  lessonId: number;
  unlocked: boolean;
  stages: Record<StageType, StageRecord>;
  /** 四步学习工作台完成进度（预热 / 盲听 / 盲写 / 复读精练） */
  studioProgress?: Partial<Record<StudioMode, boolean>>;
  rank?: GradeRank;
  /** 下次艾宾浩斯复习时间戳 */
  nextReviewAt?: number;
  /** 当前复习间隔索引 (0..5 -> 1,2,4,7,15,30天) */
  srsStep: number;
}

export type MistakeCategory = '拼写失误' | '时态与语态' | '固定搭配' | '语序与句型';

export interface MistakeRecord {
  id: string;
  bookId: BookId;
  lessonId: number;
  stage: StageType;
  category: MistakeCategory;
  grammarTag: string;
  prompt: string;
  expected: string;
  actual: string;
  explanation: string;
  createdAt: number;
  reviewCount: number;
  nextReviewAt: number;
}

export interface SavedWord {
  id: string;
  word: string;
  contextEn: string;
  contextZh: string;
  bookId: BookId;
  lessonId: number;
  createdAt: number;
}

export interface UserStats {
  totalDictatedWords: number;
  totalListeningSeconds: number;
  streakDays: number;
  lastStudyDate: string; // YYYY-MM-DD
  /** 今日目标完成句数 */
  dailyGoal: number;
  todayCompleted: number;
  todayDate: string;
  /** 累计开口跟读句数 */
  totalSpokenCount: number;
}

export interface LastStudiedRef {
  bookId: BookId;
  lessonId: number;
  mode: StudioMode;
}

export interface AppState {
  activeBook: BookId;
  /** 可自由配置的教材列表（支持新增、修改名称/课数、删除或导入配置包） */
  books: BookMeta[];
  theme: ThemeMode;
  accent: AccentType;
  voiceId: KokoroVoiceId;
  speechRate: number;
  soundFxEnabled: boolean;
  lastStudied: LastStudiedRef;
  /** key 格式为 `${bookId}::${lessonId}` */
  progress: Record<string, LessonProgress>;
  /** 各课口语跟读历史最高分 (0-100) */
  speakingBestScores: Record<string, number>;
  mistakes: MistakeRecord[];
  savedWords: SavedWord[];
  stats: UserStats;
  /** 用户导入/修改的课文内容，key 格式为 `${bookId}::${lessonId}` */
  customLessons: Record<string, LessonData>;
}
