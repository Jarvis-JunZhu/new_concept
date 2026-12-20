# EchoStudio 项目进展记录 (`progress.md`)

> 最后更新时间：2026-12-20  
> 线上地址：`https://english.jarvisjun.top`  
> 仓库地址：`https://github.com/Jarvis-JunZhu/new_concept.git`（分支：`main`）

---

## 一、云端部署与健康状态（全部就绪）

- **`GET /api/health` 实测全绿**：`ok: true`、`hasDb: true`、`hasBucket: true`、`hasAdminKey: true`、`hasLlmKey: true`
- **声明式绑定（`wrangler.toml`）**：已固化 D1（`DB` -> `echostudio-db`）与 R2（`AUDIO_BUCKET` -> `echostudio-audio`），Git 自动部署不再覆盖清空绑定。
- **密钥管理**：`ADMIN_KEY` 与 `AGNES_API_KEY` 均配置在 Cloudflare Worker「运行时变量和密钥（生产）」的 Secret 中（仓库零明文、零哈希）；后端 `functions/api/[[path]].ts` 同时兼容 `ADMIN_KEY_HASH`（PBKDF2-SHA256）。

### 线上 4 册教材数据验收（100% 齐整）

| 教材 | ID | 课数 | 总句数 | 缺中文翻译 | 缺音频 | 缺时间区间 | 状态 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| 新概念 1 | `nce-1` | 72 | 1,469 | **0** | **0** | **0** | 已发布 |
| 新概念 2 | `nce-2` | 96 | 1,428 | **0** | **0** | **0** | 已发布 |
| 新概念 3 | `nce-3` | 60 | 1,701 | **0** | **0** | **0** | 已发布 |
| 新概念 4 | `nce-4` | 48 | 1,358 | **0** | **0** | **0** | 已发布 |
| **合计** | — | **276** | **5,956** | **0**（由 5,223 补齐） | **0** | **0** | — |

- 全部 276 课均为**字节级未修改的原始完整 MP3** + 句级 `startSec` / `endSec` 区间播放；
- 已通过 `POST /api/admin/r2/cleanup-legacy` 安全回收 **6,038 个**历史旧切片孤儿文件，精确保护全部 **276 个**活跃原版 MP3。

---

## 二、本轮核心升级与修复记录（2026-12-18 ~ 2026-12-20）

### 1. 原版整篇 MP3 无损区间播放与缓存修复
- **彻底解决 MP3 硬切破音**：抛弃帧级硬切分（Bit Reservoir 帧间依赖导致杂音/破音），改为 R2 存放原版未修改整篇 MP3，`SentenceItem` 新增 `startSec` / `endSec`；`audioEngine.ts` 在 `playAudioUrl` 中精准控制 `[startSec, endSec]` 区间播放并透传至 `BlindListenView`、`SmartDictationView`、`ShadowingView`。
- **预热页零重编码直连**：`WarmupListenView.tsx` 识别整课共享单一原版 MP3 时直接用该原版 Blob 连贯播放。
- **缓存命中修复**：`audioCache.ts` 按 `audioUrl` 区分云端音频缓存键，`playSentence` 优先查询本地 IndexedDB 并并发去重；修复 `prefetchSentences` 按 `text` 去重导致重复短句（如 `Excuse me!`）变灰未缓存的 Bug。

### 2. 后台波形断句台与 MP3+LRC 导入重构
- **MP3 + LRC 字幕导入**：新增 `src/utils/lrcParser.ts`（UTF-8 / GB18030 自动编码兼容、广告水印过滤、同行/同时间戳双语拆分），工作台支持同时选入/拖入 `MP3 + LRC`，文本模式新增「从 .lrc 加载文章」。
- **完整交互式波形断句台**：新增 `src/components/AudioWaveformEditor.tsx`（高分辨率 Canvas、`1x/2x/4x/8x` 缩放、固定顶部不随句子列表滚动、鼠标拖拽起止点、指针试听与一刀断开、新增句）。
- **防交叉与校验修复**：波形拖拽、`handleUpdateBoundary` 与输入框 `min/max` 三重钳制相邻句不交叉；输入框 `step` 改为 `0.01` 并加 `noValidate` 避免原生弹窗拦截保存。
- **全局 DP 抗语速漂移对齐**：针对资源包「英音 MP3 + 美音 LRC」后半段累计漂移及结尾“叮”提示音，在 `src/utils/audioSlicer.ts` 实现 `refineBoundsWithLrcAnchors`（先剔除结尾孤立“叮”声 → 语音岛换气容差 `0.28s` → 分段凸惩罚全局 DP 铺满全部有效语音岛），主按钮明确为「按课文智能断句 (N句)」。

