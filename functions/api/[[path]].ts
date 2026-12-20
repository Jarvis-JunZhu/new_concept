// Cloudflare Pages Function: 统一处理云端教材、课文与 R2 音频存储接口

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<{ success: boolean }>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<unknown[]>;
}

interface R2ObjectBody {
  body: ReadableStream;
  size: number;
  httpMetadata?: { contentType?: string };
  writeHttpMetadata(headers: Headers): void;
}

interface R2ListResult {
  objects: Array<{ key: string }>;
  truncated: boolean;
  cursor?: string;
}

interface R2Bucket {
  get(key: string, options?: { range?: { offset?: number; length?: number; suffix?: number } }): Promise<R2ObjectBody | null>;
  head?(key: string): Promise<{ size: number; httpMetadata?: { contentType?: string }; writeHttpMetadata(headers: Headers): void } | null>;
  put(key: string, value: ArrayBuffer | ReadableStream | string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  delete?(keys: string | string[]): Promise<void>;
  list?(options?: { limit?: number; cursor?: string; prefix?: string }): Promise<R2ListResult>;
}

function extractR2KeyFromAudioUrl(audioUrl?: string): string | null {
  if (!audioUrl || typeof audioUrl !== 'string') return null;
  if (!audioUrl.startsWith('/api/audio/')) return null;
  try {
    return decodeURIComponent(audioUrl.slice('/api/audio/'.length));
  } catch {
    return null;
  }
}

async function deleteR2KeysBatch(bucket: R2Bucket | undefined, keys: string[]): Promise<number> {
  if (!bucket || typeof bucket.delete !== 'function' || keys.length === 0) return 0;
  const unique = Array.from(new Set(keys.filter(Boolean)));
  let deleted = 0;
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    await bucket.delete(chunk);
    deleted += chunk.length;
  }
  return deleted;
}

interface Env {
  DB?: D1Database;
  AUDIO_BUCKET?: R2Bucket;
  ADMIN_KEY?: string;
  ADMIN_KEY_HASH?: string;
  AGNES_API_KEY?: string;
  LLM_API_KEY?: string;
  LLM_BASE_URL?: string;
  LLM_MODEL?: string;
}

interface EventContext {
  request: Request;
  env: Env;
  params: { path?: string | string[] };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) {
    s += bytes[i].toString(16).padStart(2, '0');
  }
  return s;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ba = enc.encode(a);
  const bb = enc.encode(b);
  if (ba.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

async function verifyPasswordHash(provided: string, storedHash: string): Promise<boolean> {
  const trimmed = storedHash.trim();
  const enc = new TextEncoder();

  // 标准格式：pbkdf2-sha256$<iterations>$<salt_hex>$<hash_hex>
  if (trimmed.startsWith('pbkdf2-sha256$')) {
    const parts = trimmed.split('$');
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    const saltHex = parts[2];
    const expectedHex = parts[3].toLowerCase();
    if (!Number.isFinite(iterations) || iterations < 1000 || !saltHex || !expectedHex) {
      return false;
    }
    const salt = hexToBytes(saltHex);
    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      enc.encode(provided),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const bits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt,
        iterations,
      },
      keyMaterial,
      256
    );
    return timingSafeEqualStr(bytesToHex(new Uint8Array(bits)), expectedHex);
  }

  // 兼容纯 SHA-256 hex
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(provided));
  return timingSafeEqualStr(bytesToHex(new Uint8Array(digest)), trimmed.toLowerCase());
}

async function verifyAdmin(request: Request, env: Env): Promise<Response | null> {
  const configuredPlain = env.ADMIN_KEY?.trim();
  const configuredHash = env.ADMIN_KEY_HASH?.trim();

  if (!configuredPlain && !configuredHash) {
    return jsonResponse(
      { error: '云端未配置 ADMIN_KEY 或 ADMIN_KEY_HASH，请先在 wrangler.toml 或 Cloudflare 控制台设置管理员密钥' },
      500
    );
  }

  const provided = request.headers.get('X-Admin-Key')?.trim();
  if (!provided) {
    return jsonResponse({ error: '管理员密钥无效或无权限' }, 401);
  }

  if (configuredPlain) {
    if (!timingSafeEqualStr(provided, configuredPlain)) {
      return jsonResponse({ error: '管理员密钥无效或无权限' }, 401);
    }
    return null;
  }

  const ok = await verifyPasswordHash(provided, configuredHash!);
  if (!ok) {
    return jsonResponse({ error: '管理员密钥无效或无权限' }, 401);
  }
  return null;
}

function mapBookRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    shortName: String(row.short_name ?? ''),
    name: String(row.name ?? ''),
    enName: String(row.en_name ?? ''),
    totalLessons: Number(row.total_lessons ?? 20),
    description: String(row.description ?? ''),
    stages: JSON.parse(String(row.stages_json ?? '[]')),
    isPublished: Number(row.is_published ?? 1) === 1,
    sortOrder: Number(row.sort_order ?? 100),
    readyCount: Number(row.ready_count ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function mapLessonRow(row: Record<string, unknown>) {
  return {
    bookId: String(row.book_id),
    id: Number(row.lesson_id),
    unit: Number(row.unit ?? 1),
    title: String(row.title ?? ''),
    zhTitle: String(row.zh_title ?? ''),
    grammarFocus: JSON.parse(String(row.grammar_focus_json ?? '[]')),
    isPlayable: true,
    sentences: JSON.parse(String(row.sentences_json ?? '[]')),
    grammarClozes: [],
    syntaxOrders: [],
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export async function onRequest(context: EventContext): Promise<Response> {
  const { request, env } = context;
  const url = new URL(request.url);
  const subPath = url.pathname.replace(/^\/api\/?/, '');
  const method = request.method.toUpperCase();

  // 1. 音频文件流式读取（R2，支持 GET/HEAD 与 Range，支持移动端 Safari 播放）
  if (subPath.startsWith('audio/') && (method === 'GET' || method === 'HEAD')) {
    if (!env.AUDIO_BUCKET) {
      return jsonResponse({ error: 'R2 AUDIO_BUCKET 未绑定' }, 503);
    }
    const key = decodeURIComponent(subPath.slice('audio/'.length));

    if (method === 'HEAD') {
      const meta =
        typeof env.AUDIO_BUCKET.head === 'function'
          ? await env.AUDIO_BUCKET.head(key)
          : await env.AUDIO_BUCKET.get(key);
      if (!meta) return new Response(null, { status: 404 });
      const headers = new Headers();
      meta.writeHttpMetadata(headers);
      if (!headers.get('Content-Type')) {
        headers.set('Content-Type', key.toLowerCase().endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav');
      }
      headers.set('Content-Length', String(meta.size));
      headers.set('Accept-Ranges', 'bytes');
      headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      return new Response(null, { status: 200, headers });
    }

    const rangeHeader = request.headers.get('Range');

    if (rangeHeader) {
      const m = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Number(m[2]) : undefined;
        const obj = await env.AUDIO_BUCKET.get(key, {
          range: end !== undefined ? { offset: start, length: end - start + 1 } : { offset: start },
        });
        if (!obj) return new Response('Audio not found', { status: 404 });
        const headers = new Headers();
        obj.writeHttpMetadata(headers);
        if (!headers.get('Content-Type')) headers.set('Content-Type', 'audio/wav');
        const actualEnd = end !== undefined ? Math.min(end, obj.size - 1) : obj.size - 1;
        headers.set('Content-Range', `bytes ${start}-${actualEnd}/${obj.size}`);
        headers.set('Accept-Ranges', 'bytes');
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        return new Response(obj.body, { status: 206, headers });
      }
    }

    const obj = await env.AUDIO_BUCKET.get(key);
    if (!obj) return new Response('Audio not found', { status: 404 });
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    if (!headers.get('Content-Type')) headers.set('Content-Type', 'audio/wav');
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    return new Response(obj.body, { status: 200, headers });
  }

  // 2. 健康检查
  if (subPath === 'health' && method === 'GET') {
    return jsonResponse({
      ok: Boolean(env.DB),
      hasDb: Boolean(env.DB),
      hasBucket: Boolean(env.AUDIO_BUCKET),
      hasAdminKey: Boolean(env.ADMIN_KEY?.trim() || env.ADMIN_KEY_HASH?.trim()),
      hasLlmKey: Boolean(env.AGNES_API_KEY?.trim() || env.LLM_API_KEY?.trim()),
    });
  }

  if (!env.DB) {
    return jsonResponse(
      { error: '云端数据库 D1 尚未绑定，请先按 wrangler.toml 配置 DB 与 AUDIO_BUCKET' },
      503
    );
  }

  // 3. 普通用户公开接口：列出已发布云端教材
  if (subPath === 'cloud/books' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT b.*, (SELECT COUNT(*) FROM lessons l WHERE l.book_id = b.id) AS ready_count
       FROM books b
       WHERE b.is_published = 1
       ORDER BY b.sort_order ASC, b.updated_at DESC`
    ).all();
    return jsonResponse({ books: results.map(mapBookRow) });
  }

  // 4. 普通用户公开接口：按教材 ID 拉取全部课文（勾选加载）
  const cloudBookLessonsMatch = /^cloud\/books\/([^/]+)\/lessons$/.exec(subPath);
  if (cloudBookLessonsMatch && method === 'GET') {
    const bookId = decodeURIComponent(cloudBookLessonsMatch[1]);
    const bookRow = await env.DB.prepare(
      `SELECT b.*, (SELECT COUNT(*) FROM lessons l WHERE l.book_id = b.id) AS ready_count
       FROM books b WHERE b.id = ? AND b.is_published = 1`
    )
      .bind(bookId)
      .first();
    if (!bookRow) {
      return jsonResponse({ error: '教材不存在或未发布' }, 404);
    }
    const { results } = await env.DB.prepare(
      `SELECT * FROM lessons WHERE book_id = ? ORDER BY lesson_id ASC`
    )
      .bind(bookId)
      .all();

    return jsonResponse({
      book: mapBookRow(bookRow),
      lessons: results.map(mapLessonRow),
    });
  }

  // ======================== 以下为管理员鉴权接口 ========================
  const authErr = await verifyAdmin(request, env);
  if (authErr) return authErr;

  if (subPath === 'admin/verify' && method === 'POST') {
    return jsonResponse({ ok: true });
  }

  // 管理员大模型整篇语境翻译接口（代理 Agnes AI / OpenAI 兼容 API，保护密钥不暴露到前端）
  if (subPath === 'admin/translate' && method === 'POST') {
    const apiKey = env.AGNES_API_KEY?.trim() || env.LLM_API_KEY?.trim();
    if (!apiKey) {
      return jsonResponse(
        { error: '云端尚未配置 AGNES_API_KEY 密钥，请先在 Cloudflare 运行时变量和密钥中添加 Secret' },
        503
      );
    }

    const body = (await request.json()) as {
      sentences?: unknown;
      title?: string;
    };
    const sentences = Array.isArray(body.sentences)
      ? body.sentences.map((s) => String(s ?? '').trim())
      : [];
    if (sentences.length === 0) {
      return jsonResponse({ error: 'sentences 不能为空' }, 400);
    }

    const baseUrl = (env.LLM_BASE_URL?.trim() || 'https://apihub.agnes-ai.com/v1').replace(/\/+$/, '');
    const model = env.LLM_MODEL?.trim() || 'agnes-3.0-flash';
    const numbered = sentences.map((s, i) => `${i + 1}. ${s}`).join('\n');
    const titleHint = body.title?.trim() ? `（课文标题：${body.title.trim()}）` : '';

    const systemPrompt =
      '你是资深《新概念英语》正版教材翻译专家。' +
      '请结合整篇对话或短文的上下文语境，将用户提供的编号英文句子逐句翻译为地道、自然、准确的简体中文（符合教材译文风格，如 "My coat and my umbrella please." 译为 "请把我的外套和雨伞给我。"，"Pardon?" 译为 "对不起，请再说一遍。"，"Number five." 译为 "五号。"）。' +
      '严格按相同编号输出（每行格式：`1. 中文译文`），总行数必须与输入完全一致，不要添加任何多余解释、前言、后记或 Markdown 代码块。';

    const llmRes = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: `${titleHint}\n${numbered}`.trim() },
        ],
      }),
    });

    const llmRaw = await llmRes.text();
    if (!llmRes.ok) {
      return jsonResponse(
        { error: `大模型翻译请求失败 (${llmRes.status}): ${llmRaw.slice(0, 200)}` },
        502
      );
    }

    let content = '';
    try {
      const llmJson = JSON.parse(llmRaw) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      content = llmJson.choices?.[0]?.message?.content?.trim() ?? '';
    } catch {
      return jsonResponse({ error: '大模型返回格式异常' }, 502);
    }

    // 清理可能包裹的 Markdown 代码块
    const cleaned = content
      .replace(/^```(?:json|text)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();

    let translations: string[] = [];

    // 优先尝试解析 JSON 数组
    if (cleaned.startsWith('[')) {
      try {
        const arr = JSON.parse(cleaned) as unknown[];
        if (Array.isArray(arr) && arr.length === sentences.length) {
          translations = arr.map((item) => String(item ?? '').trim());
        }
      } catch {
        // 回退按行解析
      }
    }

    // 按编号行解析（如 "1. 对不起，先生。"）
    if (translations.length !== sentences.length) {
      const rawLines = cleaned
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);

      const indexedMap = new Map<number, string>();
      for (const line of rawLines) {
        const m = /^(\d{1,3})\s*[.、:：)\]]\s*(.+)$/.exec(line);
        if (m) {
          const idx = Number(m[1]) - 1;
          const val = m[2].replace(/^["“]|["”]$/g, '').trim();
          if (idx >= 0 && idx < sentences.length) {
            indexedMap.set(idx, val);
          }
        }
      }

      if (indexedMap.size === sentences.length) {
        translations = sentences.map((_, i) => indexedMap.get(i) ?? '');
      } else if (rawLines.length === sentences.length) {
        translations = rawLines.map((l) =>
          l
            .replace(/^\d{1,3}\s*[.、:：)\]]\s*/, '')
            .replace(/^["“]|["”]$/g, '')
            .trim()
        );
      }
    }

    if (translations.length !== sentences.length) {
      return jsonResponse(
        { error: `大模型返回行数与原句不一致（期望 ${sentences.length} 句）` },
        502
      );
    }

    return jsonResponse({ ok: true, model, translations });
  }

  if (subPath === 'admin/books' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT b.*, (SELECT COUNT(*) FROM lessons l WHERE l.book_id = b.id) AS ready_count
       FROM books b
       ORDER BY b.sort_order ASC, b.updated_at DESC`
    ).all();
    return jsonResponse({ books: results.map(mapBookRow) });
  }

  if (subPath === 'admin/books' && method === 'POST') {
    const body = (await request.json()) as {
      id: string;
      shortName: string;
      name: string;
      enName?: string;
      totalLessons: number;
      description?: string;
      stages: unknown[];
      isPublished?: boolean;
      sortOrder?: number;
    };
    if (!body.id || !body.shortName) {
      return jsonResponse({ error: '教材 id 和 shortName 不能为空' }, 400);
    }
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO books (id, short_name, name, en_name, total_lessons, description, stages_json, is_published, sort_order, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         short_name = excluded.short_name,
         name = excluded.name,
         en_name = excluded.en_name,
         total_lessons = excluded.total_lessons,
         description = excluded.description,
         stages_json = excluded.stages_json,
         is_published = excluded.is_published,
         sort_order = excluded.sort_order,
         updated_at = excluded.updated_at`
    )
      .bind(
        body.id.trim(),
        body.shortName.trim(),
        (body.name || body.shortName).trim(),
        (body.enName || '').trim(),
        Math.max(1, Number(body.totalLessons || 20)),
        (body.description || '').trim(),
        JSON.stringify(body.stages ?? []),
        body.isPublished === false ? 0 : 1,
        Number(body.sortOrder ?? 100),
        now
      )
      .run();

    return jsonResponse({ ok: true, id: body.id.trim() });
  }

  const adminBookMatch = /^admin\/books\/([^/]+)$/.exec(subPath);
  if (adminBookMatch && method === 'DELETE') {
    const bookId = decodeURIComponent(adminBookMatch[1]);
    // 同步回收该教材在 R2 中关联的音频对象
    const { results: lessonRows } = await env.DB.prepare(
      `SELECT sentences_json FROM lessons WHERE book_id = ?`
    )
      .bind(bookId)
      .all();
    const r2Keys: string[] = [];
    for (const r of lessonRows) {
      try {
        const sents = JSON.parse(String(r.sentences_json ?? '[]')) as Array<{ audioUrl?: string }>;
        sents.forEach((s) => {
          const k = extractR2KeyFromAudioUrl(s.audioUrl);
          if (k) r2Keys.push(k);
        });
      } catch {
        // 忽略单行 JSON 异常
      }
    }
    await env.DB.batch([
      env.DB.prepare(`DELETE FROM lessons WHERE book_id = ?`).bind(bookId),
      env.DB.prepare(`DELETE FROM books WHERE id = ?`).bind(bookId),
    ]);
    const deletedAudioCount = await deleteR2KeysBatch(env.AUDIO_BUCKET, r2Keys);
    return jsonResponse({ ok: true, deletedAudioCount });
  }

  const adminBookLessonsMatch = /^admin\/books\/([^/]+)\/lessons$/.exec(subPath);
  if (adminBookLessonsMatch && method === 'GET') {
    const bookId = decodeURIComponent(adminBookLessonsMatch[1]);
    const { results } = await env.DB.prepare(
      `SELECT * FROM lessons WHERE book_id = ? ORDER BY lesson_id ASC`
    )
      .bind(bookId)
      .all();
    return jsonResponse({ lessons: results.map(mapLessonRow) });
  }

  if (subPath === 'admin/lessons' && method === 'POST') {
    const body = (await request.json()) as {
      lessons: Array<{
        bookId: string;
        id: number;
        unit: number;
        title: string;
        zhTitle: string;
        grammarFocus?: string[];
        sentences: unknown[];
      }>;
    };
    const items = Array.isArray(body.lessons) ? body.lessons : [];
    if (items.length === 0) {
      return jsonResponse({ error: 'lessons 列表不能为空' }, 400);
    }

    const now = Date.now();
    // D1 单批最多 100 条左右，分批写入保证 96 课一键同步稳妥完成
    const chunkSize = 40;
    for (let i = 0; i < items.length; i += chunkSize) {
      const slice = items.slice(i, i + chunkSize);
      const stmts = slice.map((l) =>
        env.DB!.prepare(
          `INSERT INTO lessons (book_id, lesson_id, unit, title, zh_title, grammar_focus_json, sentences_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(book_id, lesson_id) DO UPDATE SET
             unit = excluded.unit,
             title = excluded.title,
             zh_title = excluded.zh_title,
             grammar_focus_json = excluded.grammar_focus_json,
             sentences_json = excluded.sentences_json,
             updated_at = excluded.updated_at`
        ).bind(
          l.bookId,
          l.id,
          l.unit ?? 1,
          l.title,
          l.zhTitle ?? '',
          JSON.stringify(l.grammarFocus ?? []),
          JSON.stringify(l.sentences ?? []),
          now
        )
      );
      await env.DB.batch(stmts);
    }

    return jsonResponse({ ok: true, count: items.length });
  }

  const adminSingleLessonMatch = /^admin\/lessons\/([^/]+)\/(\d+)$/.exec(subPath);
  if (adminSingleLessonMatch && method === 'DELETE') {
    const bookId = decodeURIComponent(adminSingleLessonMatch[1]);
    const lessonId = Number(adminSingleLessonMatch[2]);
    const existingRow = await env.DB.prepare(
      `SELECT sentences_json FROM lessons WHERE book_id = ? AND lesson_id = ?`
    )
      .bind(bookId, lessonId)
      .first();
    await env.DB.prepare(`DELETE FROM lessons WHERE book_id = ? AND lesson_id = ?`)
      .bind(bookId, lessonId)
      .run();

    let deletedAudioCount = 0;
    if (existingRow) {
      try {
        const sents = JSON.parse(String(existingRow.sentences_json ?? '[]')) as Array<{ audioUrl?: string }>;
        const keys = sents
          .map((s) => extractR2KeyFromAudioUrl(s.audioUrl))
          .filter((k): k is string => Boolean(k));
        deletedAudioCount = await deleteR2KeysBatch(env.AUDIO_BUCKET, keys);
      } catch {
        // 忽略异常
      }
    }
    return jsonResponse({ ok: true, deletedAudioCount });
  }

  // 安全清理 R2 中未被任何 D1 课文引用的历史孤儿音频（如旧版硬切分片）
  if (subPath === 'admin/r2/cleanup-legacy' && method === 'POST') {
    if (!env.AUDIO_BUCKET || typeof env.AUDIO_BUCKET.list !== 'function' || typeof env.AUDIO_BUCKET.delete !== 'function') {
      return jsonResponse({ error: 'R2 AUDIO_BUCKET 不支持 list/delete 操作' }, 503);
    }

    const { results: allLessons } = await env.DB.prepare(`SELECT sentences_json FROM lessons`).all();
    const activeKeys = new Set<string>();
    for (const r of allLessons) {
      try {
        const sents = JSON.parse(String(r.sentences_json ?? '[]')) as Array<{ audioUrl?: string }>;
        sents.forEach((s) => {
          const k = extractR2KeyFromAudioUrl(s.audioUrl);
          if (k) activeKeys.add(k);
        });
      } catch {
        // 忽略异常
      }
    }

    const orphanKeys: string[] = [];
    let cursor: string | undefined;
    let scanned = 0;
    const maxDeletePerCall = 1000;
    let hasMore = false;

    do {
      const page = await env.AUDIO_BUCKET.list({ limit: 500, cursor });
      for (const obj of page.objects) {
        scanned++;
        if (!activeKeys.has(obj.key)) {
          orphanKeys.push(obj.key);
          if (orphanKeys.length >= maxDeletePerCall) {
            hasMore = true;
            break;
          }
        }
      }
      cursor = page.truncated ? page.cursor : undefined;
      if (orphanKeys.length >= maxDeletePerCall) break;
    } while (cursor);

    const deleted = await deleteR2KeysBatch(env.AUDIO_BUCKET, orphanKeys);
    return jsonResponse({
      ok: true,
      activeKeysCount: activeKeys.size,
      scanned,
      deleted,
      hasMore: hasMore || Boolean(cursor),
    });
  }

  // 上传单句/整课音频到 R2 对象存储
  if (subPath === 'admin/audio' && method === 'POST') {
    if (!env.AUDIO_BUCKET) {
      return jsonResponse({ error: 'R2 AUDIO_BUCKET 未绑定' }, 503);
    }
    const form = await request.formData();
    const file = form.get('file');
    const bookId = String(form.get('bookId') ?? 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
    const lessonId = String(form.get('lessonId') ?? '1').replace(/[^0-9]/g, '');
    const sentenceIdx = String(form.get('sentenceIndex') ?? '0').replace(/[^0-9]/g, '');

    if (!(file instanceof File)) {
      return jsonResponse({ error: '缺少音频文件' }, 400);
    }

    const ext = file.name.split('.').pop()?.toLowerCase() || 'wav';
    const key = `${bookId}/l${lessonId}/s${sentenceIdx}-${Date.now()}.${ext}`;
    const bytes = await file.arrayBuffer();
    await env.AUDIO_BUCKET.put(key, bytes, {
      httpMetadata: { contentType: file.type || 'audio/wav' },
    });

    return jsonResponse({
      ok: true,
      key,
      url: `/api/audio/${encodeURIComponent(key).replace(/%2F/g, '/')}`,
    });
  }

  return jsonResponse({ error: 'Not found' }, 404);
}
