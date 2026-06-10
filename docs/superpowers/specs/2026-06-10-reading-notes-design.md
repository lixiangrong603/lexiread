# 阅读笔记功能 — 设计文档

## 概述

在原版书阅读流程中增加"记录感想"和"AI教练整理"功能，让阅读体验从"查词翻译"自然延伸到"记录心流、回顾思考"。

核心原则：
- 交互要轻，不打扰阅读流。记录和AI整理都是用户手动触发，不自动弹窗。
- AI充当教练而非替代者——提问引导用户深入思考，最后合成用户自己的话。
- 尽可能复用现有架构：选中文本链路、侧栏结构、DeepSeek API。

## 改动范围

| 模块 | 变更内容 |
|------|---------|
| 阅读器浮窗 | 选中文本后新增"写感想"按钮（与"翻译"并列） |
| 侧栏 | Translations tab 改为"笔记"；感想优先展示，翻译折叠 |
| Navbar | 新增"📓 笔记本"入口 |
| 笔记本页面 | 新建页面：双栏布局，左笔记时间线 + 右AI教练对话 |
| 数据库 | 新增 `reading_notes` 和 `ai_conversations` 两张表 |
| API | 新增 5 个路由 |

## 数据模型

### reading_notes 表

```sql
CREATE TABLE IF NOT EXISTS reading_notes (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL,
  page_number INTEGER,
  quoted_text TEXT,
  reflection TEXT NOT NULL,
  translation_id TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);
```

| 字段 | 说明 |
|------|------|
| id | 唯一标识，`rn_` 前缀 + UUID |
| book_id | 关联书籍 |
| page_number | 页码（页角按钮记的可为空） |
| quoted_text | 选中的原文摘录（页角按钮记的可为空） |
| reflection | 用户感想（核心内容） |
| translation_id | 可选关联已保存的翻译 |
| created_at | 创建时间 |

### ai_conversations 表

```sql
CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL UNIQUE,
  messages TEXT NOT NULL DEFAULT '[]',
  compiled_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
);
```

| 字段 | 说明 |
|------|------|
| id | 唯一标识 |
| book_id | 关联书籍（每本书一场对话） |
| messages | JSON数组，格式 `[{role, content, timestamp}]` |
| compiled_note | AI生成的最终阅读笔记 |
| created_at / updated_at | 时间戳 |

### TypeScript 类型（新增到 types.ts）

```ts
export interface ReadingNote {
  id: string;
  bookId: string;
  pageNumber?: number;
  quotedText?: string;
  reflection: string;
  translationId?: string;
  createdAt: string;
}

export interface AiConversation {
  id: string;
  bookId: string;
  messages: { role: 'user' | 'assistant'; content: string; timestamp: string }[];
  compiledNote?: string;
  createdAt: string;
  updatedAt: string;
}
```

## API 路由

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/books/:id/notes` | 获取某本书的所有笔记 |
| POST | `/api/notes` | 创建/更新笔记 |
| DELETE | `/api/notes/:id` | 删除笔记 |
| POST | `/api/books/:id/ai-coach` | AI教练对话（SSE流式） |
| GET | `/api/books/:id/notebook` | 获取对话历史 + 编译笔记 |

### POST /api/notes

```json
// Request
{ "id": "rn_xxx", "bookId": "b_xxx", "pageNumber": 42,
  "quotedText": "il ne faut jamais...", "reflection": "读到这句..." }

// Response
{ "ok": true }
```

### POST /api/books/:id/ai-coach（SSE流式）

```json
// Request
{ "message": "用户的回答", "action": "chat" | "compile" }

// SSE events
data: {"type":"thinking","content":"..."}
data: {"type":"message","content":"..."}
data: {"type":"compiled","note":"完整笔记文本"}
data: {"type":"done"}
```

首次对话时系统自动附上所有笔记作为上下文。

## 前端变更

### 1. 阅读器浮窗（修改现有）

在选中文本弹出的浮动菜单中，翻译按钮旁边增加"✎ 写感想"按钮。点击后弹出输入框，保存为 ReadingNote。两个按钮各自独立，用户可分别触发。

涉及文件：
- `src/components/reader/TextReader.tsx` — 浮动菜单增加按钮
- `src/components/reader/PdfLayoutReader.tsx` — 同上
- `src/components/reader/DocumentReader.tsx` — 同上
- `src/pages/BookDetail.tsx` — 处理 note 保存逻辑

### 2. 侧栏（修改 BookDetail）

- "Translations" tab 改名为"笔记"
- 每条卡片优先展示感想，翻译默认折叠（点击展开）
- 没有感想的纯翻译条目保留兼容

涉及文件：
- `src/pages/BookDetail.tsx`

### 3. Navbar（修改现有）

新增"📓 笔记本"导航项，路由 `/notes`。

涉及文件：
- `src/components/layout/Navbar.tsx`

### 4. 笔记本页面（新建）

双栏布局页面：

**左栏（笔记时间线）**：
- 按日期分组的笔记卡片
- 每条显示：页码链接（可跳回原文）、原文摘录、感想
- 空白状态：引导用户去阅读时记录感想

**右栏（AI教练面板）**：
- 初始状态：显示"开始AI对话"按钮
- 对话中：消息气泡 + 输入框 + "生成完整笔记"按钮
- 已生成：显示编辑中的完整笔记

涉及文件：
- `src/pages/Notebook.tsx`（新建）
- `src/pages/NotebookDetail.tsx`（新建，单本书视图）

### 5. 路由

```tsx
// App.tsx
<Route path="/notes" element={<Notebook />} />
<Route path="/notes/:bookId" element={<NotebookDetail />} />
```

## AI教练实现

### System Prompt

```
你是一位细心的阅读教练。你正在和一位中文读者讨论他正在读的一本法语/英语原版书。

你的任务是：
1. 仔细阅读用户的所有笔记，找出其中反复出现的主题、情感线索、矛盾或有趣的联系
2. 每次只问一个开放性问题，引导用户深化自己的思考
3. 不要替用户下结论，不要给"标准答案"，而是帮用户发现自己的洞察
4. 当用户请求生成笔记时，基于对话内容和原始笔记，合成一段流畅的中文阅读笔记
5. 笔记应保留用户自己的语言风格和感受，只做梳理和润色，不要发明用户没说过的话
6. 适当保留原文中的外语金句

注意：
- 不要问"阅读理解题"（如"作者想表达什么"）
- 问关于用户的感受、联想、困惑、共鸣
- 一次只问一个问题
- 回复简洁，不超过3句话
```

### 对话流程

1. 用户点击"开始对话" → 系统加载所有笔记 + 书籍信息
2. 发送给 DeepSeek（system prompt + notes context）→ AI 提出第一个问题
3. 用户回答 → AI 追问（多轮，SSE流式）
4. 用户点击"生成完整笔记" → action=compile → AI 合成笔记
5. 笔记可编辑。对话可随时继续。

## 完成标准

- [ ] 选中文本可以"写感想"，感想保存并显示在侧栏
- [ ] 侧栏"笔记"tab 正常展示，翻译可折叠
- [ ] 笔记本页面正常展示所有书籍的笔记
- [ ] 单本书笔记本双栏布局正常
- [ ] AI教练对话流畅（SSE），多轮无丢失
- [ ] 生成完整笔记功能正常
- [ ] 笔记可编辑、可删除
- [ ] 从笔记本可跳回原文对应位置
- [ ] 现有翻译功能不受影响
