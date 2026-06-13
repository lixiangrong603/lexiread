import { randomUUID } from 'crypto';
import { rm, stat } from 'fs/promises';
import path from 'path';
import express from 'express';
import multer from 'multer';
import type { ResolvedPaths } from './paths-types';
import { AppStateDatabase } from '../server/appStateDb';
import { BookStorageManager } from '../server/bookStorage';
import { DictionaryRegistry } from '../server/dictionary';
import { initVerbIndex, preloadVerbIndex } from '../server/verbIndex';
import { parseImportedDocument, buildPagesFromTranscription } from '../server/documentParsers';
import { pickCoverColor } from '../src/types';
import type { Book, ReaderBookmark, VocabEntry, ReviewResult, ParsedBookContent, ReadingNote, AiConversation } from '../src/types';
import { getMediaType, MIME_TYPES, AUDIO_EXTENSIONS, VIDEO_EXTENSIONS, extractAudioFromVideo, convertToWav, checkFfmpegAvailable } from '../server/mediaProcessor';
import { transcribeAudioFile, checkFasterWhisperAvailable, checkWhisperAvailable } from '../server/transcriptionService';
import type { TranscriptionProgress } from '../server/transcriptionService';
import { srtToTranscriptionWords } from '../server/srtParser';
import { checkYtDlpAvailable, downloadYouTubeContent, getVideoInfo, isValidMediaUrl } from '../server/youtubeImporter';
import type { YouTubeDownloadProgress } from '../server/youtubeImporter';
import { vttToTranscriptionWords } from '../server/vttParser';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 500 * 1024 * 1024 },
});

const srtUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const transcriptionProgressMap = new Map<string, TranscriptionProgress>();
const transcriptionDoneFlags = new Set<string>();
const activeTranscriptions = new Set<string>();

const youtubeImportProgressMap = new Map<string, YouTubeDownloadProgress>();
const youtubeImportDoneFlags = new Set<string>();

type AllowedContentType = 'PDF' | 'EPUB' | 'AUDIO' | 'VIDEO';

function getContentType(fileName: string): AllowedContentType | null {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === '.pdf') return 'PDF';
  if (extension === '.epub') return 'EPUB';
  return getMediaType(fileName);
}

