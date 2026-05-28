import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import path from 'path';
import dotenv from 'dotenv';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import { deletePersistedBook, deleteTranslation, getSetting, getTranslationsForBook, mergePersistedAppState, persistImportedBook, readPersistedAppState, replacePersistedAppState, setSetting, upsertTranslation } from './server/appStateDb';
import { deleteStoredBook, persistOriginalFile, persistParsedContent, readParsedContent, resolveStoredOriginalFilePath, updateStoredBookmarks } from './server/bookStorage';
import { lookupFrenchDictionary } from './server/dictionary';
import { preloadVerbIndex } from './server/verbIndex';
import { parseImportedDocument } from './server/documentParsers';
import { pickCoverColor } from './src/types';
import type { Book, ReaderBookmark, VocabEntry } from './src/types';

dotenv.config();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

function getContentType(fileName: string): 'PDF' | 'EPUB' | null {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === '.pdf') {
    return 'PDF';
  }
  if (extension === '.epub') {
    return 'EPUB';
  }
  return null;
}

function getLanguage(input: unknown): 'EN' | 'FR' {
  return input === 'FR' ? 'FR' : 'EN';
}

function getErrorMessage(error: unknown, fallback = 'An error occurred.'): string {
  return error instanceof Error ? error.message : fallback;
}

function stripJsonFence(content: string): string {
  return content.replace(/```json|```/g, '').trim();
}

function readStatePayload(input: unknown): { books: Book[]; vocab: VocabEntry[] } {
  const payload = input as { books?: unknown; vocab?: unknown } | null;

  return {
    books: Array.isArray(payload?.books) ? payload.books as Book[] : [],
    vocab: Array.isArray(payload?.vocab) ? payload.vocab as VocabEntry[] : [],
  };
}

function createImportedBook(parsed: {
  id: string;
  title: string;
  author: string;
  language: 'EN' | 'FR';
  contentType: 'PDF' | 'EPUB';
  sourceFileName: string;
  pages: Array<unknown>;
}): Book {
  const now = new Date().toISOString();
  return {
    id: parsed.id,
    title: parsed.title,
    author: parsed.author,
    language: parsed.language,
    totalPages: parsed.pages.length,
    currentPage: parsed.pages.length > 0 ? 1 : 0,
    status: 'reading',
    coverColor: pickCoverColor(),
    sourceType: 'imported',
    contentType: parsed.contentType,
    sourceFileName: parsed.sourceFileName,
    importStatus: 'ready',
    createdAt: now,
    updatedAt: now,
  };
}

function readBookmarksPayload(input: unknown) {
  const payload = input as { bookmarks?: unknown } | null;
  const bookmarks = Array.isArray(payload?.bookmarks) ? payload.bookmarks : [];

  return bookmarks.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') {
      return [];
    }

    const rawBookmark = entry as Partial<ReaderBookmark>;
    const pageNumber = Number(rawBookmark.pageNumber);
    const label = typeof rawBookmark.label === 'string' ? rawBookmark.label.trim() : '';
    const preview = typeof rawBookmark.preview === 'string' ? rawBookmark.preview.trim() : '';
    const createdAt = typeof rawBookmark.createdAt === 'string' && !Number.isNaN(Date.parse(rawBookmark.createdAt))
      ? rawBookmark.createdAt
      : new Date().toISOString();

    if (!Number.isInteger(pageNumber) || pageNumber < 1 || !label) {
      return [];
    }

    const bookmark: ReaderBookmark = {
      id: typeof rawBookmark.id === 'string' && rawBookmark.id.trim() ? rawBookmark.id.trim() : `bm_${pageNumber}`,
      pageNumber,
      label,
      preview,
      createdAt,
    };

    return [bookmark];
  }).sort((left, right) => left.pageNumber - right.pageNumber || left.createdAt.localeCompare(right.createdAt));
}

function getDeepseekApiKey(): string | null {
  return process.env.DEEPSEEK_API_KEY || getSetting('deepseek_api_key') || null;
}

async function callDeepSeek(apiKey: string, messages: Array<{ role: string; content: string }>, maxTokens = 900) {
  const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      messages,
      max_tokens: maxTokens,
      temperature: 0.3,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`DeepSeek API error ${response.status}: ${errText.slice(0, 200)}`);
  }

  const data = await response.json() as { choices: Array<{ message: { content: string } }> };
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('Empty response from DeepSeek API.');
  return content;
}

