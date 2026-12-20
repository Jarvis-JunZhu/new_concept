import { adminTranslateSentences } from './cloudApi';

/**
 * 零配置英译中自动翻译引擎：
 * 1. 内置英语口语与教材高频短句地道译法，避免无上下文机翻闹笑话（如 Pardon? -> 赦免?）；
 * 2. 优先整篇带上下文批量翻译（Google GTX），质量远高于孤立单句；
 * 3. 若整篇行数不匹配或网络异常，自动回退逐句翻译（Google GTX -> MyMemory）。
 */

const COMMON_PHRASE_MAP: Record<string, string> = {
  'pardon': '对不起，请再说一遍。',
  'pardon me': '对不起，请再说一遍。',
  'excuse me': '对不起，打扰一下。',
  'yes': '什么事？',
  'sorry': '对不起。',
  'sorry sir': '对不起，先生。',
  'thank you': '谢谢你。',
  'thank you sir': '谢谢您，先生。',
  'thank you very much': '非常感谢。',
  'thanks': '谢谢。',
  'you are welcome': '不客气。',
  'not at all': '不客气。',
  'good morning': '早上好。',
  'good afternoon': '下午好。',
  'good evening': '晚上好。',
  'good night': '晚安。',
  'nice to meet you': '很高兴见到你。',
  'how do you do': '你好！',
  'how are you': '你好吗？',
  'how are you today': '你今天好吗？',
  'i am fine thank you': '我很好，谢谢。',
  'listen to the tape then answer this question': '听录音，然后回答这个问题。',
  'is this it': '是这个吗？',
  'yes it is': '是的，就是它。',
  'no it isnt': '不，不是的。',
  'no it is not': '不，不是的。',
};

function matchBuiltinTranslation(en: string): string | null {
  const trimmed = en.trim();
  if (!trimmed) return '';

  // Lesson 1 / Lesson 12 -> 第 1 课 / 第 12 课
  const lessonMatch = /^lesson\s+(\d+)\.?$/i.exec(trimmed);
  if (lessonMatch) {
    return `第 ${lessonMatch[1]} 课`;
  }

  const norm = trimmed
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[.,!?;:"“”()[\]{}—–-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (COMMON_PHRASE_MAP[norm]) {
    const base = COMMON_PHRASE_MAP[norm];
    if (trimmed.endsWith('?') && !base.endsWith('？') && !base.endsWith('?')) {
      return base.replace(/[。！!.]$/, '') + '？';
    }
    return base;
  }
  return null;
}

async function translateSingleViaGtx(text: string): Promise<string | null> {
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=${encodeURIComponent(
      text
    )}`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = (await res.json()) as unknown[];
    const segments = data?.[0];
    if (!Array.isArray(segments)) return null;
    const joined = segments
      .map((item) => (Array.isArray(item) && typeof item[0] === 'string' ? item[0] : ''))
      .join('')
      .trim();
    return joined || null;
  } catch {
    return null;
  }
}

async function translateSingleViaMyMemory(text: string): Promise<string | null> {
  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
      text
    )}&langpair=en|zh-CN`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      responseData?: { translatedText?: string };
    };
    const translated = data?.responseData?.translatedText?.trim();
    return translated || null;
  } catch {
    return null;
  }
}

export async function translateEnSentenceToZh(en: string): Promise<string> {
  const clean = en.trim();
  if (!clean) return '';

  const builtin = matchBuiltinTranslation(clean);
  if (builtin !== null) return builtin;

  const gtx = await translateSingleViaGtx(clean);
  if (gtx) return gtx;

  const mm = await translateSingleViaMyMemory(clean);
  if (mm) return mm;

  throw new Error('自动翻译请求失败，请检查网络连接或稍后重试');
}

/**
 * 批量翻译多句英文：
 * 优先整篇带上下文一次翻译（大幅提升口语语境准确度），高频短句优先使用地道词典；
 * 若整篇返回行数不对齐则自动降级为 3 路并发逐句翻译。
 */
export async function translateEnSentencesBatch(
  sentences: string[],
  onProgress?: (done: number, total: number, index: number, zh: string) => void,
  options?: { adminKey?: string; title?: string }
): Promise<string[]> {
  const results = new Array<string>(sentences.length).fill('');
  const total = sentences.length;
  if (total === 0) return results;

  // 0. 管理员后台优先调用云端 Agnes AI 大模型整篇语境翻译
  if (options?.adminKey?.trim()) {
    try {
      const llmResults = await adminTranslateSentences(
        options.adminKey,
        sentences,
        options.title
      );
      if (Array.isArray(llmResults) && llmResults.length === total) {
        for (let i = 0; i < total; i++) {
          const finalZh = llmResults[i]?.trim() || matchBuiltinTranslation(sentences[i]) || '';
          results[i] = finalZh;
          onProgress?.(i + 1, total, i, finalZh);
        }
        return results;
      }
    } catch {
      // 未配置 AGNES_API_KEY 或接口异常时，自动回退免费翻译
    }
  }

  // 1. 先尝试整篇带上下文翻译（单次请求，上下文连贯，且长度受控 <= 2500 字符）
  const joined = sentences.map((s) => s.trim().replace(/\r?\n+/g, ' ')).join('\n');
  if (joined.length > 0 && joined.length <= 2500) {
    const batchZh = await translateSingleViaGtx(joined);
    if (batchZh) {
      const lines = batchZh.split(/\r?\n/).map((l) => l.trim());
      if (lines.length === total && lines.every((l, idx) => !sentences[idx].trim() || l.length > 0)) {
        for (let i = 0; i < total; i++) {
          const builtin = matchBuiltinTranslation(sentences[i]);
          const finalZh = builtin !== null ? builtin : lines[i];
          results[i] = finalZh;
          onProgress?.(i + 1, total, i, finalZh);
        }
        return results;
      }
    }
  }

  // 2. 降级为 3 路小并发逐句翻译
  let done = 0;
  const concurrency = 3;
  let cursor = 0;

  const worker = async () => {
    while (cursor < total) {
      const idx = cursor++;
      const text = sentences[idx]?.trim() ?? '';
      if (!text) {
        done++;
        onProgress?.(done, total, idx, '');
        continue;
      }
      const zh = await translateEnSentenceToZh(text);
      results[idx] = zh;
      done++;
      onProgress?.(done, total, idx, zh);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, total) }, () => worker()));
  return results;
}
