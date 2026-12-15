# EchoStudio · 沉浸式英语盲听 · 盲写 · 复读 · 云端学习平台

> 一个配置驱动、支持 **Cloudflare Pages + D1 + R2** 云端托管的现代英语精听与口语训练 Web 应用（适配桌面端与移动端 PWA）。

---

## 1. 核心特性

### 学习工作台四步闭环
1. **1. 预热（无缝连贯盲听）**
   - 自动按句拉取云端音频（或已缓存本地音频）并拼接为一条**零卡顿、带自然句间停顿（默认 `0.75s`，可调 `0.5s–1.5s`）的整篇播客流**。
   - 支持整篇循环、倍速调节与单句点播。
2. **2. 盲听（跟读纠错）**
   - 无字幕盲听训练，播完自动启动麦克风跟读，按词块展示**正确 / 错误 / 遗漏**反馈，支持本地 Whisper 离线兜底识别。
3. **3. 盲写（三关顺序闯关）**
   - **第 1 关 · 逐词点亮**：听音按词槽拼写，拼对即亮绿并自动跳到下一词槽，支持单听词与首字母提示。
   - **第 2 关 · 硬核整句**：听音盲写整句并实时 diff 标红纠错。
   - **第 3 关 · 全文默写（严格静音）**：禁用音频播放，提供「词块逐词点亮」与「整篇自由默写」双模式。
4. **4. 复读精练（先读后评 + 合成整篇录音）**
   - 先由用户主动朗读再进行逐句打分与原音/自录对比，支持将每句最后一次录音合并为整篇音频播放与下载。

### 云端化架构与后台管理
- **去本地重加载**：普通用户端启动不下载 80MB+ 本地 AI 模型，也不在首屏静态加载整册课文；音频直连云端 R2 或系统原生语音兜底，首屏主包精简轻快。
- **云端教材勾选中心**：用户可在「课程库 → 从云端勾选教材」中自由勾选管理员发布的教材并按需同步到本地书架。
- **内置管理员后台**（凭 `ADMIN_KEY` 解锁）：
  - 入口：桌面端左侧边栏底部「云端管理后台」，或移动端设置抽屉底部「进入云端教材管理后台」。
  - 支持教材新建/编辑/发布/下架/删除、**一键迁移《新概念 2》（96 课）上云**。
  - 集成**内容与音频工作台**：支持文本编辑（自动分句 + 一键中译 + 后台 AI 一键生成配音上传 R2）、**真人音频上传与 Whisper 词级识别切分**（支持 `±0.2s` 微调、并入上句、离线静音谷兜底切分及工程自动恢复）。

### 进度激励与移动端 PWA
- **全链路学习进度**：在教材书架、课文卡片、首页主卡及工作台顶栏实时展示四步完成率与「已通关」成就徽章。
- **移动端适配与 PWA**：支持添加到手机主屏幕全屏运行、安全区留白（`pt-safe` / `pb-safe`）、手机虚拟键盘防遮挡滚动及关闭输入法自动纠错/首字母大写。

---

## 2. 技术栈

- **前端**：React 18 + TypeScript + Vite 6 + Tailwind CSS v4 + Lucide Icons
- **云端全栈（同域无跨域）**：Cloudflare Pages Functions (`functions/api/[[path]].ts`) + Cloudflare D1 (SQLite) + Cloudflare R2 (音频对象存储)
- **端侧辅助引擎（管理员后台 / 兜底）**：
  - `kokoro-js`（Kokoro-82M Web Worker 语音合成，默认优先直连 `hf-mirror.com` 国内镜像）
  - `@huggingface/transformers`（`whisper-tiny.en_timestamped` Web Worker 词级对齐与 VAD 静音谷预分段）
  - IndexedDB + `localStorage` 本地缓存与学习进度持久化

---

## 3. 目录结构

