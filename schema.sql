-- Cloudflare D1 数据库初始化脚本
-- 执行命令：npx wrangler d1 execute echostudio-db --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  short_name TEXT NOT NULL,
  name TEXT NOT NULL,
  en_name TEXT NOT NULL DEFAULT '',
  total_lessons INTEGER NOT NULL DEFAULT 20,
  description TEXT NOT NULL DEFAULT '',
  stages_json TEXT NOT NULL DEFAULT '[]',
  is_published INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 100,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lessons (
  book_id TEXT NOT NULL,
  lesson_id INTEGER NOT NULL,
  unit INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  zh_title TEXT NOT NULL DEFAULT '',
  grammar_focus_json TEXT NOT NULL DEFAULT '[]',
  sentences_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (book_id, lesson_id)
);

CREATE INDEX IF NOT EXISTS idx_lessons_book_id ON lessons(book_id, lesson_id);
CREATE INDEX IF NOT EXISTS idx_books_published ON books(is_published, sort_order);
