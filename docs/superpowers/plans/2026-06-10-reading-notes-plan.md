# 阅读笔记功能 — 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在阅读器中增加"写感想"和"AI教练对话"功能，新建阅读笔记本页面。

**Architecture:** 复用现有 Express + SQLite + DeepSeek API 链路。新增 `reading_notes` 和 `ai_conversations` 两张表，5个API路由。前端新增 Notebook/NotebookDetail 两个页面，修改 TranslationPanel 和侧栏。

**Tech Stack:** React 19 + TypeScript + Tailwind CSS 4 + Express + SQLite (node:sqlite) + DeepSeek API

---

## 文件结构

| 文件 | 操作 | 职责 |
|------|------|------|
| `src/types.ts` | 修改 | 新增 ReadingNote、AiConversation 类型 |
| `server/appStateDb.ts` | 修改 | 新增两张表 + prepared statements + CRUD |
| `electron/serverApp.ts` | 修改 | 新增5个API路由 |
| `src/components/reader/TranslationPanel.tsx` | 修改 | 拆分为选择操作栏 + 翻译/感想两个面板 |
| `src/components/reader/ReflectionPanel.tsx` | 新建 | 感想输入弹出面板 |
| `src/pages/BookDetail.tsx` | 修改 | 侧栏 "Translations" → "笔记" + 折叠翻译 |
| `src/components/layout/Navbar.tsx` | 修改 | 新增"笔记本"导航项 |
| `src/pages/Notebook.tsx` | 新建 | 笔记本列表页（有笔记的书籍列表） |
| `src/pages/NotebookDetail.tsx` | 新建 | 单本书笔记本（双栏：笔记时间线 + AI教练） |
| `src/App.tsx` | 修改 | 新增两条路由 |

---

### Task 1: 数据模型 — 类型定义

**Files:**
- Modify: `src/types.ts`

- [ ] **Step 1: 在 types.ts 末尾添加 ReadingNote 和 AiConversation 类型**

在文件末尾追加：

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

- [ ] **Step 2: 验证**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/types.ts
git commit -m "feat: add ReadingNote and AiConversation types"
```

---

### Task 2: 数据库 — 建表 + prepared statements

**Files:**
- Modify: `server/appStateDb.ts`

- [ ] **Step 1: 在构造函数 SQL 中添加建表语句**

在 [server/appStateDb.ts:128](server/appStateDb.ts#L128) 的 `this.database.exec(...)` 调用中，在最后一个 `);` 之后、反引号之前，添加：

```ts
// In the exec() call after the review_log table creation:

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

- [ ] **Step 2: 声明 prepared statement 成员变量**

在 `private deleteReviewLogStatement;` 行后添加：

```ts
  private selectNotesByBookStatement;
  private upsertNoteStatement;
  private deleteNoteStatement;
  private getConversationByBookStatement;
  private upsertConversationStatement;
  private deleteNotesByBookStatement;
  private deleteConversationByBookStatement;
```

- [ ] **Step 3: 在构造函数中初始化 prepared statements**

在 `this.deleteReviewLogStatement = ...` 之后，`this.ensureScheduleStatement = ...` 之前添加：

