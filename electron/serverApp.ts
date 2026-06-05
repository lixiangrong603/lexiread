import { randomUUID } from 'crypto';
import path from 'path';
import express from 'express';
import multer from 'multer';
import type { ResolvedPaths } from './paths-types';
import { AppStateDatabase } from '../server/appStateDb';
import { BookStorageManager } from '../server/bookStorage';
import { DictionaryRegistry } from '../server/dictionary';
import { initVerbIndex, preloadVerbIndex } from '../server/verbIndex';
import { parseImportedDocument } from '../server/documentParsers';
import { pickCoverColor } from '../src/types';
import type { Book, ReaderBookmark, VocabEntry, ReviewResult } from '../src/types';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

function getContentType(fileName: string): 'PDF' | 'EPUB' | null {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === '.pdf') return 'PDF';
  if (extension === '.epub') return 'EPUB';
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

const STALE_DICTIONARY_DEFINITION_PATTERN = /动词变位|变位方法：|提示：/;

function needsLegacyDictionaryRefresh(entry: VocabEntry): boolean {
  if (entry.lookupSource !== 'dictionary') return false;
  if (!entry.details?.trim()) return true;
  return STALE_DICTIONARY_DEFINITION_PATTERN.test(entry.definition);
}

function getDictionaryLookupTerms(entry: VocabEntry): string[] {
  return [...new Set([
    entry.word,
    entry.originalWord,
    entry.matchedTerm,
  ].filter((term): term is string => typeof term === 'string' && term.trim().length > 0))];
}

