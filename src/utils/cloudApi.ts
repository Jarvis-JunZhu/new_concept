import type { BookMeta, LessonData } from '../types/lesson';

export interface CloudBookMeta extends BookMeta {
  isPublished: boolean;
  sortOrder: number;
  readyCount: number;
  updatedAt: number;
}

export interface CloudHealth {
  ok: boolean;
  hasDb: boolean;
  hasBucket: boolean;
  hasAdminKey: boolean;
}

const ADMIN_KEY_STORAGE = 'echostudio_admin_key_v1';

export function getSavedAdminKey(): string {
  try {
    return sessionStorage.getItem(ADMIN_KEY_STORAGE) ?? '';
  } catch {
    return '';
  }
}

export function setSavedAdminKey(key: string): void {
  try {
    if (key.trim()) {
      sessionStorage.setItem(ADMIN_KEY_STORAGE, key.trim());
    } else {
      sessionStorage.removeItem(ADMIN_KEY_STORAGE);
    }
  } catch {
    // 忽略异常
  }
}

async function parseJsonSafe<T>(res: Response): Promise<T> {
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`云端服务返回异常 (${res.status})`);
  }
  if (!res.ok) {
    const errMsg =
      (data as { error?: string } | null)?.error || `云端请求失败 (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export async function checkCloudHealth(): Promise<CloudHealth> {
  const res = await fetch('/api/health');
  return parseJsonSafe<CloudHealth>(res);
}

/** 普通用户：获取云端已发布的全部教材清单 */
export async function fetchCloudBooks(): Promise<CloudBookMeta[]> {
  const res = await fetch('/api/cloud/books');
  const data = await parseJsonSafe<{ books: CloudBookMeta[] }>(res);
  return data.books ?? [];
}

/** 普通用户：勾选某本教材后，按需从云端拉取整本教材元数据与全部课文 */
export async function fetchCloudBookBundle(
  bookId: string
): Promise<{ book: CloudBookMeta; lessons: LessonData[] }> {
  const res = await fetch(`/api/cloud/books/${encodeURIComponent(bookId)}/lessons`);
  return parseJsonSafe<{ book: CloudBookMeta; lessons: LessonData[] }>(res);
}

// ======================== 管理员接口 ========================

function adminHeaders(adminKey: string, extra?: Record<string, string>): HeadersInit {
  return {
    'X-Admin-Key': adminKey.trim(),
    ...extra,
  };
}

export async function verifyAdminKey(adminKey: string): Promise<boolean> {
  const res = await fetch('/api/admin/verify', {
    method: 'POST',
    headers: adminHeaders(adminKey),
  });
  await parseJsonSafe<{ ok: boolean }>(res);
  setSavedAdminKey(adminKey);
  return true;
}

export async function adminFetchBooks(adminKey: string): Promise<CloudBookMeta[]> {
  const res = await fetch('/api/admin/books', {
    headers: adminHeaders(adminKey),
  });
  const data = await parseJsonSafe<{ books: CloudBookMeta[] }>(res);
  return data.books ?? [];
}

export async function adminSaveBook(
  adminKey: string,
  book: BookMeta & { isPublished?: boolean; sortOrder?: number }
): Promise<void> {
  const res = await fetch('/api/admin/books', {
    method: 'POST',
    headers: adminHeaders(adminKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(book),
  });
  await parseJsonSafe<{ ok: boolean }>(res);
}

export async function adminDeleteBook(adminKey: string, bookId: string): Promise<void> {
  const res = await fetch(`/api/admin/books/${encodeURIComponent(bookId)}`, {
    method: 'DELETE',
    headers: adminHeaders(adminKey),
  });
  await parseJsonSafe<{ ok: boolean }>(res);
}

export async function adminFetchBookLessons(
  adminKey: string,
  bookId: string
): Promise<LessonData[]> {
  const res = await fetch(`/api/admin/books/${encodeURIComponent(bookId)}/lessons`, {
    headers: adminHeaders(adminKey),
  });
  const data = await parseJsonSafe<{ lessons: LessonData[] }>(res);
  return data.lessons ?? [];
}

export async function adminSaveLessons(
  adminKey: string,
  lessons: LessonData[]
): Promise<number> {
  const res = await fetch('/api/admin/lessons', {
    method: 'POST',
    headers: adminHeaders(adminKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ lessons }),
  });
  const data = await parseJsonSafe<{ ok: boolean; count: number }>(res);
  return data.count ?? lessons.length;
}

export async function adminDeleteLesson(
  adminKey: string,
  bookId: string,
  lessonId: number
): Promise<void> {
  const res = await fetch(
    `/api/admin/lessons/${encodeURIComponent(bookId)}/${lessonId}`,
    {
      method: 'DELETE',
      headers: adminHeaders(adminKey),
    }
  );
  await parseJsonSafe<{ ok: boolean }>(res);
}

/** 管理员上传单句/单段音频到 R2，返回持久化 URL（/api/audio/...） */
export async function adminUploadAudioSlice(
  adminKey: string,
  blob: Blob,
  bookId: string,
  lessonId: number,
  sentenceIndex: number
): Promise<string> {
  const ext = blob.type.includes('mpeg') ? 'mp3' : 'wav';
  const form = new FormData();
  form.append('file', new File([blob], `s${sentenceIndex}.${ext}`, { type: blob.type || 'audio/wav' }));
  form.append('bookId', bookId);
  form.append('lessonId', String(lessonId));
  form.append('sentenceIndex', String(sentenceIndex));

  const res = await fetch('/api/admin/audio', {
    method: 'POST',
    headers: adminHeaders(adminKey),
    body: form,
  });
  const data = await parseJsonSafe<{ ok: boolean; url: string }>(res);
  return data.url;
}

/** 管理员调用云端大模型代理（Agnes AI）整篇语境翻译 */
export async function adminTranslateSentences(
  adminKey: string,
  sentences: string[],
  title?: string
): Promise<string[]> {
  const res = await fetch('/api/admin/translate', {
    method: 'POST',
    headers: adminHeaders(adminKey, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ sentences, title }),
  });
  const data = await parseJsonSafe<{ ok: boolean; translations: string[] }>(res);
  return data.translations ?? [];
}

/** 管理员安全清理 R2 中未被 D1 引用的历史孤儿音频 */
export async function adminCleanupLegacyR2Audio(
  adminKey: string
): Promise<{ activeKeysCount: number; scanned: number; deleted: number; hasMore: boolean }> {
  const res = await fetch('/api/admin/r2/cleanup-legacy', {
    method: 'POST',
    headers: adminHeaders(adminKey),
  });
  return parseJsonSafe<{
    activeKeysCount: number;
    scanned: number;
    deleted: number;
    hasMore: boolean;
  }>(res);
}
