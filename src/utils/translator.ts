/**
 * 零配置英译中自动翻译引擎：
 * 优先调用公开免 Key 翻译接口（Google GTX -> MyMemory 自动兜底），
 * 支持逐句批量翻译并实时回调进度，翻译结果可直接人工微调。
 */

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

  const gtx = await translateSingleViaGtx(clean);
  if (gtx) return gtx;

  const mm = await translateSingleViaMyMemory(clean);
  if (mm) return mm;

  throw new Error('自动翻译请求失败，请检查网络连接或稍后重试');
}

/**
 * 批量翻译多句英文，支持实时进度回调，避免并发过高被限流
 */
export async function translateEnSentencesBatch(
  sentences: string[],
  onProgress?: (done: number, total: number, index: number, zh: string) => void
): Promise<string[]> {
  const results = new Array<string>(sentences.length).fill('');
  const total = sentences.length;
  let done = 0;

  // 控制 3 路小并发，既快又稳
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
