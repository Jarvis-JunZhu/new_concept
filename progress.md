# EchoStudio 项目进展记录 (`progress.md`)

> 最后更新时间：2026-12-18  
> 仓库地址：`https://github.com/Jarvis-JunZhu/new_concept.git`（分支：`main`）

---

## 一、最新完成：云端教材原型与交互全面重构（2026-12-18）

1. **严格执行「未勾选、无本地缓存绝不显示」**
   - `src/config/curriculum.ts` & `src/utils/storage.ts`：移除初始默认注入的 4 本空壳教材（新概念 1~4）以及伪造的 0 句假课占位卡片。
   - 新增 `filterCachedBooksAndLessons` 缓存清洗校验：新用户及历史存档加载时，本地没有真实缓存课文的教材与未缓存课号一律不显示；`ReviewHubPage.tsx` 及导航角标也仅统计本地已缓存的有效课程。
2. **一步式云端书城勾选器与空书架引导**
   - 新增复用组件 `src/components/CloudBookPicker.tsx`（同时用于 `CloudCatalogModal.tsx` 弹窗与首页/书架空状态内嵌引导）。
   - 清晰区分 `本地已缓存 (X课)`、`云端有更新`、`确认后移出本地` 与 `筹备中 · 暂无课文`（0 课空教材禁止勾选）；支持全选、全部取消清空本地缓存（完整保留学习进度、生词与错题）及逐本下载进度展示。
3. **前后台职责彻底分离，前台纯粹沉浸化**
   - 清理普通用户学习端（`HomePage.tsx`、`LibraryPage.tsx`、`LessonStudioPage.tsx`）散落的「本地配置」「本地导入」「卡片编辑铅笔」「工作台编辑文本/真人音频」等工程管理按钮，并移除废弃的 `BookConfigModal.tsx`。
   - **首页（今日学习）**：主按钮自动定位当前课**第一个未完成的步骤**，本课四步通关后自动出现 `下一课 →` 挑战按钮，支持按已缓存教材筛选及显示 `原声` 标记。
   - **我的书架**：改为按学习状态（全部 / 学习中 / 未开始 / 已通关）与有效单元筛选，支持单本教材**一键同步云端更新**与**移出本地缓存**。
   - **沉浸学习台 & 导航壳**：学习台顶栏新增 `上一课 / 下一课` 切换与通关跳下一课横幅；侧边栏与移动端顶栏新增「书城」快捷入口，修复设置抽屉闲置态显示 `0%` 的问题。
4. **云端管理后台能力增强**
   - `AdminConsolePage.tsx` 新增 **「批量补齐配音」**（自动为当前教材所有缺少云端 R2 音频的课文逐句合成并上传 R2，支持随时暂停）、**「JSON 批量」** 建课入口，以及 **「去前台勾选体验」** 快捷跳转。

---

## 二、此前已完成的核心基线能力

### 1. 学习工作台四步闭环
- **1. 预热（无缝连贯盲听）**：`WarmupListenView.tsx` 自动拉取单句音频并拼合为连续音频流，默认句间停顿 `0.75s`（`0.5s ~ 1.5s` 可调）。
- **2. 盲听（跟读纠错）**：`BlindListenView.tsx` 无字幕盲听跟读，词块对错遗漏反馈 + 本地 Whisper 离线兜底识别。
- **3. 盲写（三关顺序闯关）**：`SmartDictationView.tsx` 按顺序解锁 **逐词点亮 → 硬核整句 → 全文默写（严格静音，含词块逐词点亮与整篇自由默写）**。
- **4. 复读精练**：`ShadowingView.tsx` 先读后评，支持逐句与整篇合并录音对比播放及下载。

### 2. 后台内容与音频识别工作台
- `ContentWorkbenchModal.tsx` 集成文本编辑、真人音频识别建课（`audioVad.ts` 静音谷预分段 + `whisper.worker.ts` 单窗识别 + 工程持久化 + 离线静音谷切分兜底）、JSON 批量与自动上传 Cloudflare R2。
- `kokoro.worker.ts` 与 `whisper.worker.ts` 默认优先直连 `https://hf-mirror.com/` 国内镜像。

### 3. 全链路进度、移动端 PWA 与 Cloudflare 全栈架构
- `progressStats.ts` 统计教材级、课文级、卡片级四步学习进度与通关徽章。
- `index.html`、`src/index.css`、`public/manifest.webmanifest` 完成移动端 PWA、安全区（`pt-safe`/`pb-safe`）与虚拟键盘防遮挡适配。
- `worker/index.ts`、`functions/api/[[path]].ts`、`wrangler.toml`、`schema.sql` 完成 Cloudflare Workers + Static Assets + D1 + R2 同域部署架构。

---

## 三、验证状态与下一步清单

- **单元测试**：`npm test` 共 **19 项核心引擎测试全部通过**（含云端缓存严格过滤单测）。
- **生产构建**：`npm run build`（`tsc -b && vite build`）零错误通过（首屏主包 `413.12 kB` / `116.85 kB gzip`）。
- **下一步线上操作**：
  1. 确保最新提交已推送至 GitHub `origin/main`，触发 Cloudflare Worker 自动构建部署。
  2. 在 Cloudflare Worker「设置」中确认已配置 `ADMIN_KEY` 密钥，并绑定 D1（`DB`）和 R2（`AUDIO_BUCKET`），在 D1 执行 `schema.sql` 建表。
  3. 进入线上「云端管理后台」发布教材与云端音频，随后在前台「云端书城」勾选加载验证完整学习闭环。