function getLanguage(input: unknown): 'EN' | 'FR' | 'ZH' | 'auto' {
  if (input === 'FR') return 'FR';
  if (input === 'ZH') return 'ZH';
  if (input === 'auto') return 'auto';
  return 'EN';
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
  language: 'EN' | 'FR' | 'ZH' | 'auto';
  contentType: AllowedContentType;
  sourceFileName: string;
  pages: Array<unknown>;
  importStatus?: 'ready' | 'failed' | 'processing';
  importError?: string;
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
    importStatus: parsed.importStatus ?? 'ready',
    importError: parsed.importError,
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

async function performAiLookup(word: string, language: 'EN' | 'FR' | 'ZH' | 'auto', getApiKey: () => string | null) {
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

async function performTranslate(text: string, language: 'EN' | 'FR' | 'ZH' | 'auto', getApiKey: () => string | null) {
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

interface TranscriptionTask {
  bookId: string;
  contentType: 'AUDIO' | 'VIDEO';
  extension: string;
  language: 'EN' | 'FR' | 'ZH' | 'auto';
  title: string;
  author: string;
  backend?: 'auto' | 'local' | 'azure';
}

export function createExpressApp(paths: ResolvedPaths, devMiddleware?: express.RequestHandler) {
  const app = express();

  const db = new AppStateDatabase(paths.databasePath);
  const storage = new BookStorageManager(paths.uploadsDir, paths.parsedDir, paths.multimediaDir);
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

  async function runBackgroundTranscription(task: TranscriptionTask) {
    const { bookId, contentType, extension, language, title, author } = task;

    if (activeTranscriptions.has(bookId)) {
      console.log(`[Transcription] Already transcribing ${bookId}, skipping duplicate`);
      return;
    }
    activeTranscriptions.add(bookId);

    let transcriptionWavPath: string | null = null;

    try {
      const credentials = getAzureSpeechCredentials();
      const backend = task.backend ?? 'auto';
      const fwOk = backend !== 'azure' ? await checkFasterWhisperAvailable() : false;
      const whisperOk = backend !== 'azure' ? await checkWhisperAvailable() : false;
      const azureOk = !!(credentials.key && credentials.region);
      if (!fwOk && !whisperOk && !azureOk) {
        const failedBook = createImportedBook({
          id: bookId, title, author, language, contentType,
          sourceFileName: title + extension,
          pages: [],
          importStatus: 'failed',
          importError: 'No transcription backend available. Install faster-whisper (pip install faster-whisper) or configure Azure Speech credentials in Settings.',
        });
        db.persistImportedBook(failedBook);
        return;
      }
      if (backend === 'azure' && !azureOk) {
        const failedBook = createImportedBook({
          id: bookId, title, author, language, contentType,
          sourceFileName: title + extension,
          pages: [],
          importStatus: 'failed',
          importError: 'Azure Speech credentials are not configured. Please add them in Settings.',
        });
        db.persistImportedBook(failedBook);
        return;
      }

      let audioPath = storage.getMultimediaPath(bookId, extension);
      const ffmpegOk = await checkFfmpegAvailable();
      if (!ffmpegOk) {
        const failedBook = createImportedBook({
          id: bookId, title, author, language, contentType,
          sourceFileName: title + extension,
          pages: [],
          importStatus: 'failed',
          importError: 'ffmpeg is not installed. Required to normalize audio for transcription.',
        });
        db.persistImportedBook(failedBook);
        return;
      }

      if (contentType === 'VIDEO') {
        const videoPath = storage.getStoredOriginalFilePath(bookId, extension);
        const mp3Path = storage.getMultimediaPath(bookId, '.mp3');
        try {
          await stat(videoPath);
          audioPath = await extractAudioFromVideo(videoPath, mp3Path);
        } catch {
          // No original video file (e.g. YouTube import) — use multimedia MP3 directly
          audioPath = mp3Path;
        }
      }

      transcriptionWavPath = storage.getMultimediaPath(bookId, '.transcription.wav');
      await convertToWav(audioPath, transcriptionWavPath);

      // Reset progress before starting
      transcriptionDoneFlags.delete(bookId);
      transcriptionProgressMap.delete(bookId);

      const transcription = await transcribeAudioFile(
        transcriptionWavPath,
        language,
        credentials.key,
        credentials.region,
        (progress) => {
          transcriptionProgressMap.set(bookId, progress);
        },
        backend,
      );
      if (transcription.words.length === 0 && !transcription.fullText.trim()) {
        throw new Error('Transcription produced no recognizable text. Try changing the language or re-import with Auto-detect.');
      }

      const pages = buildPagesFromTranscription(transcription.words, 'Segment', transcription.fullText, transcription.segments);

      const parsedContent = await storage.readParsedContent(bookId) as ParsedBookContent & { audioUrl?: string; durationMs?: number };
      parsedContent.pages = pages as ParsedBookContent['pages'];
      parsedContent.durationMs = transcription.durationMs;
      parsedContent.extractedAt = new Date().toISOString();

      await storage.persistParsedContent(parsedContent);

      const readyBook = createImportedBook({
        id: bookId, title, author, language, contentType,
        sourceFileName: title + extension,
        pages,
      });
      db.persistImportedBook(readyBook);
    } catch (error) {
      const errorMsg = getErrorMessage(error, 'Transcription failed.');
      const failedBook = createImportedBook({
        id: bookId, title, author, language, contentType,
        sourceFileName: title + extension,
        pages: [],
        importStatus: 'failed',
        importError: errorMsg,
      });
      db.persistImportedBook(failedBook);
    } finally {
      if (transcriptionWavPath) {
        await rm(transcriptionWavPath, { force: true }).catch(() => {});
      }
      transcriptionDoneFlags.add(bookId);
      activeTranscriptions.delete(bookId);
    }
  }

  async function runBackgroundYouTubeImport(task: {
    bookId: string;
    url: string;
    language: 'EN' | 'FR' | 'ZH' | 'auto';
    userTitle: string;
    author: string;
    collection?: string;
  }) {
    const { bookId, url, language, userTitle, author, collection } = task;

    try {
      // Fetch metadata first, then update placeholder title
      let videoTitle = userTitle;
      try {
        const videoInfo = await getVideoInfo(url);
        if (userTitle === 'YouTube Import...') {
          videoTitle = videoInfo.title;
        }
      } catch {
        // Keep placeholder title if metadata fetch fails
      }

      // Update book with real title
      const pendingBook = db.getBookById(bookId);
      if (pendingBook) {
        const updatedBook: Book = {
          ...pendingBook,
          title: videoTitle,
          sourceFileName: `${videoTitle}.mp4`,
          updatedAt: new Date().toISOString(),
        };
        db.persistImportedBook(updatedBook);
      }

      const result = await downloadYouTubeContent({
        url,
        outputDir: storage.multimediaDir,
        bookId,
        language,
        onProgress: (progress) => {
          youtubeImportProgressMap.set(bookId, progress);
        },
      });

      if (result.subtitleContent) {
        const subtitleResult = result.subtitleFormat === 'vtt'
          ? vttToTranscriptionWords(result.subtitleContent)
          : srtToTranscriptionWords(result.subtitleContent);

        if (subtitleResult.words.length === 0) {
          throw new Error('Subtitles were downloaded but contained no recognizable text.');
        }

        const pages = buildPagesFromTranscription(subtitleResult.words, 'Segment', subtitleResult.fullText);

        const content = await storage.readParsedContent(bookId) as ParsedBookContent & { audioUrl?: string; durationMs?: number };
        content.title = videoTitle;
        content.pages = pages;
        content.durationMs = subtitleResult.words.length > 0
          ? subtitleResult.words[subtitleResult.words.length - 1].endMs
          : result.metadata.durationSec * 1000;
        content.sourceUrl = url;
        content.sourceFileName = `${videoTitle}.mp4`;
        content.extractedAt = new Date().toISOString();
        await storage.persistParsedContent(content);

        const readyBook = createImportedBook({
          id: bookId,
          title: videoTitle,
          author,
          language,
          contentType: 'VIDEO',
          sourceFileName: `${videoTitle}.mp4`,
          pages,
        });
        readyBook.sourceUrl = url;
        if (collection) readyBook.collection = collection;
        db.persistImportedBook(readyBook);
      } else {
        // No subtitles — mark as ready (audio-only), user can transcribe later
        const book = db.getBookById(bookId);
        if (book) {
          const audioOnlyBook: Book = {
            ...book,
            title: videoTitle,
            sourceFileName: `${videoTitle}.mp4`,
            importStatus: 'ready',
            importError: undefined,
            sourceUrl: url,
            updatedAt: new Date().toISOString(),
          };
          db.persistImportedBook(audioOnlyBook);
        }
      }
    } catch (error) {
      const errorMsg = getErrorMessage(error, 'YouTube import failed.');
      const failedBook = createImportedBook({
        id: bookId,
        title: userTitle,
        author,
        language,
        contentType: 'VIDEO',
        sourceFileName: 'youtube.mp4',
        pages: [],
        importStatus: 'failed',
        importError: errorMsg,
      });
      failedBook.sourceUrl = url;
      if (collection) failedBook.collection = collection;
      db.persistImportedBook(failedBook);
    } finally {
      youtubeImportDoneFlags.add(bookId);
    }
  }

  app.use(express.json({ limit: '10mb' }));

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
      return res.status(400).json({ error: 'A file is required.' });
    }

    const contentType = getContentType(uploadedFile.originalname);
    if (!contentType) {
      return res.status(400).json({ error: 'Supported formats: PDF, EPUB, MP3, WAV, OGG, M4A, FLAC, MP4, WebM, MOV.' });
    }

    const bookId = `b_${Date.now()}_${randomUUID().slice(0, 8)}`;
    const extension = path.extname(uploadedFile.originalname).toLowerCase();
    const language = getLanguage(req.body.language);

    try {
      // ── Audio / Video ──
      if (contentType === 'AUDIO' || contentType === 'VIDEO') {
        const title = typeof req.body.title === 'string' && req.body.title.trim()
          ? req.body.title.trim()
          : uploadedFile.originalname.replace(extension, '');
        const author = typeof req.body.author === 'string' && req.body.author.trim()
          ? req.body.author.trim()
          : 'Unknown';

        const collection = typeof req.body.collection === 'string' && req.body.collection.trim()
          ? req.body.collection.trim()
          : undefined;

        const book = createImportedBook({
          id: bookId,
          title,
          author,
          language,
          contentType,
          sourceFileName: uploadedFile.originalname,
          pages: [],
          importStatus: 'processing',
        });
        if (collection) {
          book.collection = collection;
        }
        db.persistImportedBook(book);

        const emptyParsedContent: ParsedBookContent & { audioUrl?: string; durationMs?: number } = {
          id: bookId,
          title,
          author,
          language,
          contentType,
          sourceFileName: uploadedFile.originalname,
          pages: [],
          bookmarks: [],
          extractedAt: new Date().toISOString(),
          audioUrl: `/api/books/${bookId}/multimedia`,
        };
        await storage.persistParsedContent(emptyParsedContent);

        if (contentType === 'AUDIO') {
          await storage.persistMultimediaFile(bookId, extension, uploadedFile.buffer);
        } else {
          await storage.persistOriginalFile(bookId, extension, uploadedFile.buffer);
        }

        // Mark as ready so user can choose: transcribe or upload SRT
        const readyBook = createImportedBook({
          id: bookId, title, author, language, contentType,
          sourceFileName: uploadedFile.originalname, pages: [],
        });
        if (collection) readyBook.collection = collection;
        db.persistImportedBook(readyBook);

        return res.json({ book: readyBook });
      }

      // PDF / EPUB
      const storedFilePath = await storage.persistOriginalFile(bookId, extension, uploadedFile.buffer);
      const parsedContent = await parseImportedDocument({
        bookId,
        filePath: storedFilePath,
        fileName: uploadedFile.originalname,
        language,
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
      if (typeof req.body.collection === 'string' && req.body.collection.trim()) {
        book.collection = req.body.collection.trim();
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

  app.post('/api/books/:id/srt', srtUpload.single('srt'), async (req, res) => {
    try {
      const srtFile = req.file;
      if (!srtFile) return res.status(400).json({ error: 'An SRT file is required.' });

      const srtContent = srtFile.buffer.toString('utf-8');
      const { words, fullText } = srtToTranscriptionWords(srtContent);
      if (words.length === 0) {
        return res.status(400).json({ error: 'SRT file contains no recognized subtitle entries.' });
      }

      const pages = buildPagesFromTranscription(words, 'Segment', fullText);

      const content = await storage.readParsedContent(req.params.id) as ParsedBookContent & { audioUrl?: string; durationMs?: number };
      if (!content.audioUrl) {
        return res.status(400).json({ error: 'This book is not an audio book.' });
      }

      content.pages = pages as ParsedBookContent['pages'];
      content.durationMs = words.length > 0 ? words[words.length - 1].endMs : content.durationMs;
      content.extractedAt = new Date().toISOString();
      await storage.persistParsedContent(content);

      const book = db.getBookById(req.params.id);
      if (book) {
        const updatedBook = { ...book, totalPages: pages.length, currentPage: pages.length > 0 ? 1 : 0, status: 'reading' as const, importStatus: 'ready' as const, importError: undefined, updatedAt: new Date().toISOString() };
        db.persistImportedBook(updatedBook);
      }

      res.json({ ok: true, pageCount: pages.length });
    } catch (error) {
      console.error('SRT import failed:', error);
      res.status(500).json({ error: getErrorMessage(error, 'Failed to import SRT file.') });
    }
  });

  app.post('/api/books/import-youtube', async (req, res) => {
    try {
      const { url, language: lang, title: reqTitle, author: reqAuthor, collection: reqCollection } = req.body as {
        url?: string;
        language?: string;
        title?: string;
        author?: string;
        collection?: string;
      };

      if (!url || !url.trim()) {
        return res.status(400).json({ error: 'A media URL is required.' });
      }

      if (!isValidMediaUrl(url.trim())) {
        return res.status(400).json({ error: 'Please enter a valid media URL (e.g., YouTube, Bilibili, podcast link, etc.).' });
      }

      const ytDlpOk = await checkYtDlpAvailable();
      if (!ytDlpOk) {
        return res.status(400).json({
          error: 'yt-dlp could not be initialized. Please check your internet connection and try again.',
        });
      }

      const language = getLanguage(lang);
      const bookId = `b_${Date.now()}_${randomUUID().slice(0, 8)}`;
      const placeholderTitle = typeof reqTitle === 'string' && reqTitle.trim()
        ? reqTitle.trim()
        : 'YouTube Import...';
      const author = typeof reqAuthor === 'string' && reqAuthor.trim()
        ? reqAuthor.trim()
        : 'Unknown';
      const collection = typeof reqCollection === 'string' && reqCollection.trim()
        ? reqCollection.trim()
        : undefined;

      const book = createImportedBook({
        id: bookId,
        title: placeholderTitle,
        author,
        language,
        contentType: 'VIDEO',
        sourceFileName: 'youtube.mp4',
        pages: [],
        importStatus: 'processing',
      });
      book.sourceUrl = url.trim();
      if (collection) book.collection = collection;
      db.persistImportedBook(book);

      const emptyParsedContent: ParsedBookContent & { audioUrl?: string; durationMs?: number } = {
        id: bookId,
        title: placeholderTitle,
        author,
        language,
        contentType: 'VIDEO',
        sourceFileName: 'youtube.mp4',
        pages: [],
        bookmarks: [],
        extractedAt: new Date().toISOString(),
        audioUrl: `/api/books/${bookId}/multimedia`,
        sourceUrl: url.trim(),
      };
      await storage.persistParsedContent(emptyParsedContent);

      // No original file to persist — audio will be downloaded to multimedia dir
      // as {bookId}.mp3 by downloadYouTubeContent

      setImmediate(() => {
        runBackgroundYouTubeImport({
          bookId,
          url: url.trim(),
          language,
          userTitle: placeholderTitle,
          author,
          collection,
        }).catch((err) => {
          console.error('YouTube import failed:', err);
        });
      });

      return res.json({ book });
    } catch (error) {
      console.error('YouTube import failed:', error);
      return res.status(500).json({ error: getErrorMessage(error, 'Failed to start YouTube import.') });
    }
  });

  app.get('/api/books/:id/youtube-import-progress', (req, res) => {
    const bookId = req.params.id;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    res.write('\n');

    let lastSent: string | null = null;

    const interval = setInterval(() => {
      const progress = youtubeImportProgressMap.get(bookId);
      const done = youtubeImportDoneFlags.has(bookId);

      let data: string;
      if (progress) {
        data = JSON.stringify({ ...progress, done });
      } else {
        data = JSON.stringify({ phase: 'preparing', percent: 0, done });
      }

      if (data !== lastSent) {
        lastSent = data;
        res.write(`data: ${data}\n\n`);
      }

      if (done) {
        clearInterval(interval);
        youtubeImportProgressMap.delete(bookId);
        youtubeImportDoneFlags.delete(bookId);
        res.end();
      }
    }, 500);

    req.on('close', () => {
      clearInterval(interval);
    });
  });

  app.post('/api/books/:id/transcribe', async (req, res) => {
    try {
      const bookId = req.params.id;

      const content = await storage.readParsedContent(bookId) as ParsedBookContent & { audioUrl?: string; durationMs?: number };
      if (!content.audioUrl) {
        return res.status(400).json({ error: 'This book is not an audio/video book.' });
      }

      // Allow overriding language from request body
      const requestLang = getLanguage(req.body.language);
      const language = requestLang !== 'EN' || req.body.language === 'EN'
        ? requestLang
        : (content.language as 'EN' | 'FR' | 'ZH' | 'auto');

      // Reset to processing
      const book = createImportedBook({
        id: bookId,
        title: content.title,
        author: content.author,
        language,
        contentType: content.contentType as 'AUDIO' | 'VIDEO',
        sourceFileName: content.sourceFileName,
        pages: [],
        importStatus: 'processing',
      });
      db.persistImportedBook(book);

      content.pages = [];
      content.durationMs = undefined;
      await storage.persistParsedContent(content);

      const ext = path.extname(content.sourceFileName).toLowerCase();

      const backend = (['auto', 'local', 'azure'] as const).includes(req.body.backend)
        ? req.body.backend as 'auto' | 'local' | 'azure'
        : 'auto';

      setImmediate(() => {
        runBackgroundTranscription({
          bookId,
          contentType: content.contentType as 'AUDIO' | 'VIDEO',
          extension: ext,
          language,
          title: content.title,
          author: content.author,
          backend,
        }).catch((err) => {
          console.error('Retry transcription failed:', err);
        });
      });

      return res.json({ ok: true, book });
    } catch (error) {
      console.error('Retry transcribe failed:', error);
      return res.status(500).json({ error: getErrorMessage(error, 'Failed to start transcription.') });
    }
  });

  app.get('/api/books/:id/transcription-status', (req, res) => {
    const bookId = req.params.id;
    const active = activeTranscriptions.has(bookId);
    const progress = transcriptionProgressMap.get(bookId);
    const done = transcriptionDoneFlags.has(bookId);
    return res.json({ active, progress: progress ?? null, done });
  });

  app.get('/api/books/:id/transcription-progress', (req, res) => {
    const bookId = req.params.id;

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    res.write('\n');

    let lastSent: string | null = null;

    const interval = setInterval(() => {
      const progress = transcriptionProgressMap.get(bookId);
      const done = transcriptionDoneFlags.has(bookId);

      let data: string;
      if (progress) {
        data = JSON.stringify({ ...progress, done });
      } else {
        data = JSON.stringify({ wordCount: 0, estimatedProgress: 0, done });
      }

      if (data !== lastSent) {
        lastSent = data;
        res.write(`data: ${data}\n\n`);
      }

      if (done) {
        clearInterval(interval);
        transcriptionProgressMap.delete(bookId);
        transcriptionDoneFlags.delete(bookId);
        res.end();
      }
    }, 500);

    req.on('close', () => {
      clearInterval(interval);
    });
  });

  app.put('/api/books/:id/pages', async (req, res) => {
    try {
      const pages = (req.body as { pages?: unknown })?.pages;
      if (!Array.isArray(pages)) {
        return res.status(400).json({ error: 'pages array is required.' });
      }
      await storage.updateParsedContentPages(req.params.id, pages);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: getErrorMessage(error, 'Failed to save pages.') });
    }
  });

  app.put('/api/books/:id/pages/:pageIndex', async (req, res) => {
    try {
      const { text } = req.body as { text?: unknown };
      if (typeof text !== 'string') {
        return res.status(400).json({ error: 'text is required.' });
      }
      const pageIndex = Number(req.params.pageIndex);
      if (!Number.isFinite(pageIndex) || pageIndex < 0) {
        return res.status(400).json({ error: 'Invalid page index.' });
      }
      const content = await storage.readParsedContent(req.params.id);
      if (pageIndex >= content.pages.length) {
        return res.status(404).json({ error: 'Page not found.' });
      }
      content.pages[pageIndex] = { ...content.pages[pageIndex], text };
      await storage.updateParsedContentPages(req.params.id, content.pages);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: getErrorMessage(error, 'Failed to save page.') });
    }
  });

  app.get('/api/books/:id/content', async (req, res) => {
    try {
      const content = await storage.readParsedContent(req.params.id);
      const books = db.readPersistedAppState().books;
      const meta = books.find((b) => b.id === req.params.id);
      res.json({ ...content, importStatus: meta?.importStatus, importError: meta?.importError });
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

  app.get('/api/books/:id/multimedia', async (req, res) => {
    try {
      const filePath = await storage.resolveMultimediaFilePath(req.params.id);
      if (!filePath) {
        return res.status(404).json({ error: 'Multimedia file not found for this book.' });
      }

      const extension = path.extname(filePath).toLowerCase();
      const mimeType = MIME_TYPES[extension] || 'audio/mpeg';
      res.type(mimeType);

      return res.sendFile(filePath);
    } catch (error) {
      console.error('Multimedia file read failed:', error);
      return res.status(500).json({ error: 'Failed to load multimedia file.' });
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

  function getAzureSpeechCredentials(): { key: string | null; region: string | null } {
    return {
      key: process.env.AZURE_SPEECH_KEY || db.getSetting('azure_speech_key') || null,
      region: process.env.AZURE_SPEECH_REGION || db.getSetting('azure_speech_region') || null,
    };
  }

  app.get('/api/settings', (_req, res) => {
    const hasDeepseekKey = Boolean(process.env.DEEPSEEK_API_KEY || db.getSetting('deepseek_api_key'));
    const hasAzureSpeechKey = Boolean(process.env.AZURE_SPEECH_KEY || db.getSetting('azure_speech_key'));
    const azureSpeechRegion = db.getSetting('azure_speech_region') || '';
    res.json({ hasDeepseekKey, hasAzureSpeechKey, azureSpeechRegion });
  });

  const trySaveSetting = (body: Record<string, unknown>, field: string, dbKey: string): boolean => {
    const value = typeof body[field] === 'string' ? (body[field] as string).trim() : '';
    if (value) {
      db.setSetting(dbKey, value);
      return true;
    }
    return false;
  };

  app.put('/api/settings', (req, res) => {
    const body = req.body as Record<string, unknown>;

    const saved =
      trySaveSetting(body, 'deepseekKey', 'deepseek_api_key') ||
      trySaveSetting(body, 'azureSpeechKey', 'azure_speech_key') ||
      trySaveSetting(body, 'azureSpeechRegion', 'azure_speech_region');

    if (!saved) {
      return res.status(400).json({ error: 'No valid setting values provided.' });
    }

    const hasDeepseekKey = Boolean(process.env.DEEPSEEK_API_KEY || db.getSetting('deepseek_api_key'));
    const hasAzureSpeechKey = Boolean(process.env.AZURE_SPEECH_KEY || db.getSetting('azure_speech_key'));

    return res.json({ ok: true, hasDeepseekKey, hasAzureSpeechKey });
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
    console.log('[POST /api/notes] received body keys:', Object.keys(body));
    if (!body.id || !body.bookId || !body.reflection) {
      console.log('[POST /api/notes] validation failed — missing id/bookId/reflection');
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
      console.log('[POST /api/notes] saved note:', note.id, 'for book:', note.bookId);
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
      const compileMessage = userMessage || '请基于我们的对话和我的笔记，帮我生成一段完整的阅读笔记。';
      if (action === 'compile') {
        messages.push({ role: 'user', content: compileMessage });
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
          console.error(`DeepSeek API error ${response.status}: ${errText.slice(0, 300)}`);
          res.write(`data: ${JSON.stringify({ type: 'error', content: `API error ${response.status}: ${errText.slice(0, 200)}` })}\n\n`);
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
              const delta = parsed.choices?.[0]?.delta?.content;
              if (delta) {
                fullContent += delta;
                res.write(`data: ${JSON.stringify({ type: 'chunk', content: delta })}\n\n`);
              }
            } catch {
              // skip parse errors on partial chunks
            }
          }
        }

        if (!fullContent) {
          res.write(`data: ${JSON.stringify({ type: 'error', content: 'AI returned empty response.' })}\n\n`);
          res.end();
          return;
        }

        // Save to conversation
        const now = new Date().toISOString();
        const existingConv = db.getConversationForBook(bookId);
        const aiMessage = { role: 'assistant' as const, content: fullContent, timestamp: now };

        if (action === 'compile') {
          const conv: AiConversation = {
            id: existingConv?.id ?? `conv_${bookId}`,
            bookId,
            messages: [...(existingConv?.messages ?? []), { role: 'user' as const, content: compileMessage, timestamp: now }, aiMessage],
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
        console.error('AI coach stream failed:', error);
        res.write(`data: ${JSON.stringify({ type: 'error', content: getErrorMessage(error, 'AI coach request failed.') })}\n\n`);
        res.end();
      }
    } catch (error) {
      res.status(500).json({ error: 'Failed to start AI coach.' });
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
