# LexiRead

一款面向语言学习者的桌面阅读工具。支持导入英文、法文、中文的书籍、文章、音频和视频内容，提供内置词典查词、AI 翻译、生词收藏和间隔重复复习功能。

## 核心功能

### 多格式导入

- **文档** — 支持 PDF 和 EPUB 文件，自动提取文本并分页
- **音频** — 支持 MP3、WAV、OGG、M4A、FLAC，自动语音转文字
- **视频** — 支持 MP4、WebM、MOV、AVI、MKV，自动提取音频并转文字
- **在线媒体** — 支持 YouTube、小宇宙、Radio France 及其他媒体链接，通过 yt-dlp 自动下载字幕（SRT/VTT 解析）

### 阅读工具

- **词典查词** — 点击或选中任意单词即可查看内置词典释义（新法汉、Le Robert DixEL、英汉大词典 第2版），词典未命中时自动回退到 DeepSeek AI 查词
- **句子翻译** — 选中任意句子即可获取中文翻译
- **生词收藏** — 将查过的单词保存到个人生词库，附带上下文和笔记
- **阅读反思** — 撰写并保存关联到特定页面或翻译句子的阅读笔记

### 音频/视频书籍

- **时间轴同步阅读** — 阅读转写文本时与音频播放同步高亮
- **字幕导入** — 上传 SRT 字幕文件与现有音频内容对齐
- **AI 章节分析** — 通过 DeepSeek AI 自动分析转写文本，提炼章节标题、摘要和层级结构，在目录栏中以树形展示，点击章节可跳转到对应播放位置
- **视频浮窗** — 视频书籍支持弹出可拖动、可调大小的浮动视频窗口，视频带声音播放并自动与文本阅读位置同步

### 间隔重复复习

- 基于 SM-2 算法的闪卡复习系统，巩固词汇记忆
- 每日复习追踪，包含连续打卡统计
- 支持暂停/恢复单个单词的复习计划

### AI 教练

- 每本书独立的 AI 对话助手，用于阅读理解辅助和语言练习
- 可将对话洞察整理为结构化阅读笔记

### 数据管理

- **SQLite** 持久化存储书籍、生词、翻译、笔记和复习数据
- **便携模式** — 安装后数据存储在可执行文件旁，可直接复制或移动整个应用目录而不丢失数据

## 技术栈

| 层级 | 技术 |
|------|------|
| 桌面框架 | Electron 42 |
| 前端 | React 19、React Router 7、Tailwind CSS 4、Framer Motion |
| 后端 | Express.js（内嵌于 Electron） |
| 数据库 | SQLite（node:sqlite） |
| 开发语言 | TypeScript |
| 构建工具 | Vite 6、esbuild、electron-builder |

## 项目结构

```
├── electron/              # Electron 主进程
│   ├── main.ts            # 应用入口，窗口创建
│   ├── preload.ts         # 预加载脚本
│   ├── serverApp.ts       # Express API 服务（全部路由）
│   ├── paths.ts           # 存储路径解析
│   ├── paths-types.ts     # 路径类型接口
│   ├── dom-polyfill.cjs   # PDF 解析所需的 DOM polyfill
│   └── electron-builder.yml
├── server/                # 后端服务（与 Electron 共用）
│   ├── appStateDb.ts      # SQLite 数据库层
│   ├── bookStorage.ts     # 文件形式的书籍/资源存储
│   ├── dictionary.ts      # MDX 词典查词引擎
│   ├── documentParsers.ts # PDF 和 EPUB 解析
│   ├── transcriptionService.ts  # 语音转文字（whisper.cpp、faster-whisper、Azure）
│   ├── mediaProcessor.ts  # ffmpeg 音视频处理
│   ├── youtubeImporter.ts # yt-dlp 集成
│   ├── srtParser.ts       # SRT 字幕解析
│   ├── vttParser.ts       # VTT 字幕解析
│   ├── frenchUtils.ts              # 法语文本规范化
│   ├── verbIndex.ts                # 法语动词变位还原
│   └── faster_whisper_transcribe.py # Python 转写脚本
├── src/                   # React 前端
│   ├── App.tsx            # 路由与布局
│   ├── types.ts           # 共享 TypeScript 类型定义
│   ├── components/
│   │   ├── layout/        # 导航栏、页面容器
│   │   └── reader/        # 文档阅读器、视频浮窗、各功能面板（词典、翻译、反思）
│   ├── pages/
│   │   ├── Dashboard.tsx           # 首页概览与阅读统计
│   │   ├── Bookshelf.tsx           # 书籍导入与书库管理
│   │   ├── BookDetail.tsx          # 阅读器 + 生词/翻译/笔记标签页
│   │   ├── VocabLibrary.tsx        # 全部生词库
│   │   ├── TranslationsLibrary.tsx # 全部翻译记录
│   │   ├── ReviewSession.tsx       # 间隔重复闪卡复习
│   │   ├── Notebook.tsx            # 阅读笔记总览
│   │   └── NotebookDetail.tsx      # 单本书笔记与 AI 教练
│   ├── context/           # React 上下文（App、Language、Theme、Toast）
│   ├── hooks/             # 自定义 hooks（useAudioSync 音频同步）
│   └── utils/             # 工具函数（highlightUtils、segmentUtils）
├── data/                  # 词典文件与动词变位数据
├── scripts/
│   ├── setup-whisper.cjs  # 下载 whisper.cpp 二进制文件与模型
│   ├── build-electron.cjs # 用 esbuild 构建 Electron 主进程/预加载脚本
│   └── electron-dev.cjs   # 开发模式 Electron 启动器
├── ffmpeg/                # 打包用的 ffmpeg 二进制文件
└── yt-dlp/                # 打包用的 yt-dlp 二进制文件
```

