/**
 * 两级音频缓存：内存 ObjectURL Map + IndexedDB Blob 持久化
 * 同一音色 + 同一句子命中缓存时直接秒播，无需再次调用 Kokoro-82M 推理
 */
const DB_NAME = 'nce2_kokoro_audio_cache_v1';
const STORE_NAME = 'audio_blobs';
export const REAL_AUDIO_VOICE_KEY = '__imported_real_audio__';
export const CLOUD_AUDIO_VOICE_KEY = '__cloud_audio__';

const memoryUrlCache = new Map<string, string>();
const memoryBlobCache = new Map<string, Blob>();
let dbPromise: Promise<IDBDatabase> | null = null;
const cacheListeners = new Set<(count: number) => void>();

export function subscribeAudioCacheCount(listener: (count: number) => void): () => void {
  cacheListeners.add(listener);
  void getCachedAudioCount().then(listener);
  return () => {
    cacheListeners.delete(listener);
  };
}

function notifyCacheCount(): void {
  void getCachedAudioCount().then((count) => {
    cacheListeners.forEach((fn) => fn(count));
  });
}

function makeKey(voiceId: string, text: string): string {
  return `${voiceId}::${text.trim()}`;
}

function makeRealAudioKey(text: string, audioUrl?: string): string {
  const trimmedUrl = audioUrl?.trim();
  if (trimmedUrl) {
    return makeKey(CLOUD_AUDIO_VOICE_KEY, trimmedUrl);
  }
  return makeKey(REAL_AUDIO_VOICE_KEY, text);
}

function openCacheDb(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function getCachedUrlByKey(key: string): Promise<string | null> {
  const memUrl = memoryUrlCache.get(key);
  if (memUrl) return memUrl;

  try {
    const db = await openCacheDb();
    const blob = await new Promise<Blob | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result as Blob | undefined);
      req.onerror = () => reject(req.error);
    });
    if (blob) {
      const url = URL.createObjectURL(blob);
      memoryUrlCache.set(key, url);
      memoryBlobCache.set(key, blob);
      return url;
    }
  } catch {
    // 忽略 IndexedDB 异常
  }
  return null;
}

export async function getCachedAudioUrl(voiceId: string, text: string): Promise<string | null> {
  return getCachedUrlByKey(makeKey(voiceId, text));
}

async function getCachedBlobByKey(key: string): Promise<Blob | null> {
  const memBlob = memoryBlobCache.get(key);
  if (memBlob) return memBlob;

  try {
    const db = await openCacheDb();
    const blob = await new Promise<Blob | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result as Blob | undefined);
      req.onerror = () => reject(req.error);
    });
    if (blob) {
      memoryBlobCache.set(key, blob);
      if (!memoryUrlCache.has(key)) {
        memoryUrlCache.set(key, URL.createObjectURL(blob));
      }
      return blob;
    }
  } catch {
    // 忽略异常
  }
  return null;
}

export async function getCachedAudioBlob(voiceId: string, text: string): Promise<Blob | null> {
  return getCachedBlobByKey(makeKey(voiceId, text));
}

async function setCachedBlobByKey(key: string, blob: Blob): Promise<string> {
  const prevUrl = memoryUrlCache.get(key);
  if (prevUrl) URL.revokeObjectURL(prevUrl);
  const url = URL.createObjectURL(blob);
  memoryUrlCache.set(key, url);
  memoryBlobCache.set(key, blob);

  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(blob, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // 忽略持久化失败，内存缓存仍生效
  }
  notifyCacheCount();
  return url;
}

export async function setCachedAudioBlob(
  voiceId: string,
  text: string,
  blob: Blob
): Promise<string> {
  return setCachedBlobByKey(makeKey(voiceId, text), blob);
}

export async function setRealAudioBlob(
  text: string,
  blob: Blob,
  audioUrl?: string
): Promise<string> {
  return setCachedBlobByKey(makeRealAudioKey(text, audioUrl), blob);
}

export async function getRealAudioUrl(text: string, audioUrl?: string): Promise<string | null> {
  return getCachedUrlByKey(makeRealAudioKey(text, audioUrl));
}

export async function getRealAudioBlob(text: string, audioUrl?: string): Promise<Blob | null> {
  return getCachedBlobByKey(makeRealAudioKey(text, audioUrl));
}

export async function deleteRealAudioBlobs(texts: string[]): Promise<void> {
  const keys = texts.map((t) => makeKey(REAL_AUDIO_VOICE_KEY, t));
  keys.forEach((k) => {
    const u = memoryUrlCache.get(k);
    if (u) URL.revokeObjectURL(u);
    memoryUrlCache.delete(k);
    memoryBlobCache.delete(k);
  });

  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      keys.forEach((k) => store.delete(k));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // 忽略异常
  }
  notifyCacheCount();
}

export async function getCachedAudioCount(): Promise<number> {
  try {
    const db = await openCacheDb();
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.count();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return memoryUrlCache.size;
  }
}

// ======================== 音频识别工程持久化（再次打开可直接恢复微调） ========================

export interface SavedAudioProjectRow {
  en: string;
  zh: string;
  startSec: number;
  endSec: number;
  matchedOriginalEn?: string;
}

export interface SavedAudioProject {
  bookId: string;
  lessonId: number;
  fileName: string;
  alignMode: 'asr' | 'existing';
  audioBlob: Blob;
  whisperChunks: Array<{ text: string; timestamp: [number, number | null] }>;
  rows: SavedAudioProjectRow[];
  updatedAt: number;
}

function makeAudioProjectKey(bookId: string, lessonId: number): string {
  return `__audio_project__::${bookId}::${lessonId}`;
}

export async function saveAudioProject(project: SavedAudioProject): Promise<void> {
  const key = makeAudioProjectKey(project.bookId, project.lessonId);
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(project, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // 忽略持久化异常
  }
}

export async function getAudioProject(
  bookId: string,
  lessonId: number
): Promise<SavedAudioProject | null> {
  const key = makeAudioProjectKey(bookId, lessonId);
  try {
    const db = await openCacheDb();
    const res = await new Promise<SavedAudioProject | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result as SavedAudioProject | undefined);
      req.onerror = () => reject(req.error);
    });
    if (res && res.audioBlob instanceof Blob && Array.isArray(res.rows)) {
      return res;
    }
  } catch {
    // 忽略异常
  }
  return null;
}

export async function deleteAudioProject(bookId: string, lessonId: number): Promise<void> {
  const key = makeAudioProjectKey(bookId, lessonId);
  try {
    const db = await openCacheDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // 忽略异常
  }
}