```text
├── functions/
│   └── api/
│       └── [[path]].ts          # Cloudflare Pages Function（公开拉取、R2 音频 Range 流、管理员鉴权接口）
├── public/
│   ├── icon.svg                 # PWA 应用图标
│   └── manifest.webmanifest     # PWA 清单配置
├── src/
│   ├── components/
│   │   ├── studio/              # 学习工作台四步核心组件（Warmup / BlindListen / SmartDictation / Shadowing）
│   │   ├── AppShell.tsx         # 响应式导航壳与偏好设置抽屉
│   │   ├── BookConfigModal.tsx  # 本地教材配置与课程包导入导出弹窗
│   │   ├── CloudCatalogModal.tsx# 用户端云端教材勾选加载弹窗
│   │   └── ContentWorkbenchModal.tsx # 文本编辑 + 音频识别切分 + 云端 R2 上传工作台
│   ├── config/
│   │   ├── curriculum.ts        # 动态课程目录工具与按需种子加载
│   │   └── nce2Lessons.json     # 新概念 2（96 课）结构化数据（仅管理员迁云时按需加载）
│   ├── pages/
│   │   ├── AdminConsolePage.tsx # 内置管理员后台（密钥解锁、教材/课文/云端配音管理）
│   │   ├── HomePage.tsx         # 今日学习首页与进度总览
│   │   ├── LessonStudioPage.tsx # 沉浸式四步学习主舞台
│   │   ├── LibraryPage.tsx      # 教材书架与课程库
│   │   └── ReviewHubPage.tsx    # 艾宾浩斯复习本与生词/错题本
│   └── utils/
│       ├── audioCache.ts        # IndexedDB 音频与识别工程持久化
│       ├── audioEngine.ts       # 统一音频播放与云端预缓存调度
│       ├── audioMerger.ts       # 无缝静音裁剪与 WAV 拼接
│       ├── audioSlicer.ts       # 音频解码、Whisper 词级对齐与单句裁剪
│       ├── audioVad.ts          # 20ms RMS 静音谷 VAD 预分段器
│       ├── cloudApi.ts          # 云端 API 客户端封装
│       ├── kokoro.worker.ts     # Kokoro TTS Worker
│       ├── whisper.worker.ts    # Whisper ASR Worker
│       └── progressStats.ts     # 教材与课文四步进度统计
├── schema.sql                   # Cloudflare D1 建表 SQL
├── wrangler.toml                # Cloudflare Pages / D1 / R2 绑定配置
└── package.json
```

---

## 4. 本地开发与常用命令

```bash
# 安装依赖
npm install

# 启动本地开发服务器
npm run dev

# 运行核心引擎单元测试（Vitest）
npm test

# TypeScript 检查与生产构建
npm run build
```

---

## 5. Cloudflare Pages + D1 + R2 部署指南

> 手机端录音与 WASM 多线程需要在 **HTTPS** 环境下运行，部署到 Cloudflare Pages 后自带 HTTPS。

1. **创建 D1 数据库与 R2 存储桶**
   ```bash
   npx wrangler d1 create echostudio-db
   npx wrangler r2 bucket create echostudio-audio
   ```
2. **更新绑定并初始化表结构**
   - 将上一步获得的 `database_id` 填入 `wrangler.toml`。
   - 执行建表脚本：
     ```bash
     npx wrangler d1 execute echostudio-db --remote --file=./schema.sql
     ```
3. **配置 Cloudflare Pages 环境变量与绑定**
   - 在 Cloudflare Dashboard → Pages 项目 → `Settings` → `Bindings` 中确认绑定：
     - D1 database: `DB` → `echostudio-db`
     - R2 bucket: `AUDIO_BUCKET` → `echostudio-audio`
   - 在 `Environment variables` 中新增 Secret：
     - `ADMIN_KEY` = 你自定义的管理员密码
4. **构建并部署**
   ```bash
   npm run build
   npx wrangler pages deploy dist --project-name=echostudio-cloud
   ```
5. **初始化云端内容**
   - 打开线上地址，进入「云端管理后台」，输入 `ADMIN_KEY` 解锁。
   - 点击「一键导入新概念2 (96课) 上云」或新建教材并上传/生成云端音频，随后普通用户即可在「从云端勾选教材」中直接勾选使用。