## 开发指南

### 环境要求

- **Node.js** 18+
- **ffmpeg** — 音视频导入必须。从 [ffmpeg.org](https://ffmpeg.org/download.html) 下载后放入 `ffmpeg/` 目录，或设置 `FFMPEG_PATH` 环境变量
- **[yt-dlp](https://github.com/yt-dlp/yt-dlp)** — 用于 YouTube/在线媒体导入。放入 `yt-dlp/` 目录或系统全局安装

### 环境搭建

```bash
# 1. 安装依赖
npm install

# 2. 配置 API 密钥
cp .env.example .env
# 编辑 .env 填入你的密钥
# DEEPSEEK_API_KEY=你的密钥    # AI 查词、翻译、AI 教练所必需
# AZURE_SPEECH_KEY=你的密钥    # 可选，用于 Azure 语音转文字
# AZURE_SPEECH_REGION=区域     # 可选

# 3.（可选）启用本地语音转文字
# 该脚本会自动下载 whisper.cpp 二进制和 ggml-small.bin 模型（约 465 MB）
node scripts/setup-whisper.cjs

# 5. 启动 Express 开发服务器
npm run dev
```

开发服务器启动在 `http://localhost:3000`。前端作为静态文件从 `dist/` 目录提供服务（需先执行 `npm run build` 构建）。

### Electron 开发模式

```bash
# 以 Electron 窗口运行，支持热更新（Vite 开发服务器 + Electron）
npm run electron:dev
```

该命令同时启动：
- Vite 开发服务器（端口 5173），前端支持热模块替换（HMR）
- Express API 服务器（端口 3010），由 Vite 自动代理
- Electron 窗口，从 Vite 开发服务器加载页面

### 类型检查

```bash
npm run lint    # 执行 tsc --noEmit
```

## 打包发布

构建用于分发的桌面应用安装包：

```bash
npm run electron:package
```

该命令执行完整的构建流水线：
1. `npm run build` — 构建 Vite 前端到 `dist/`，构建服务端到 `dist/server.cjs`
2. `npm run electron:build-main` — 构建 Electron 主进程/预加载脚本到 `dist-electron/`
3. `electron-builder` — 将所有内容打包为安装程序

输出位于 `dist-package/` 目录：
- **Windows**：NSIS 安装程序（`.exe`）
- **macOS**：DMG 镜像
- **Linux**：AppImage

### 打包捆绑内容

以下内容通过 `electron-builder.yml` 的 `extraResources` 配置随应用打包：
- `data/` — 词典文件（MDX/MDD/CSS）与动词变位 JSON
- `ffmpeg/` — ffmpeg 二进制文件
- `yt-dlp/` — yt-dlp 二进制文件
- `whisper-cpp/` — whisper.cpp 二进制文件与模型

## API 接口

Express 服务器提供以下 REST 接口（均在 `/api/` 路径下）：

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/state` | 获取持久化的应用状态（书籍 + 生词） |
| PUT | `/api/state` | 替换全部应用状态 |
| POST | `/api/state/migrate` | 将 localStorage 数据迁移到 SQLite |
| POST | `/api/books/import` | 导入文件（multipart 上传） |
| POST | `/api/books/import-youtube` | 从媒体链接导入 |
| POST | `/api/books/:id/srt` | 上传 SRT 字幕文件 |
| POST | `/api/books/:id/transcribe` | 启动后台语音转文字 |
| GET | `/api/books/:id/transcription-status` | 查询转写状态 |
| GET | `/api/books/:id/transcription-progress` | SSE 流式推送转写进度 |
| GET | `/api/books/:id/youtube-import-progress` | SSE 流式推送 YouTube 导入进度 |
| POST | `/api/books/:id/analyze-chapters` | AI 章节分析 |
| GET | `/api/books/:id/video` | 流式传输视频文件 |
| DELETE | `/api/books/:id` | 删除书籍 |
| GET | `/api/books/:id/translations` | 获取某本书的翻译记录 |
| GET | `/api/books/:id/notes` | 获取某本书的阅读笔记 |
| GET | `/api/books/:id/notebook` | 获取笔记 + AI 对话记录 |
| POST | `/api/books/:id/ai-coach` | 与 AI 教练对话 |
| GET | `/api/books/:id/multimedia` | 流式传输音频/视频文件 |
| POST | `/api/lookup` | 词典/AI 查词 |
| POST | `/api/translate` | AI 翻译文本 |
| POST | `/api/translations` | 保存一条翻译 |
| DELETE | `/api/translations/:id` | 删除一条翻译 |
| GET | `/api/translations` | 获取全部翻译记录 |
| POST | `/api/reflections` | 保存一条阅读笔记 |
| DELETE | `/api/reflections/:id` | 删除一条阅读笔记 |
| PUT | `/api/reflections/:id` | 更新一条阅读笔记 |
| DELETE | `/api/vocab/:id` | 删除一条生词 |
| GET | `/api/review/stats` | 获取复习统计 |
| GET | `/api/review/due` | 获取到期复习的单词 |
| POST | `/api/review/submit` | 提交复习结果 |
| PUT | `/api/review/:vocabId/toggle-pause` | 暂停/恢复某个单词的复习 |