```ts
    this.selectNotesByBookStatement = this.database.prepare(
      'SELECT * FROM reading_notes WHERE book_id = ? ORDER BY created_at DESC'
    );
    this.upsertNoteStatement = this.database.prepare(
      `INSERT INTO reading_notes (id, book_id, page_number, quoted_text, reflection, translation_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         page_number = excluded.page_number, quoted_text = excluded.quoted_text,
         reflection = excluded.reflection, translation_id = excluded.translation_id`
    );
    this.deleteNoteStatement = this.database.prepare('DELETE FROM reading_notes WHERE id = ?');
    this.getConversationByBookStatement = this.database.prepare(
      'SELECT * FROM ai_conversations WHERE book_id = ?'
    );
    this.upsertConversationStatement = this.database.prepare(
      `INSERT INTO ai_conversations (id, book_id, messages, compiled_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(book_id) DO UPDATE SET
         messages = excluded.messages, compiled_note = excluded.compiled_note,
         updated_at = excluded.updated_at`
    );
    this.deleteNotesByBookStatement = this.database.prepare(
      'DELETE FROM reading_notes WHERE book_id = ?'
    );
    this.deleteConversationByBookStatement = this.database.prepare(
      'DELETE FROM ai_conversations WHERE book_id = ?'
    );
```

- [ ] **Step 4: 在类中添加公开方法**

在 `toggleVocabPause` 方法之后（约 [server/appStateDb.ts:421](server/appStateDb.ts#L421)），添加：

```ts
  // ── Reading Notes ──

  getNotesForBook(bookId: string): ReadingNote[] {
    const rows = this.selectNotesByBookStatement.all(bookId) as Record<string, unknown>[];
    return rows.map(mapNoteRow);
  }

  upsertNote(note: ReadingNote): void {
    this.upsertNoteStatement.run(
      note.id, note.bookId, note.pageNumber ?? null, note.quotedText ?? null,
      note.reflection, note.translationId ?? null, note.createdAt
    );
  }

  deleteNote(noteId: string): void {
    this.deleteNoteStatement.run(noteId);
  }

  // ── AI Conversations ──

  getConversationForBook(bookId: string): AiConversation | null {
    const row = this.getConversationByBookStatement.get(bookId) as Record<string, unknown> | undefined;
    return row ? mapConversationRow(row) : null;
  }

  upsertConversation(conversation: AiConversation): void {
    this.upsertConversationStatement.run(
      conversation.id, conversation.bookId,
      JSON.stringify(conversation.messages),
      conversation.compiledNote ?? null,
      conversation.createdAt, conversation.updatedAt
    );
  }
```

- [ ] **Step 5: 修改 deletePersistedBook 方法**

在 `deletePersistedBook` 方法的事务中，`this.deleteTranslationsByBookStatement.run(bookId);` 之后添加：

```ts
      this.deleteNotesByBookStatement.run(bookId);
      this.deleteConversationByBookStatement.run(bookId);
```

- [ ] **Step 6: 在文件末尾添加 map 函数和导出**

在 `mapTranslationRow` 函数之后，`serializeBook` 之前，添加：

```ts
function mapNoteRow(row: Record<string, unknown>): ReadingNote {
  return {
    id: String(row.id),
    bookId: String(row.book_id),
    pageNumber: row.page_number == null ? undefined : Number(row.page_number),
    quotedText: row.quoted_text ? String(row.quoted_text) : undefined,
    reflection: String(row.reflection),
    translationId: row.translation_id ? String(row.translation_id) : undefined,
    createdAt: String(row.created_at),
  };
}

function mapConversationRow(row: Record<string, unknown>): AiConversation {
  return {
    id: String(row.id),
    bookId: String(row.book_id),
    messages: typeof row.messages === 'string' ? JSON.parse(row.messages) : [],
    compiledNote: row.compiled_note ? String(row.compiled_note) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
```

在文件末尾添加导出（`export const deleteVocabEntry` 行之后）：

```ts
export const getNotesForBook = (bookId: string) => defaultDb.getNotesForBook(bookId);
export const upsertNote = (note: ReadingNote) => defaultDb.upsertNote(note);
export const deleteNote = (noteId: string) => defaultDb.deleteNote(noteId);
export const getConversationForBook = (bookId: string) => defaultDb.getConversationForBook(bookId);
export const upsertConversation = (conversation: AiConversation) => defaultDb.upsertConversation(conversation);
```

需要在文件顶部添加 import：
```ts
import type { Book, VocabEntry, TranslatedSentence, ReadingNote, AiConversation, ReviewStats, ReviewDueWord, ReviewResult } from '../src/types';
```

- [ ] **Step 7: 验证**

```bash
npx tsc --noEmit
```

- [ ] **Step 8: Commit**

```bash
git add server/appStateDb.ts
git commit -m "feat: add reading_notes and ai_conversations tables with CRUD"
```

---

### Task 3: API 路由

**Files:**
- Modify: `electron/serverApp.ts`

- [ ] **Step 1: 添加 import**

在 `serverApp.ts` 顶部的 import 中，从 types 导入新增类型：

```ts
import type { Book, ReaderBookmark, VocabEntry, ReviewResult, ParsedBookContent, ReadingNote, AiConversation } from '../src/types';
```

- [ ] **Step 2: 添加 notes API 路由**

在 `app.delete('/api/vocab/:id', ...)` 之后，`app.post('/api/translate', ...)` 之前，添加：

```ts
  // ── Reading Notes ──

  app.get('/api/books/:id/notes', (req, res) => {
    try {
      const notes = db.getNotesForBook(req.params.id);
      res.json(notes);
    } catch (error) {
      res.status(500).json({ error: 'Failed to load reading notes.' });
    }
  });

  app.post('/api/notes', (req, res) => {
    const body = req.body as { id?: unknown; bookId?: unknown; pageNumber?: unknown; quotedText?: unknown; reflection?: unknown; translationId?: unknown; createdAt?: unknown };
    if (!body.id || !body.bookId || !body.reflection) {
      return res.status(400).json({ error: 'id, bookId, and reflection are required.' });
    }
    try {
      const note: ReadingNote = {
        id: String(body.id),
        bookId: String(body.bookId),
        pageNumber: body.pageNumber != null ? Number(body.pageNumber) : undefined,
        quotedText: typeof body.quotedText === 'string' ? body.quotedText : undefined,
        reflection: String(body.reflection),
        translationId: typeof body.translationId === 'string' ? body.translationId : undefined,
        createdAt: typeof body.createdAt === 'string' ? body.createdAt : new Date().toISOString(),
      };
      db.upsertNote(note);
      res.json({ ok: true, id: note.id });
    } catch (error) {
      res.status(500).json({ error: 'Failed to save reading note.' });
    }
  });

  app.delete('/api/notes/:id', (req, res) => {
    try {
      db.deleteNote(req.params.id);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete reading note.' });
    }
  });
```

- [ ] **Step 3: 添加 notebook + AI coach API 路由**

在 notes API 后面添加：

```ts
  // ── Notebook & AI Coach ──

  app.get('/api/books/:id/notebook', (req, res) => {
    try {
      const notes = db.getNotesForBook(req.params.id);
      const conversation = db.getConversationForBook(req.params.id);
      res.json({ notes, conversation });
    } catch (error) {
      res.status(500).json({ error: 'Failed to load notebook.' });
    }
  });

  app.post('/api/books/:id/ai-coach', async (req, res) => {
    try {
      const bookId = req.params.id;
      const body = req.body as { message?: string; action?: 'chat' | 'compile' };
      const userMessage = typeof body.message === 'string' ? body.message.trim() : '';
      const action = body.action === 'compile' ? 'compile' : 'chat';

      const apiKey = getDeepseekApiKey();
      if (!apiKey) {
        return res.status(400).json({ error: 'DeepSeek API key is not configured.' });
      }

      const notes = db.getNotesForBook(bookId);
      const conversation = db.getConversationForBook(bookId);
      const book = db.getBookById(bookId);

      if (!book) return res.status(404).json({ error: 'Book not found.' });

      const messages: Array<{ role: string; content: string }> = [];

      // System prompt
      messages.push({
        role: 'system',
        content: `你是一位细心的阅读教练。你正在和一位中文读者讨论他正在读的一本${book.language === 'FR' ? '法语' : '英语'}原版书《${book.title}》。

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

用户的阅读笔记如下：
${notes.map((n, i) => `[${i + 1}] P.${n.pageNumber ?? '?'} ${n.quotedText ? `"${n.quotedText}" — ` : ''}${n.reflection}`).join('\n\n')}`,
      });

      // Add conversation history
      if (conversation) {
        for (const msg of conversation.messages) {
          messages.push({ role: msg.role, content: msg.content });
        }
      }

      // Add current user message
      if (action === 'compile') {
        messages.push({
          role: 'user',
          content: userMessage || '请基于我们的对话和我的笔记，帮我生成一段完整的阅读笔记。',
        });
      } else if (userMessage) {
        messages.push({ role: 'user', content: userMessage });
      }

      // SSE stream
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('\n');

      try {
        const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: 'deepseek-chat',
            messages,
            max_tokens: action === 'compile' ? 1200 : 400,
            temperature: 0.5,
            stream: true,
          }),
        });

        if (!response.ok) {
          const errText = await response.text();
          res.write(`data: ${JSON.stringify({ type: 'error', content: `API error ${response.status}` })}\n\n`);
          res.end();
          return;
        }

        const reader = response.body?.getReader();
        if (!reader) {
          res.write(`data: ${JSON.stringify({ type: 'error', content: 'No response stream' })}\n\n`);
          res.end();
          return;
        }

        const decoder = new TextDecoder();
        let fullContent = '';
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            const dataStr = line.slice(6).trim();
            if (dataStr === '[DONE]') continue;
            try {
              const parsed = JSON.parse(dataStr) as { choices?: Array<{ delta?: { content?: string } }> };
              const content = parsed.choices?.[0]?.delta?.content;
              if (content) {
                fullContent += content;
                res.write(`data: ${JSON.stringify({ type: 'chunk', content })}\n\n`);
              }
            } catch {
              // skip parse errors on partial chunks
            }
          }
        }

        // Save to conversation
        const now = new Date().toISOString();
        const existingConv = db.getConversationForBook(bookId);
        const aiMessage = { role: 'assistant' as const, content: fullContent, timestamp: now };

        if (action === 'compile') {
          const conv: AiConversation = {
            id: existingConv?.id ?? `conv_${bookId}`,
            bookId,
            messages: [...(existingConv?.messages ?? []), { role: 'user' as const, content: userMessage || '请帮我生成阅读笔记', timestamp: now }, aiMessage],
            compiledNote: fullContent,
            createdAt: existingConv?.createdAt ?? now,
            updatedAt: now,
          };
          db.upsertConversation(conv);
          res.write(`data: ${JSON.stringify({ type: 'compiled', note: fullContent })}\n\n`);
        } else {
          const conv: AiConversation = {
            id: existingConv?.id ?? `conv_${bookId}`,
            bookId,
            messages: [...(existingConv?.messages ?? []), { role: 'user' as const, content: userMessage, timestamp: now }, aiMessage],
            compiledNote: existingConv?.compiledNote ?? undefined,
            createdAt: existingConv?.createdAt ?? now,
            updatedAt: now,
          };
          db.upsertConversation(conv);
        }

        res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
        res.end();
      } catch (error) {
        res.write(`data: ${JSON.stringify({ type: 'error', content: getErrorMessage(error, 'AI coach request failed.') })}\n\n`);
        res.end();
      }
    } catch (error) {
      res.status(500).json({ error: 'Failed to start AI coach.' });
    }
  });
```

- [ ] **Step 4: 验证编译**

```bash
npx tsc --noEmit
```

- [ ] **Step 5: Commit**

```bash
git add electron/serverApp.ts
git commit -m "feat: add reading notes and AI coach API routes"
```

---

### Task 4: 感想输入面板 — ReflectionPanel 组件

**Files:**
- Create: `src/components/reader/ReflectionPanel.tsx`

- [ ] **Step 1: 创建 ReflectionPanel.tsx**

```tsx
import { useState } from 'react';
import { motion } from 'motion/react';
import { BookmarkPlus, X } from 'lucide-react';
import type { ReadingNote } from '../../types';

interface ReflectionPanelProps {
  text: string;
  pageNumber: number;
  bookId: string;
  onSave: (note: ReadingNote) => void;
  onClose: () => void;
}

export function ReflectionPanel({
  text,
  pageNumber,
  bookId,
  onSave,
  onClose,
}: ReflectionPanelProps) {
  const [reflection, setReflection] = useState('');
  const [saved, setSaved] = useState(false);

  const handleSave = () => {
    const trimmed = reflection.trim();
    if (!trimmed) return;

    onSave({
      id: `rn_${Date.now()}`,
      bookId,
      pageNumber,
      quotedText: text,
      reflection: trimmed,
      createdAt: new Date().toISOString(),
    });

    try {
      fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: `rn_${Date.now()}`,
          bookId,
          pageNumber,
          quotedText: text,
          reflection: trimmed,
          createdAt: new Date().toISOString(),
        }),
      }).catch(() => {});
    } catch {
      // Non-critical
    }

    setSaved(true);
    setTimeout(() => onClose(), 600);
  };

  const displayText = text.length > 100 ? text.slice(0, 97) + '…' : text;

  return (
    <motion.div
      drag
      dragMomentum={false}
      initial={{ opacity: 0, x: 28, y: 16 }}
      animate={{ opacity: 1, x: 0, y: 0 }}
      exit={{ opacity: 0, x: 28, y: 16 }}
      className="fixed right-4 top-24 z-[200] w-[min(26rem,calc(100vw-1.5rem))] md:right-6"
    >
      <div className="bg-surface rounded-2xl shadow-2xl border border-accent/20 overflow-hidden cursor-grab active:cursor-grabbing">
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-bg bg-bg/60">
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted mb-1">
              Page {pageNumber} · 写感想
            </p>
            <p className="text-sm text-text-primary leading-snug line-clamp-2 italic">
              &ldquo;{displayText}&rdquo;
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-text-muted hover:text-text-primary transition-colors flex-shrink-0 mt-0.5"
          >
            <X size={18} />
          </button>
        </div>

        <div className="px-5 py-4">
          {saved ? (
            <div className="py-6 text-center">
              <p className="text-sm text-accent font-medium">感想已保存 ✨</p>
            </div>
          ) : (
            <>
              <textarea
                value={reflection}
                onChange={(e) => setReflection(e.target.value)}
                placeholder="写下你的感受..."
                rows={5}
                className="w-full rounded-xl border border-border bg-bg px-4 py-3 text-sm text-text-primary placeholder:text-text-muted resize-none focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all"
                autoFocus
              />
              <div className="flex justify-end mt-3">
                <button
                  onClick={handleSave}
                  disabled={!reflection.trim()}
                  className="bg-accent text-white py-2.5 px-6 rounded-full text-xs font-bold hover:bg-opacity-90 transition-all disabled:opacity-30 flex items-center gap-2"
                >
                  <BookmarkPlus size={13} />
                  保存感想
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </motion.div>
  );
}
```

- [ ] **Step 2: 验证编译**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/components/reader/ReflectionPanel.tsx
git commit -m "feat: add ReflectionPanel component"
```

---

### Task 5: 阅读器集成 — 选中文本弹出操作选择

**Files:**
- Modify: `src/components/reader/DocumentReader.tsx`
- Modify: `src/components/reader/PdfLayoutReader.tsx`

- [ ] **Step 1: DocumentReader — 修改 selection 处理逻辑**

在 DocumentReader.tsx 中，找到 `handleSelection` 和 `sentenceSelection` 相关代码。当前逻辑是：选中含空格的文本 → 设置 `sentenceSelection` → 显示 TranslationPanel。

修改方案：当选中有空格文本时，先显示一个轻量选择条（两个按钮：翻译、写感想），用户点击后再打开对应面板。

在 DocumentReader.tsx 的 import 区域添加：
```tsx
import { ReflectionPanel } from './ReflectionPanel';
```

添加新状态（在 `sentenceSelection` 后面）：
```tsx
const [selectionAction, setSelectionAction] = useState<'translate' | 'reflect' | null>(null);
```

修改 TranslationPanel 渲染条件：`sentenceSelection && selectionAction === 'translate'`

在 TranslationPanel 退出之前插入选择条（当 `sentenceSelection && !selectionAction` 时）和 ReflectionPanel（当 `sentenceSelection && selectionAction === 'reflect'` 时）。

在 `TranslationPanel` 的 `<AnimatePresence>` 块之前插入：

```tsx
      {/* Selection action bar */}
      <AnimatePresence>
        {sentenceSelection && !selectionAction && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            className="fixed left-1/2 -translate-x-1/2 bottom-24 z-[200] flex gap-3 bg-surface rounded-2xl shadow-2xl border border-border px-4 py-3"
          >
            <button
              onClick={() => setSelectionAction('translate')}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-bg border border-border text-text-secondary hover:text-text-primary hover:border-accent/30 transition-all text-sm font-medium"
            >
              🌐 翻译
            </button>
            <button
              onClick={() => setSelectionAction('reflect')}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-accent text-white hover:bg-opacity-90 transition-all text-sm font-bold"
            >
              ✎ 写感想
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Reflection panel */}
      <AnimatePresence>
        {sentenceSelection && selectionAction === 'reflect' && (
          <ReflectionPanel
            text={sentenceSelection.text}
            pageNumber={sentenceSelection.pageNumber}
            bookId={book.id}
            onSave={(note) => {
              onSaveReflection(note);
            }}
            onClose={() => {
              setSelectionAction(null);
              setSentenceSelection(null);
            }}
          />
        )}
      </AnimatePresence>
```

修改 TranslationPanel 渲染条件：

```tsx
        {sentenceSelection && selectionAction === 'translate' && (
```

修改 `onClose` 行为，在关闭 TranslationPanel 时同时重置：
```tsx
            onClose={() => {
              setSentenceSelection(null);
              setSelectionAction(null);
            }}
```

在组件 props 中添加 `onSaveReflection`：

查看 DocumentReader 的 props 解构，添加：
```tsx
onSaveReflection,
```

在 DocumentReader 的 interface 中添加：

```tsx
  onSaveReflection: (note: ReadingNote) => void;
```

在文件顶部 import 中添加：
```tsx
import type { Book, JumpTarget, VocabEntry, TranslatedSentence, ReadingNote } from '../../types';
```

- [ ] **Step 2: PdfLayoutReader — 同样修改**

与 Step 1 相同的逻辑，在 PdfLayoutReader.tsx 中进行相同修改：
- Import ReflectionPanel 和 ReadingNote
- 添加 `selectionAction` 状态
- 添加选择操作条和 ReflectionPanel
- 修改 TranslationPanel 渲染条件
- 添加 `onSaveReflection` prop

- [ ] **Step 3: 验证编译**

```bash
npx tsc --noEmit
```

- [ ] **Step 4: Commit**

```bash
git add src/components/reader/DocumentReader.tsx src/components/reader/PdfLayoutReader.tsx
git commit -m "feat: add reflect action to text selection in readers"
```

---

### Task 6: BookDetail — 侧栏改造 + 桥接 onSaveReflection

**Files:**
- Modify: `src/pages/BookDetail.tsx`

- [ ] **Step 1: 加载笔记数据**

在 BookDetail 中添加笔记状态和加载逻辑。在 `bookTranslations` 状态旁边添加：

```tsx
const [bookNotes, setBookNotes] = useState<ReadingNote[]>([]);
```

在加载 translations 的 useEffect 旁边添加：

```tsx
  useEffect(() => {
    if (!id) return;
    fetch(`/api/books/${id}/notes`)
      .then(r => r.json())
      .then((data: ReadingNote[]) => setBookNotes(Array.isArray(data) ? data : []))
      .catch(() => {});
  }, [id]);
```

- [ ] **Step 2: 添加 onSaveReflection 回调**

```tsx
  const handleSaveReflection = useCallback(async (note: ReadingNote) => {
    setBookNotes(prev => [note, ...prev]);
  }, []);
```

- [ ] **Step 3: 将 onSaveReflection 传入 Reader 组件**

在 DocumentReader/PdfLayoutReader 的 props 中添加：
```tsx
onSaveReflection={handleSaveReflection}
```

- [ ] **Step 4: 侧栏 — 修改 tab 标签**

将 "Translations" 改为 "笔记"：
```tsx
                <button
                  onClick={() => setActiveTab('translations')}
```
中的 `Translations` 文字改为 `笔记`。

同时修改 activeTab 类型，将 `'translations'` 改名为保持兼容。实际上不改类型名，只改显示文字即可。

- [ ] **Step 5: 侧栏 — 合并显示翻译和笔记**

修改 translations tab 内容，将笔记和翻译合并显示，按时间倒序混合排列。每条卡片：
- 如果是笔记（有reflection），优先展示感想，翻译折叠
- 如果是纯翻译（无关联笔记），照常展示但去掉突出样式

在 translations tab 中，将笔记和翻译合并为一个列表：

```tsx
  const mergedEntries = useMemo(() => {
    const items: Array<{
      type: 'note' | 'translation';
      id: string;
      pageNumber: number;
      createdAt: string;
      note?: ReadingNote;
      translation?: TranslatedSentence;
    }> = [];

    for (const note of bookNotes) {
      items.push({ type: 'note', id: note.id, pageNumber: note.pageNumber ?? 0, createdAt: note.createdAt, note });
    }
    for (const t of bookTranslations) {
      // Skip translations that already have a note linked
      if (bookNotes.some(n => n.translationId === t.id)) continue;
      items.push({ type: 'translation', id: t.id, pageNumber: t.pageNumber, createdAt: t.savedAt, translation: t });
    }

    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }, [bookNotes, bookTranslations]);
```

然后在模板中渲染 `mergedEntries`，笔记卡片优先展示感想，翻译折叠：

```tsx
  {mergedEntries.length > 0 ? (
    <div className="space-y-3 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:pr-1">
      {mergedEntries.map((item) => (
        <motion.div
          key={item.id}
          initial={{ opacity: 0, x: 10 }}
          animate={{ opacity: 1, x: 0 }}
          onClick={() => {
            if (canJumpToCollectedWord) {
              setJumpToTranslationId(item.type === 'translation' ? item.id : undefined);
              // For notes, we could jump to pageNumber
              if (item.type === 'note' && item.note?.pageNumber != null) {
                setJumpToVocabId(null);
                // Use a different mechanism to jump to page
              }
            }
          }}
          className={clsx(
            'group rounded-2xl border border-transparent bg-bg px-4 py-3.5 transition-all text-left',
            canJumpToCollectedWord ? 'cursor-pointer hover:border-border hover:bg-surface' : ''
          )}
        >
          <div className="flex items-start justify-between gap-3 mb-2">
            <span className="text-[10px] font-bold uppercase tracking-widest text-text-muted">
              Page {item.pageNumber}
              {item.type === 'note' ? ' · 感想' : ' · 翻译'}
            </span>
            <button
              onClick={(event) => {
                event.stopPropagation();
                if (item.type === 'note') {
                  handleDeleteNote(item.id);
                } else {
                  handleDeleteTranslation(item.id);
                }
              }}
              className="text-text-muted opacity-0 group-hover:opacity-100 hover:text-red-500 transition-all"
            >
              <Trash2 size={13} />
            </button>
          </div>
          {item.note && (
            <>
              {item.note.quotedText && (
                <p className="text-sm font-serif leading-relaxed text-text-primary mb-2 italic">"{item.note.quotedText}"</p>
              )}
              <p className="text-xs text-accent font-medium leading-relaxed mb-2">💭 {item.note.reflection}</p>
              {item.translation && (
                <details className="mt-1">
                  <summary className="text-[10px] text-text-muted cursor-pointer hover:text-text-secondary">翻译</summary>
                  <p className="text-xs text-text-secondary mt-1 pl-2 border-l-2 border-border">{item.translation.translation}</p>
                </details>
              )}
            </>
          )}
          {item.translation && !item.note && (
            <>
              <p className="text-sm font-serif leading-relaxed text-text-primary mb-2 line-clamp-3 italic">"{item.translation.text}"</p>
              <div className="h-px bg-border/40 w-full mb-2" />
              <p className="text-xs text-accent font-medium leading-relaxed">{item.translation.translation}</p>
            </>
          )}
        </motion.div>
      ))}
    </div>
  ) : (
    <div className="py-12 text-center lg:flex lg:flex-1 lg:items-center lg:justify-center">
      <p className="text-xs text-text-muted font-medium">暂无笔记或翻译。</p>
    </div>
  )}
```

添加 `handleDeleteNote` 回调：

```tsx
  const handleDeleteNote = useCallback(async (noteId: string) => {
    const previous = bookNotes;
    setBookNotes(prev => prev.filter(n => n.id !== noteId));
    try {
      await fetch(`/api/notes/${noteId}`, { method: 'DELETE' });
    } catch {
      setBookNotes(previous);
    }
  }, [bookNotes]);
```

需要 import ReadingNote：
```tsx
import type { Book, JumpTarget, TranslatedSentence, VocabEntry, ReadingNote } from '../types';
```

- [ ] **Step 6: 验证编译**

```bash
npx tsc --noEmit
```

- [ ] **Step 7: Commit**

```bash
git add src/pages/BookDetail.tsx
git commit -m "feat: merge notes into sidebar with collapsible translations"
```

---

### Task 7: Navbar — 新增笔记本入口

**Files:**
- Modify: `src/components/layout/Navbar.tsx`

- [ ] **Step 1: 添加导航项**

在 navItems 数组中添加：

```tsx
import { Home, Library, BookMarked, Languages, Settings, X, Eye, EyeOff, Moon, Sun, BookOpen } from 'lucide-react';
```

```tsx
  const navItems = [
    { name: 'Dashboard', path: '/', icon: Home },
    { name: 'Bookshelf', path: '/books', icon: Library },
    { name: 'Vocabulary', path: '/vocab', icon: BookMarked },
    { name: 'Translations', path: '/translations', icon: Languages },
    { name: 'Notebook', path: '/notes', icon: BookOpen },
  ];
```

- [ ] **Step 2: 验证编译**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/components/layout/Navbar.tsx
git commit -m "feat: add Notebook nav entry"
```

---

### Task 8: Notebook 页面 — 笔记本列表

**Files:**
- Create: `src/pages/Notebook.tsx`

- [ ] **Step 1: 创建 Notebook.tsx**

这是笔记本入口页，展示所有有笔记的书籍列表。

```tsx
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageWrapper } from '../components/layout/PageWrapper';
import { BookOpen, ArrowRight } from 'lucide-react';
import { motion } from 'motion/react';
import type { Book, ReadingNote } from '../types';
import { useApp } from '../context/AppContext';

interface BookWithNotes {
  book: Book;
  noteCount: number;
  latestNote?: ReadingNote;
}

export default function Notebook() {
  const { state } = useApp();
  const [booksWithNotes, setBooksWithNotes] = useState<BookWithNotes[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      const results: BookWithNotes[] = [];
      for (const book of state.books) {
        try {
          const r = await fetch(`/api/books/${book.id}/notes`);
          const notes: ReadingNote[] = await r.json();
          if (Array.isArray(notes) && notes.length > 0) {
            results.push({
              book,
              noteCount: notes.length,
              latestNote: notes[0],
            });
          }
        } catch {
          // skip
        }
      }
      setBooksWithNotes(results);
      setLoading(false);
    }
    load();
  }, [state.books]);

  if (loading) {
    return (
      <PageWrapper>
        <div className="py-20 text-center">
          <p className="text-text-muted text-sm">加载中...</p>
        </div>
      </PageWrapper>
    );
  }

  return (
    <PageWrapper>
      <div className="mb-10">
        <h1 className="text-4xl font-serif font-bold text-text-primary tracking-tight mb-3">阅读笔记本</h1>
        <p className="text-text-secondary text-sm leading-relaxed max-w-xl">
          这里记录了你读每本书时的感想。点击一本书，回顾你的阅读心流，或者和AI一起整理一篇完整的阅读笔记。
        </p>
      </div>

      {booksWithNotes.length === 0 ? (
        <div className="py-20 text-center">
          <BookOpen size={48} className="mx-auto text-text-muted mb-4" />
          <p className="text-text-secondary font-medium mb-2">还没有阅读笔记</p>
          <p className="text-text-muted text-sm">
            打开一本书，选中喜欢的句子，点击"写感想"开始记录。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {booksWithNotes.map(({ book, noteCount, latestNote }) => (
            <motion.div
              key={book.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
            >
              <Link
                to={`/notes/${book.id}`}
                className="block bg-surface border border-border rounded-2xl p-6 hover:border-accent/30 hover:shadow-md transition-all group"
              >
                <div className="flex items-start gap-4 mb-4">
                  <div
                    className="w-12 h-16 rounded-md flex-shrink-0 shadow-sm"
                    style={{ backgroundColor: book.coverColor }}
                  />
                  <div className="min-w-0">
                    <h3 className="font-serif font-bold text-text-primary text-lg leading-tight truncate">
                      {book.title}
                    </h3>
                    <p className="text-text-muted text-sm italic mt-0.5">{book.author}</p>
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs text-text-muted mb-3">
                  <span className="bg-bg px-2 py-1 rounded-full font-bold">{noteCount} 条感想</span>
                </div>

                {latestNote && (
                  <p className="text-xs text-text-secondary line-clamp-2 leading-relaxed mb-4 pl-3 border-l-2 border-accent/30">
                    {latestNote.reflection.slice(0, 80)}{latestNote.reflection.length > 80 ? '...' : ''}
                  </p>
                )}

                <div className="flex items-center gap-2 text-accent text-xs font-bold group-hover:gap-3 transition-all">
                  查看笔记本 <ArrowRight size={14} />
                </div>
              </Link>
            </motion.div>
          ))}
        </div>
      )}
    </PageWrapper>
  );
}
```

- [ ] **Step 2: 验证编译**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/pages/Notebook.tsx
git commit -m "feat: add Notebook list page"
```

---

### Task 9: NotebookDetail 页面 — 双栏笔记本 + AI教练

**Files:**
- Create: `src/pages/NotebookDetail.tsx`

- [ ] **Step 1: 创建 NotebookDetail.tsx**

这是单本书笔记本页面，双栏布局：左笔记时间线 + 右AI教练。

```tsx
import { useParams, useNavigate } from 'react-router-dom';
import { useState, useEffect, useCallback, useRef } from 'react';
import { PageWrapper } from '../components/layout/PageWrapper';
import { ArrowLeft, Send, Sparkles, Loader2 } from 'lucide-react';
import { motion } from 'motion/react';
import { useApp } from '../context/AppContext';
import type { Book, ReadingNote, AiConversation } from '../types';

export default function NotebookDetail() {
  const { bookId } = useParams<{ bookId: string }>();
  const navigate = useNavigate();
  const { state } = useApp();
  const book = state.books.find(b => b.id === bookId);

  const [notes, setNotes] = useState<ReadingNote[]>([]);
  const [conversation, setConversation] = useState<AiConversation | null>(null);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [loading, setLoading] = useState(true);
  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!bookId) return;
    async function load() {
      try {
        const r = await fetch(`/api/books/${bookId}/notebook`);
        const data = await r.json();
        setNotes(data.notes ?? []);
        setConversation(data.conversation ?? null);
      } catch {
        // ignore
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [bookId]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversation?.messages, streamingContent]);

  const handleSend = useCallback(async (action: 'chat' | 'compile' = 'chat', overrideMessage?: string) => {
    const message = (overrideMessage ?? input).trim();
    if (!message && action === 'chat') return;
    if (!bookId) return;

    setStreaming(true);
    setStreamingContent('');
    setInput('');

    try {
      const r = await fetch(`/api/books/${bookId}/ai-coach`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, action }),
      });

      if (!r.ok) throw new Error('Failed');

      const reader = r.body?.getReader();
      if (!reader) throw new Error('No stream');

      const decoder = new TextDecoder();
      let buffer = '';
      let fullContent = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const event = JSON.parse(line.slice(6));
            if (event.type === 'chunk') {
              fullContent += event.content;
              setStreamingContent(fullContent);
            } else if (event.type === 'compiled') {
              setConversation(prev => prev ? { ...prev, compiledNote: event.note } : null);
            } else if (event.type === 'error') {
              console.error('AI coach error:', event.content);
            }
          } catch {
            // skip
          }
        }
      }

      // Reload conversation
      const reloadR = await fetch(`/api/books/${bookId}/notebook`);
      const reloaded = await reloadR.json();
      setConversation(reloaded.conversation ?? null);
    } catch (e) {
      console.error('AI coach failed:', e);
    } finally {
      setStreaming(false);
      setStreamingContent('');
    }
  }, [input, bookId]);

  if (!book || loading) {
    return <PageWrapper>Loading...</PageWrapper>;
  }

  // Group notes by date
  const groupedNotes = notes.reduce<Record<string, ReadingNote[]>>((acc, note) => {
    const date = new Date(note.createdAt).toLocaleDateString('zh-CN', {
      year: 'numeric', month: 'long', day: 'numeric',
    });
    (acc[date] ??= []).push(note);
    return acc;
  }, {});

  const hasConversation = conversation && conversation.messages.length > 0;
  const compiledNote = conversation?.compiledNote;

  return (
    <PageWrapper>
      <div className="mb-6">
        <button
          onClick={() => navigate('/notes')}
          className="flex items-center gap-2 text-text-secondary hover:text-text-primary transition-all font-medium text-sm p-2 -ml-2 rounded-lg hover:bg-surface"
        >
          <ArrowLeft size={18} />
          返回笔记本列表
        </button>
      </div>

      <div className="flex items-center gap-4 mb-10">
        <div
          className="w-12 h-16 rounded-md flex-shrink-0 shadow-sm"
          style={{ backgroundColor: book.coverColor }}
        />
        <div>
          <h1 className="text-3xl font-serif font-bold text-text-primary">{book.title}</h1>
          <p className="text-text-muted text-sm italic">{book.author} · {notes.length} 条感想</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_24rem] gap-8 items-start">
        {/* Left: Notes Timeline */}
        <div className="space-y-8">
          {Object.entries(groupedNotes).map(([date, dateNotes]) => (
            <div key={date}>
              <p className="text-xs font-bold uppercase tracking-[0.15em] text-text-muted mb-4">{date}</p>
              <div className="space-y-4">
                {dateNotes.map(note => (
                  <div key={note.id} className="relative pl-5">
                    <div className="absolute left-0 top-2 bottom-0 w-0.5 bg-border rounded-full" />
                    <div className="bg-surface border border-border rounded-2xl p-5">
                      <div className="flex items-center justify-between gap-3 mb-3">
                        <a
                          href={`/books/${book.id}`}
                          className="text-[10px] font-bold uppercase tracking-widest text-accent hover:underline"
                        >
                          P.{note.pageNumber ?? '?'} ↗
                        </a>
                        <span className="text-[10px] text-text-muted">
                          {new Date(note.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      {note.quotedText && (
                        <p className="text-sm font-serif italic text-text-secondary leading-relaxed mb-3">
                          "{note.quotedText}"
                        </p>
                      )}
                      <p className="text-sm text-text-primary leading-relaxed">{note.reflection}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {notes.length === 0 && (
            <div className="py-16 text-center">
              <p className="text-text-muted text-sm">这本书还没有感想。去阅读时记录一些吧。</p>
            </div>
          )}
        </div>

        {/* Right: AI Coach Panel */}
        <div className="bg-surface border border-border rounded-2xl overflow-hidden lg:sticky lg:top-6">
          <div className="px-5 py-4 border-b border-bg bg-bg/60">
            <div className="flex items-center gap-2">
              <span className="text-lg">🤖</span>
              <h3 className="font-serif font-bold text-text-primary text-sm">AI 阅读教练</h3>
            </div>
            <p className="text-[11px] text-text-muted mt-1">聊一聊你在读这本书时的感受，AI帮你梳理成一篇完整的阅读笔记。</p>
          </div>

          <div className="p-5 max-h-[500px] overflow-y-auto space-y-4">
            {!hasConversation && !streaming && (
              <div className="py-8 text-center">
                <p className="text-text-muted text-sm mb-4">
                  {notes.length === 0
                    ? '先去阅读时记录一些感想，然后来找我聊天。'
                    : `我读了你写的 ${notes.length} 条感想。想和我聊聊吗？`}
                </p>
                {notes.length > 0 && (
                  <button
                    onClick={() => handleSend('chat', '你好，帮我看看我的阅读笔记')}
                    className="bg-accent text-white px-5 py-2.5 rounded-full text-sm font-bold hover:bg-opacity-90 transition-all"
                  >
                    <Sparkles size={15} className="inline mr-2" />
                    开始对话
                  </button>
                )}
              </div>
            )}

            {conversation?.messages.map((msg, i) => (
              <div
                key={i}
                className={`flex gap-2 ${msg.role === 'user' ? 'justify-end' : ''}`}
              >
                {msg.role === 'assistant' && (
                  <span className="text-base flex-shrink-0 mt-1">🤖</span>
                )}
                <div
                  className={`rounded-2xl px-4 py-2.5 max-w-[85%] text-sm leading-relaxed ${
                    msg.role === 'user'
                      ? 'bg-accent text-white rounded-br-md'
                      : 'bg-bg text-text-primary rounded-bl-md border border-border'
                  }`}
                >
                  {msg.content}
                </div>
              </div>
            ))}

            {streaming && streamingContent && (
              <div className="flex gap-2">
                <span className="text-base flex-shrink-0 mt-1">🤖</span>
                <div className="bg-bg text-text-primary rounded-2xl rounded-bl-md px-4 py-2.5 max-w-[85%] text-sm leading-relaxed border border-border">
                  {streamingContent}
                </div>
              </div>
            )}

            {streaming && !streamingContent && (
              <div className="flex gap-2 items-center text-text-muted">
                <Loader2 size={14} className="animate-spin" />
                <span className="text-xs">思考中...</span>
              </div>
            )}

            {compiledNote && (
              <div className="bg-bg border-2 border-accent/30 rounded-2xl p-4 mt-4">
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-accent mb-2">
                  📓 阅读笔记
                </p>
                <p className="text-sm text-text-primary leading-relaxed whitespace-pre-wrap">
                  {compiledNote}
                </p>
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {hasConversation && (
            <div className="px-5 py-4 border-t border-bg bg-bg/60 space-y-2">
              <div className="flex gap-2">
                <input
                  value={input}
                  onChange={e => setInput(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter' && !streaming) handleSend('chat'); }}
                  placeholder="继续对话..."
                  disabled={streaming}
                  className="flex-1 bg-bg border border-border rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all disabled:opacity-50"
                />
                <button
                  onClick={() => handleSend('chat')}
                  disabled={streaming || !input.trim()}
                  className="bg-accent text-white p-2.5 rounded-xl hover:bg-opacity-90 transition-all disabled:opacity-30"
                >
                  <Send size={16} />
                </button>
              </div>
              <button
                onClick={() => handleSend('compile')}
                disabled={streaming}
                className="w-full bg-bg border border-border text-text-secondary hover:text-accent hover:border-accent/30 transition-all py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <Sparkles size={13} />
                生成完整阅读笔记
              </button>
            </div>
          )}
        </div>
      </div>
    </PageWrapper>
  );
}
```

注意：`handleSend` 的 `overrideMessage` 参数用于"开始对话"按钮，直接传初始消息而不依赖 input 状态。

- [ ] **Step 2: 验证编译**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/pages/NotebookDetail.tsx
git commit -m "feat: add NotebookDetail page with dual-column layout and AI coach"
```

---

### Task 10: App.tsx — 添加路由

**Files:**
- Modify: `src/App.tsx`

- [ ] **Step 1: 添加 import 和路由**

```tsx
import Notebook from './pages/Notebook';
import NotebookDetail from './pages/NotebookDetail';
```

在 Routes 中添加：

```tsx
<Route path="/notes" element={<Notebook />} />
<Route path="/notes/:bookId" element={<NotebookDetail />} />
```

- [ ] **Step 2: 验证编译**

```bash
npx tsc --noEmit
```

- [ ] **Step 3: Commit**

```bash
git add src/App.tsx
git commit -m "feat: add notebook routes"
```

---

### Task 11: 端到端测试验证

- [ ] **Step 1: 启动开发服务器**

```bash
npm run dev
```

- [ ] **Step 2: 验证流程**

1. 打开 app，进入一本书的阅读页
2. 选中一段文字 → 确认看到"翻译"和"写感想"两个按钮
3. 点击"写感想" → 输入感想 → 保存
4. 检查侧栏"笔记"tab → 确认感想显示，翻译折叠
5. 在 Navbar 点击"笔记本" → 确认能看到该书籍
6. 点击书籍进入笔记本详情 → 确认双栏布局
7. 点击"开始对话" → AI 提出问题
8. 回答几轮 → 点击"生成完整阅读笔记" → 确认笔记生成
9. 查看生成的笔记可复制

- [ ] **Step 3: Commit any fixes**

```bash
git add -A
git commit -m "fix: end-to-end testing adjustments"
```