### 3. Agnes AI 大模型翻译与后台效率升级
- **安全后端代理**：`functions/api/[[path]].ts` 新增 `POST /api/admin/translate`（受管理员鉴权保护，代理 Agnes AI `agnes-3.0-flash` 整篇语境翻译，前端未配置/失败时自动回退内置短句词典 + 免费翻译）。
- **全量补齐 4 册中文译文**：保留 `nce-2` 原有精校翻译，其余 5,223 句缺失译文已全部补齐至 D1（注：本地直连避开 Workers 共享出口 IP 的 `429/1015` 限流）。
- **后台管理增强（`AdminConsolePage.tsx`）**：新增按课号/标题搜索、仅看缺翻译筛选、每课译文覆盖数、「批量 AI 补齐翻译」（支持暂停）及「清理 R2 旧文件」按钮。

### 4. 口语打分优化与交互减负
- **复读消除视线跳跃**：`ShadowingView.tsx` 移除顶部会挤压页面的实时录音面板，改为当前句卡片原地展示实时声波、识别文本与三维打分详情，点词浮条改为底部固定悬浮胶囊。
- **口语评分修复**：`speechScoring.ts` 新增数字与同音等价组（`1/one/won`、`2/two/too/to`、`4/four/for`、`8/eight/ate`、`lesson/listen` 等）及短句操作缓冲时间，并在打分卡片内直接展示 `识别结果`。
- **听写数字等价**：`diffEngine.ts` 新增 `canonicalizeNumberTokens`，兼容 `1 ↔ one`、`5,000 ↔ five thousand`、`1st ↔ first`。

### 5. 代码瘦身、后端加固与 PWA 完善
- **移除 TTS 死代码**：卸载 `kokoro-js`，删除 `src/utils/kokoro.worker.ts` 与前台/后台 TTS 入口，`dist/assets` 减少 **2.2 MB**，构建时间降至 **3.71s**。
- **后端健壮性**：`functions/api/[[path]].ts` 放行 `HEAD /api/audio/*`（修复返回 `401`），并在 `DELETE /api/admin/books/:id` 与 `DELETE /api/admin/lessons/:bookId/:lessonId` 中级联清理 R2 对象。
- **轻量 PWA Service Worker**：新增 `public/sw.js` 并在 `index.html` 注册（仅缓存静态外壳，不拦截 `/api/*`）。
- **音频解析兜底**：`whisperAligner.ts` 补齐 `error`/`messageerror` 监听与 Worker 重置，`whisper.worker.ts` 兼容无词级时间戳的整段输出。

---

## 三、验证状态与后续可选待办

- **单元测试**：`npm test`（`vitest run`）— `src/utils/engines.test.ts` **28/28 全部通过**。
- **生产构建**：`npm run build`（`tsc -b && vite build`）零错误通过（首屏主包 `452.30 kB` / `130.61 kB gzip`）。
- **后续可选待办**：
  1. 轮换 `AGNES_API_KEY` 与 `ADMIN_KEY`（更新至 Cloudflare「运行时变量和密钥」Secret 中）。
  2. 若需要让用户端打开每课直接拥有最准的波形边界，可对线上 276 课批量跑一遍 `refineBoundsWithLrcAnchors` 写回 D1 时间戳。
  3. 前台旧本地缓存用户可在「云端书城」重新拉取/更新教材，即时切换到全套原版 MP3 + 完整中文译文。
  4. 按需继续精简 `ort-wasm-simd-threaded.jsep-*.wasm`（约 21 MB，目前接近 Workers Static Assets 单文件 25 MB 上限）。