async function performAiLookup(word: string, language: 'EN' | 'FR') {
  const apiKey = getDeepseekApiKey();
  if (!apiKey) {
    throw new Error('AI lookup unavailable: DeepSeek API key is not configured. Please add it in Settings.');
  }

  const langName = language === 'EN' ? 'English' : 'French';
  const content = await callDeepSeek(apiKey, [{
    role: 'user',
    content: `You are a language teacher. Provide a concise Chinese definition and one example sentence for the following word.\nWord: ${word}\nSource Language: ${langName}\n\nReturn ONLY a JSON object:\n{\n  "word": "${word}",\n  "definition": "Short Chinese definition",\n  "example": "Original example sentence in ${langName}",\n  "example_translation": "Chinese translation of the example"\n}`,
  }]);

  const jsonStr = stripJsonFence(content);
  const parsed = JSON.parse(jsonStr) as { word: string; definition: string; example: string; example_translation: string };
  return { ...parsed, source: 'ai' as const };
}

async function performTranslate(text: string, language: 'EN' | 'FR') {
  const apiKey = getDeepseekApiKey();
  if (!apiKey) {
    throw new Error('Translation unavailable: DeepSeek API key is not configured. Please add it in Settings.');
  }

  const langName = language === 'EN' ? 'English' : 'French';
  const content = await callDeepSeek(apiKey, [{
    role: 'user',
    content: `You are a language teacher helping Chinese students learn ${langName}. Translate the following text to Chinese.\n\nText: "${text}"\n\nReturn ONLY a JSON object:\n{\n  "translation": "完整中文翻译"\n}`,
  }], 600);

  const jsonStr = stripJsonFence(content);
  const parsed = JSON.parse(jsonStr) as { translation: string };
  return parsed;
}

