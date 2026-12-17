# EchoStudio 项目进展记录 (`progress.md`)

> 最后更新时间：2026-12-17  
> 仓库地址：`https://github.com/Jarvis-JunZhu/new_concept.git`（当前本地分支：`main`）

---

## 一、已完成的核心能力

### 1. 学习工作台四步闭环
- **1. 预热（无缝连贯盲听）**：`WarmupListenView.tsx` 自动拉取单句音频并拼合为一条连续音频流，默认句间停顿 `0.75s`（支持 `0.5s / 0.75s / 1.0s / 1.5s` 调节与整篇循环）。
- **2. 盲听（跟读纠错）**：`BlindListenView.tsx` 无字幕盲听并自动/手动录音跟读，按词块标出正确/错误/遗漏；浏览器原生 `SpeechRecognition` 返回空时自动切换本地 Whisper 兜底识别（`transcribeBlobWithWhisper`）。
- **3. 盲写（三关顺序闯关）**：`SmartDictationView.tsx` 按顺序解锁 **逐词点亮 → 硬核整句 → 全文默写（严格静音，含词块逐词点亮与整篇自由默写）**。
- **4. 复读精练**：`ShadowingView.tsx` 先读后评，支持逐句与整篇合并录音对比播放及下载。

### 2. 统一内容与音频识别工作台
- `ContentWorkbenchModal.tsx` 合并文本编辑、音频识别建课、JSON 批量三大模式。
- **长音频精准分段**：通过 `audioVad.ts`（20ms RMS 静音谷预分段）将长音频切成 `<= 20s` 语音段送入 `whisper.worker.ts` 单窗识别，解决开头丢字与时间戳倒退重叠问题。
- **音频工程持久化**：`audioCache.ts` 支持保存原始音频、波形与每句裁剪起止时间，再次打开可自动恢复继续微调；弱网/无模型时支持离线静音谷切分兜底。
- **国内网络镜像优先**：`kokoro.worker.ts` 与 `whisper.worker.ts` 默认优先直连 `https://hf-mirror.com/`，异常时自动回退官方源。

### 3. 全链路进度与移动端 PWA 适配
- `progressStats.ts` 统一统计教材级、课文级、首页卡片及工作台顶栏的四步学习进度与通关徽章。
- `index.html`、`src/index.css`、`public/manifest.webmanifest`、`public/icon.svg` 完成 PWA 配置与刘海/底部安全区适配（`pt-safe` / `pb-safe`），优化手机虚拟键盘聚焦居中滚动与禁用输入法自动大写/纠错。

### 4. 云端化架构（Cloudflare Workers + D1 + R2）
- **后端接口**：`functions/api/[[path]].ts` 提供公开教材/课文拉取、R2 音频流式读取（支持 `Range` 请求）与带 `X-Admin-Key` 鉴权的管理员增删改及 R2 音频上传。
- **Worker 入口适配（已解决 `npx wrangler deploy` 报错）**：新增 `worker/index.ts` 并更新 `wrangler.toml`（配置 `main = "worker/index.ts"` 与 `[assets]` 静态托管），解锁 Cloudflare 控制台环境变量与 D1/R2 绑定设置。
- **去本地重加载**：`App.tsx` 移除启动时自动下载 Kokoro-82M 模型；`curriculum.ts` 改为按需动态加载 `nce2Lessons.json`（仅管理员迁云时触发），首屏主包精简至 `410.64 kB`（`115.82 kB gzip`）。
- **云端教材勾选中心 & 内置管理后台**：
  - 用户端：`CloudCatalogModal.tsx` 支持从云端勾选教材按需加载到本地书架。
  - 管理端：`AdminConsolePage.tsx` 凭 `ADMIN_KEY` 解锁，支持教材发布管理、一键导入《新概念 2》96 课上云、音频切分上传 R2 及后台 AI 一键生成配音上传 R2。

---

## 二、验证与 Git 提交状态

- **单元测试**：`npm test` 18 项核心引擎测试全部通过。
- **生产构建**：`npm run build`（`tsc -b && vite build`）零错误通过。
- **Git 提交状态**：
  - `15af0ea`：已推送到 `origin/main`（包含完整项目代码与 `README.md`）。
  - `487bf56`（`fix: add Cloudflare Worker entry and [assets] config for wrangler deploy`）：**已提交在本地 `main`，尚未推送到远端**（上次推送时 `github.com:443` 连接超时）。

---

## 三、待完成 / 下一步操作清单

1. **推送最新代码到 GitHub**（网络/代理通畅后执行）：
   ```powershell
   git add progress.md
   git commit -m "docs: add progress.md"
   git push origin main
   ```
2. **在 Cloudflare Worker 控制台完成云端资源绑定与初始化**：
   - 等待 Cloudflare 自动重新部署 `487bf56` 完成后，进入 Worker **「设置」**：
     - 在 **「运行时变量和密钥」** 添加 Secret：`ADMIN_KEY` = 自定义管理员密码。
     - 在 **「绑定」** 绑定 D1 数据库（变量名 `DB`）和 R2 存储桶（变量名 `AUDIO_BUCKET`）。
   - 若尚未在 D1 执行建表，运行：
     ```powershell
     npx wrangler d1 execute echostudio-db --remote --file=./schema.sql
     ```
3. **初始化云端教材与音频**：
   - 打开线上地址 → 进入 **「云端管理后台」** → 输入 `ADMIN_KEY` 解锁。
   - 点击 **「一键导入新概念2 (96课) 上云」** 或新建自定义教材、上传/生成云端 R2 音频。
   - 切回普通用户界面，点击 **「从云端勾选教材」** 勾选加载测试，并验证手机端（HTTPS）录音与播放效果。
