// 兼容层：所有教材与课文配置已抽离至 src/config/curriculum.ts
export {
  DEFAULT_BOOKS as BOOK_METAS,
  DEFAULT_LESSONS as ALL_LESSONS,
  findBookMeta,
  resolveLesson,
  getLessonsForBook,
  getAllReadyLessons,
  buildAutoStages,
  makeLessonKey,
} from '../config/curriculum';