async function refreshLegacyDictionaryEntries(db: AppStateDatabase, registry: DictionaryRegistry): Promise<number> {
  const staleEntries = db.readPersistedAppState().vocab.filter(needsLegacyDictionaryRefresh);
  if (staleEntries.length === 0) return 0;

  const refreshedEntries: VocabEntry[] = [];

  for (const entry of staleEntries) {
    let lookupResult = null;
    const defaultDictId = registry.getDefaultId(entry.language);

    for (const term of getDictionaryLookupTerms(entry)) {
      if (defaultDictId) {
        const candidate = await registry.lookup(term, defaultDictId);
        if (candidate) {
          lookupResult = candidate;
          if (candidate.details?.trim()) break;
        }
      }
    }

    if (!lookupResult) continue;

    refreshedEntries.push({
      ...entry,
      definition: lookupResult.definition,
      details: lookupResult.details ?? entry.details,
      example: entry.example || lookupResult.example,
      exampleTranslation: entry.exampleTranslation || lookupResult.example_translation,
      lookupSource: lookupResult.source,
      matchedTerm: lookupResult.matchedTerm ?? entry.matchedTerm,
    });
  }

  if (refreshedEntries.length > 0) {
    db.mergePersistedAppState({ books: [], vocab: refreshedEntries });
    console.info(`Refreshed ${refreshedEntries.length} legacy dictionary vocab entries.`);
  }

  return refreshedEntries.length;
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
    if (!entry || typeof entry !== 'object') return [];
    const rawBookmark = entry as Partial<ReaderBookmark>;
    const pageNumber = Number(rawBookmark.pageNumber);
    const label = typeof rawBookmark.label === 'string' ? rawBookmark.label.trim() : '';
    const preview = typeof rawBookmark.preview === 'string' ? rawBookmark.preview.trim() : '';
    const createdAt = typeof rawBookmark.createdAt === 'string' && !Number.isNaN(Date.parse(rawBookmark.createdAt))
      ? rawBookmark.createdAt
      : new Date().toISOString();

    if (!Number.isInteger(pageNumber) || pageNumber < 1 || !label) return [];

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

async function performAiLookup(word: string, language: 'EN' | 'FR', getApiKey: () => string | null) {
  const apiKey = getApiKey();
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

async function performTranslate(text: string, language: 'EN' | 'FR', getApiKey: () => string | null) {
  const apiKey = getApiKey();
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

export function createExpressApp(paths: ResolvedPaths, devMiddleware?: express.RequestHandler) {
  const app = express();

  const db = new AppStateDatabase(paths.databasePath);
  const storage = new BookStorageManager(paths.uploadsDir, paths.parsedDir);
  const dictionaryRegistry = new DictionaryRegistry(paths.dictionaries);
  initVerbIndex(paths.conjugationsPath);

  let dictionaryRefreshPromise = Promise.resolve(0);
  const queueLegacyDictionaryRefresh = () => {
    dictionaryRefreshPromise = dictionaryRefreshPromise
      .catch(() => 0)
      .then(() => refreshLegacyDictionaryEntries(db, dictionaryRegistry))
      .catch((error) => {
        console.error('Legacy dictionary refresh failed:', error);
        return 0;
      });

    return dictionaryRefreshPromise;
  };

  void queueLegacyDictionaryRefresh();

  function getDeepseekApiKey(): string | null {
    return process.env.DEEPSEEK_API_KEY || db.getSetting('deepseek_api_key') || null;
  }

  app.use(express.json());

  app.get('/api/state', async (_req, res) => {
    try {
      await dictionaryRefreshPromise;
      res.json(db.readPersistedAppState());
    } catch (error) {
      console.error('State read failed:', error);
      res.status(500).json({ error: 'Failed to load persisted app state.' });
    }
  });

  app.post('/api/state/migrate', async (req, res) => {
    try {
      db.mergePersistedAppState(readStatePayload(req.body));
      await queueLegacyDictionaryRefresh();
      res.json(db.readPersistedAppState());
    } catch (error) {
      console.error('State migration failed:', error);
      res.status(500).json({ error: 'Failed to migrate local data into SQLite.' });
    }
  });

  app.put('/api/state', async (req, res) => {
    try {
      db.replacePersistedAppState(readStatePayload(req.body));
      await queueLegacyDictionaryRefresh();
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
      const storedFilePath = await storage.persistOriginalFile(bookId, extension, uploadedFile.buffer);
      const parsedContent = await parseImportedDocument({
        bookId,
        filePath: storedFilePath,
        fileName: uploadedFile.originalname,
        language: getLanguage(req.body.language),
        contentType,
      });

      await storage.persistParsedContent(parsedContent);

      const book = createImportedBook(parsedContent);
      if (typeof req.body.title === 'string' && req.body.title.trim()) {
        book.title = req.body.title.trim();
      }
      if (typeof req.body.author === 'string' && req.body.author.trim()) {
        book.author = req.body.author.trim();
      }

      db.persistImportedBook(book);

      return res.json({ book });
    } catch (error) {
      await storage.deleteStoredBook(bookId);
      console.error('Book import failed:', error);
      return res.status(500).json({
        error: getErrorMessage(error, 'Failed to import this file.'),
      });
    }
  });

  app.get('/api/books/:id/content', async (req, res) => {
    try {
      const content = await storage.readParsedContent(req.params.id);
      res.json(content);
    } catch (error) {
      console.error('Book content read failed:', error);
      res.status(404).json({ error: 'Stored content was not found for this book.' });
    }
  });

  app.get('/api/books/:id/file', async (req, res) => {
    try {
      const filePath = await storage.resolveStoredOriginalFilePath(req.params.id);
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
      const content = await storage.updateStoredBookmarks(req.params.id, readBookmarksPayload(req.body));
      res.json({ bookmarks: content.bookmarks || [] });
    } catch (error) {
      console.error('Bookmark update failed:', error);
      res.status(500).json({ error: 'Failed to save bookmarks for this book.' });
    }
  });

  app.delete('/api/books/:id', async (req, res) => {
    try {
      await storage.deleteStoredBook(req.params.id);
      db.deletePersistedBook(req.params.id);
      res.json({ ok: true });
    } catch (error) {
      console.error('Book delete failed:', error);
      res.status(500).json({ error: 'Failed to delete this book and its related data.' });
    }
  });

  app.get('/api/settings', (_req, res) => {
    const hasKey = Boolean(process.env.DEEPSEEK_API_KEY || db.getSetting('deepseek_api_key'));
    res.json({ hasDeepseekKey: hasKey });
  });

  app.put('/api/settings', (req, res) => {
    const body = req.body as { deepseekKey?: unknown };
    const key = typeof body.deepseekKey === 'string' ? body.deepseekKey.trim() : '';
    if (!key) {
      return res.status(400).json({ error: 'deepseekKey is required.' });
    }
    db.setSetting('deepseek_api_key', key);
    return res.json({ ok: true });
  });

  app.get('/api/books/:bookId/translations', (req, res) => {
    try {
      const entries = db.getTranslationsForBook(req.params.bookId);
      res.json(entries);
    } catch (error) {
      res.status(500).json({ error: 'Failed to load translations.' });
    }
  });

  app.get('/api/translations', (_req, res) => {
    try {
      const entries = db.getTranslationsForBook();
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
      db.upsertTranslation({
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
      db.deleteTranslation(req.params.id);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete translation.' });
    }
  });

  app.delete('/api/vocab/:id', (req, res) => {
    try {
      db.deleteVocabEntry(req.params.id);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete vocab entry.' });
    }
  });

  app.post('/api/translate', async (req, res) => {
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    const language = getLanguage(req.body.language);
    if (!text) {
      return res.status(400).json({ error: 'text is required.' });
    }
    try {
      const result = await performTranslate(text, language, getDeepseekApiKey);
      return res.json(result);
    } catch (error) {
      console.error('Translation failed:', error);
      return res.status(500).json({
        error: getErrorMessage(error, 'Translation failed.'),
      });
    }
  });

  app.get('/api/dictionaries', (req, res) => {
    const language = req.query.language === 'FR' ? 'FR' : req.query.language === 'EN' ? 'EN' : undefined;
    return res.json({ dictionaries: dictionaryRegistry.list(language) });
  });

  app.post('/api/lookup', async (req, res) => {
    const word = typeof req.body.word === 'string' ? req.body.word.trim() : '';
    const language = getLanguage(req.body.language);
    const mode = req.body.mode === 'ai' ? 'ai' : 'dictionary';
    const dictionaryId = typeof req.body.dictionaryId === 'string' ? req.body.dictionaryId.trim() : undefined;

    if (!word) {
      return res.status(400).json({ error: 'Word and language are required.' });
    }

    try {
      if (mode === 'dictionary') {
        const targetDictId = dictionaryId ?? dictionaryRegistry.getDefaultId(language);
        if (targetDictId) {
          const dictionaryHit = await dictionaryRegistry.lookup(word, targetDictId);
          if (dictionaryHit) {
            return res.json({ ...dictionaryHit, dictionaryId: targetDictId });
          }
        }

        return res.status(404).json({
          error: 'No local dictionary result found for this word.',
          code: 'DICTIONARY_NOT_FOUND',
          canUseAi: true,
        });
      }

      const response = await performAiLookup(word, language, getDeepseekApiKey);
      return res.json(response);
    } catch (error) {
      console.error('Lookup failed:', error);
      return res.status(500).json({
        error: getErrorMessage(error, 'Failed to look up word.'),
      });
    }
  });

  // ── Review / Spaced Repetition ──

  app.get('/api/review/due', async (_req, res) => {
    try {
      await dictionaryRefreshPromise;
      const limit = Math.min(Number(_req.query.limit) || 10, 50);
      const result = db.getDueVocab(limit);
      res.json({ words: result.words, total: result.total, batchSize: limit });
    } catch (error) {
      console.error('Review due fetch failed:', error);
      res.status(500).json({ error: 'Failed to load due review words.' });
    }
  });

  app.post('/api/review/submit', (req, res) => {
    try {
      const body = req.body as { results?: ReviewResult[] };
      if (!Array.isArray(body.results) || body.results.length === 0) {
        return res.status(400).json({ error: 'results array is required.' });
      }
      const stats = db.submitReview(body.results);
      res.json({ processed: body.results.length, stats });
    } catch (error) {
      console.error('Review submit failed:', error);
      res.status(500).json({ error: 'Failed to submit review results.' });
    }
  });

  app.get('/api/review/stats', (_req, res) => {
    try {
      res.json(db.getReviewStats());
    } catch (error) {
      console.error('Review stats fetch failed:', error);
      res.status(500).json({ error: 'Failed to load review stats.' });
    }
  });

  app.put('/api/review/:vocabId/toggle-pause', (req, res) => {
    try {
      const result = db.toggleVocabPause(req.params.vocabId);
      res.json({ vocabId: req.params.vocabId, status: result.status });
    } catch (error) {
      console.error('Review toggle-pause failed:', error);
      res.status(500).json({ error: 'Failed to toggle review pause.' });
    }
  });

  // Dev middleware (Vite HMR) — must come before static file serving
  if (devMiddleware) {
    app.use(devMiddleware);
  }

  // Serve static files (production or Electron packaged)
  app.use(express.static(paths.staticFilesDir));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(paths.staticFilesDir, 'index.html'));
  });

  // Pre-build verb conjugation index in the background
  preloadVerbIndex();

  return { app, db, dictionary: dictionaryRegistry };
}