async function startServer() {
  const app = express();
  const defaultPort = Number(process.env.PORT) || 3000;

  app.use(express.json());

  app.get('/api/state', (_req, res) => {
    try {
      res.json(readPersistedAppState());
    } catch (error) {
      console.error('State read failed:', error);
      res.status(500).json({ error: 'Failed to load persisted app state.' });
    }
  });

  app.post('/api/state/migrate', (req, res) => {
    try {
      const mergedState = mergePersistedAppState(readStatePayload(req.body));
      res.json(mergedState);
    } catch (error) {
      console.error('State migration failed:', error);
      res.status(500).json({ error: 'Failed to migrate local data into SQLite.' });
    }
  });

  app.put('/api/state', (req, res) => {
    try {
      replacePersistedAppState(readStatePayload(req.body));
      res.json({ ok: true });
    } catch (error) {
      console.error('State sync failed:', error);
      res.status(500).json({ error: 'Failed to persist app state.' });
    }
  });

  app.post('/api/books/import', upload.single('file'), async (req, res) => {
    const uploadedFile = req.file;
    if (!uploadedFile) {
      return res.status(400).json({ error: 'A PDF or EPUB file is required.' });
    }

    const contentType = getContentType(uploadedFile.originalname);
    if (!contentType) {
      return res.status(400).json({ error: 'Only PDF and EPUB files are supported right now.' });
    }

    const bookId = `b_${Date.now()}_${randomUUID().slice(0, 8)}`;
    const extension = path.extname(uploadedFile.originalname).toLowerCase();

    try {
      const storedFilePath = await persistOriginalFile(bookId, extension, uploadedFile.buffer);
      const parsedContent = await parseImportedDocument({
        bookId,
        filePath: storedFilePath,
        fileName: uploadedFile.originalname,
        language: getLanguage(req.body.language),
        contentType,
      });

      await persistParsedContent(parsedContent);

      const book = createImportedBook(parsedContent);
      if (typeof req.body.title === 'string' && req.body.title.trim()) {
        book.title = req.body.title.trim();
      }
      if (typeof req.body.author === 'string' && req.body.author.trim()) {
        book.author = req.body.author.trim();
      }

      persistImportedBook(book);

      return res.json({ book });
    } catch (error) {
      await deleteStoredBook(bookId);
      console.error('Book import failed:', error);
      return res.status(500).json({
        error: getErrorMessage(error, 'Failed to import this file.'),
      });
    }
  });

  app.get('/api/books/:id/content', async (req, res) => {
    try {
      const content = await readParsedContent(req.params.id);
      res.json(content);
    } catch (error) {
      console.error('Book content read failed:', error);
      res.status(404).json({ error: 'Stored content was not found for this book.' });
    }
  });

  app.get('/api/books/:id/file', async (req, res) => {
    try {
      const filePath = await resolveStoredOriginalFilePath(req.params.id);
      if (!filePath) {
        return res.status(404).json({ error: 'Stored source file was not found for this book.' });
      }

      const extension = path.extname(filePath).toLowerCase();
      if (extension === '.pdf') {
        res.type('application/pdf');
      } else if (extension === '.epub') {
        res.type('application/epub+zip');
      }

      return res.sendFile(filePath);
    } catch (error) {
      console.error('Book source file read failed:', error);
      return res.status(500).json({ error: 'Failed to load source file.' });
    }
  });

  app.put('/api/books/:id/bookmarks', async (req, res) => {
    try {
      const content = await updateStoredBookmarks(req.params.id, readBookmarksPayload(req.body));
      res.json({ bookmarks: content.bookmarks || [] });
    } catch (error) {
      console.error('Bookmark update failed:', error);
      res.status(500).json({ error: 'Failed to save bookmarks for this book.' });
    }
  });

  app.delete('/api/books/:id', async (req, res) => {
    try {
      await deleteStoredBook(req.params.id);
      deletePersistedBook(req.params.id);
      res.json({ ok: true });
    } catch (error) {
      console.error('Book delete failed:', error);
      res.status(500).json({ error: 'Failed to delete this book and its related data.' });
    }
  });

  app.get('/api/settings', (_req, res) => {
    const hasKey = Boolean(process.env.DEEPSEEK_API_KEY || getSetting('deepseek_api_key'));
    res.json({ hasDeepseekKey: hasKey });
  });

  app.put('/api/settings', (req, res) => {
    const body = req.body as { deepseekKey?: unknown };
    const key = typeof body.deepseekKey === 'string' ? body.deepseekKey.trim() : '';
    if (!key) {
      return res.status(400).json({ error: 'deepseekKey is required.' });
    }
    setSetting('deepseek_api_key', key);
    return res.json({ ok: true });
  });

  app.get('/api/books/:bookId/translations', (req, res) => {
    try {
      const entries = getTranslationsForBook(req.params.bookId);
      res.json(entries);
    } catch (error) {
      res.status(500).json({ error: 'Failed to load translations.' });
    }
  });

  app.get('/api/translations', (_req, res) => {
    try {
      const entries = getTranslationsForBook();
      res.json(entries);
    } catch (error) {
      res.status(500).json({ error: 'Failed to load translations.' });
    }
  });

  app.post('/api/translations', (req, res) => {
    const body = req.body as { id?: unknown; bookId?: unknown; pageNumber?: unknown; text?: unknown; translation?: unknown; savedAt?: unknown };
    if (!body.id || !body.bookId || !body.text || !body.translation) {
      return res.status(400).json({ error: 'Missing required fields.' });
    }
    try {
      upsertTranslation({
        id: String(body.id),
        bookId: String(body.bookId),
        pageNumber: Number(body.pageNumber) || 0,
        text: String(body.text),
        translation: String(body.translation),
        savedAt: String(body.savedAt || new Date().toISOString()),
      });
      return res.json({ ok: true });
    } catch (error) {
      return res.status(500).json({ error: 'Failed to save translation.' });
    }
  });

  app.delete('/api/translations/:id', (req, res) => {
    try {
      deleteTranslation(req.params.id);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete translation.' });
    }
  });

  app.post('/api/translate', async (req, res) => {
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    const language = getLanguage(req.body.language);
    if (!text) {
      return res.status(400).json({ error: 'text is required.' });
    }
    try {
      const result = await performTranslate(text, language);
      return res.json(result);
    } catch (error) {
      console.error('Translation failed:', error);
      return res.status(500).json({
        error: getErrorMessage(error, 'Translation failed.'),
      });
    }
  });

  app.post('/api/lookup', async (req, res) => {
    const word = typeof req.body.word === 'string' ? req.body.word.trim() : '';
    const language = getLanguage(req.body.language);
    const mode = req.body.mode === 'ai' ? 'ai' : 'dictionary';

    if (!word) {
      return res.status(400).json({ error: 'Word and language are required.' });
    }

    try {
      if (language === 'FR') {
        if (mode === 'dictionary') {
          const dictionaryHit = await lookupFrenchDictionary(word);
          if (dictionaryHit) {
            return res.json(dictionaryHit);
          }

          return res.status(404).json({
            error: 'No local dictionary result found for this word.',
            code: 'DICTIONARY_NOT_FOUND',
            canUseAi: true,
          });
        }
      }

      const response = await performAiLookup(word, language);
      return res.json(response);
    } catch (error) {
      console.error('Lookup failed:', error);
      return res.status(500).json({
        error: getErrorMessage(error, 'Failed to look up word.'),
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const listen = (port: number) => {
    const server = app.listen(port, '0.0.0.0', () => {
      const address = server.address() as AddressInfo | null;
      const activePort = address?.port ?? port;
      console.log(`Server running at http://localhost:${activePort}`);
      // Pre-build verb conjugation index in the background so first deconjugation
      // lookups don't incur the full 30MB parse latency.
      preloadVerbIndex();
    });

    server.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'EADDRINUSE') {
        console.warn(`Port ${port} is in use, trying ${port + 1}...`);
        listen(port + 1);
        return;
      }

      throw error;
    });
  };

  listen(defaultPort);
}

startServer();
