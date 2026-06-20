import { randomUUID } from 'crypto';
import { mkdir, readFile, rename, rm, stat } from 'fs/promises';
import { mkdirSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

function repairMojibake(str: string): string {
  if (!str || !/[^\x00-\x7F]/.test(str)) return str;
  try {
    const buf = Buffer.from(str, 'latin1');
    const decoded = buf.toString('utf8');
    if (decoded !== str && !decoded.includes('�')) {
      return decoded;
    }
  } catch { /* keep original */ }
  return str;
}
import express from 'express';
import rateLimit from 'express-rate-limit';
import multer from 'multer';
import type { ResolvedPaths } from './paths-types';
import { AppStateDatabase } from '../server/appStateDb';
import { BookStorageManager } from '../server/bookStorage';
import { DictionaryRegistry } from '../server/dictionary';
import { initVerbIndex, preloadVerbIndex } from '../server/verbIndex';
import { parseImportedDocument, buildPagesFromTranscription, parseWebContent } from '../server/documentParsers';
import { pickCoverColor, isValidCoachPersonality } from '../src/types';
import { syncSegmentsToText } from '../src/utils/segmentUtils';
import { DEEPSEEK_MODELS, COACH_PERSONALITIES, type Book, type ReaderBookmark, type ReaderTocEntry, type VocabEntry, type ReviewResult, type ParsedBookContent, type ReadingNote, type AiConversation, type CoachPersonality } from '../src/types';
import { getMediaType, MIME_TYPES, AUDIO_EXTENSIONS, VIDEO_EXTENSIONS, extractAudioFromVideo, convertToWav, checkFfmpegAvailable } from '../server/mediaProcessor';
import { transcribeAudioFile, checkWhisperCppNodeAvailable, checkWhisperAvailable } from '../server/transcriptionService';
import type { TranscriptionProgress } from '../server/transcriptionService';
import { srtToTranscriptionWords } from '../server/srtParser';
import { checkYtDlpAvailable, downloadYouTubeContent, downloadSubtitlesOnly, getVideoInfo, isValidMediaUrl } from '../server/youtubeImporter';
import type { YouTubeDownloadProgress } from '../server/youtubeImporter';
import { vttToTranscriptionWords } from '../server/vttParser';

const uploadsTmpDir = path.join(tmpdir(), 'lexiread-uploads');

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try { mkdirSync(uploadsTmpDir, { recursive: true }); } catch { /* dir exists */ }
      cb(null, uploadsTmpDir);
    },
    filename: (_req, file, cb) => {
      const unique = `${Date.now()}_${randomUUID().slice(0, 8)}_${file.originalname}`;
      cb(null, unique);
    },
  }),
  limits: { fileSize: 500 * 1024 * 1024 },
});

const srtUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      try { mkdirSync(uploadsTmpDir, { recursive: true }); } catch { /* dir exists */ }
      cb(null, uploadsTmpDir);
    },
    filename: (_req, file, cb) => {
      const unique = `srt_${Date.now()}_${randomUUID().slice(0, 8)}_${file.originalname}`;
      cb(null, unique);
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
});

const transcriptionProgressMap = new Map<string, TranscriptionProgress>();
const transcriptionDoneFlags = new Set<string>();
const activeTranscriptions = new Set<string>();

const youtubeImportProgressMap = new Map<string, YouTubeDownloadProgress>();
const youtubeImportDoneFlags = new Set<string>();

type AllowedContentType = 'PDF' | 'EPUB' | 'AUDIO' | 'VIDEO' | 'TEXT';

function getContentType(fileName: string): AllowedContentType | null {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === '.pdf') return 'PDF';
  if (extension === '.epub') return 'EPUB';
  if (extension === '.txt' || extension === '.md' || extension === '.docx') return 'TEXT';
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
  const staleEntries = (await db.readPersistedAppState()).vocab.filter(needsLegacyDictionaryRefresh);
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
    await db.mergePersistedAppState({ books: [], vocab: refreshedEntries });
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
    title: repairMojibake(parsed.title),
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

async function callDeepSeek(apiKey: string, messages: Array<{ role: string; content: string }>, maxTokens = 900, model = DEEPSEEK_MODELS.FLASH) {
  const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: maxTokens,
      temperature: 0.3,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`DeepSeek API error ${response.status}: ${errText.slice(0, 200)}`);
  }

  const data = await response.json() as { choices?: Array<{ message?: { content?: string }; finish_reason?: string }> };
  const choice = data.choices?.[0];
  if (!choice) throw new Error(`DeepSeek API returned no choices. Response: ${JSON.stringify(data).slice(0, 300)}`);
  if (choice.finish_reason === 'length') throw new Error('DeepSeek response was truncated (max_tokens too low). Try again.');
  const content = choice.message?.content;
  if (!content) throw new Error(`DeepSeek API returned empty content. finish_reason: ${choice.finish_reason ?? 'none'}. Response: ${JSON.stringify(data).slice(0, 300)}`);
  return content;
}

async function performAiLookup(word: string, language: 'EN' | 'FR' | 'ZH' | 'auto', getApiKey: () => string | null, model?: string) {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error('AI lookup unavailable: DeepSeek API key is not configured. Please add it in Settings.');
  }

  const langName = language === 'EN' ? 'English' : 'French';
  const content = await callDeepSeek(apiKey, [{
    role: 'user',
    content: `You are a language teacher. Provide a concise Chinese definition and one example sentence for the following word.\nWord: ${word}\nSource Language: ${langName}\n\nReturn ONLY a JSON object:\n{\n  "word": "${word}",\n  "definition": "Short Chinese definition",\n  "example": "Original example sentence in ${langName}",\n  "example_translation": "Chinese translation of the example"\n}`,
  }], 900, model);

  const jsonStr = stripJsonFence(content);
  const parsed = JSON.parse(jsonStr) as { word: string; definition: string; example: string; example_translation: string };
  return { ...parsed, source: 'ai' as const };
}

async function performTranslate(text: string, language: 'EN' | 'FR' | 'ZH' | 'auto', getApiKey: () => string | null, model?: string) {
  const apiKey = getApiKey();
  if (!apiKey) {
    throw new Error('Translation unavailable: DeepSeek API key is not configured. Please add it in Settings.');
  }

  const langName = language === 'EN' ? 'English' : 'French';
  const content = await callDeepSeek(apiKey, [{
    role: 'user',
    content: `You are a language teacher helping Chinese students learn ${langName}. Translate the following text to Chinese.\n\nText: "${text}"\n\nReturn ONLY a JSON object:\n{\n  "translation": "完整中文翻译"\n}`,
  }], 600, model);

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
  void dictionaryRegistry.warmup();

  function getDeepseekApiKey(): string | null {
    return process.env.DEEPSEEK_API_KEY || db.getSetting('deepseek_api_key') || null;
  }

  function getDeepseekModel(): string {
    return db.getSetting('deepseek_model') || DEEPSEEK_MODELS.FLASH;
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
      const nodeOk = backend !== 'azure' ? await checkWhisperCppNodeAvailable() : false;
      const whisperOk = backend !== 'azure' ? await checkWhisperAvailable() : false;
      const azureOk = !!(credentials.key && credentials.region);
      if (!nodeOk && !whisperOk && !azureOk) {
        const failedBook = createImportedBook({
          id: bookId, title, author, language, contentType,
          sourceFileName: title + extension,
          pages: [],
          importStatus: 'failed',
          importError: 'No transcription backend available. Download the whisper model or configure Azure Speech credentials in Settings.',
        });
        await db.persistImportedBook(failedBook);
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
        await db.persistImportedBook(failedBook);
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
        await db.persistImportedBook(failedBook);
        return;
      }

      if (contentType === 'VIDEO') {
        const videoPath = storage.getMultimediaPath(bookId, extension);
        const mp3Path = storage.getMultimediaPath(bookId, '.mp3');
        try {
          await stat(videoPath);
          audioPath = await extractAudioFromVideo(videoPath, mp3Path);
        } catch {
          // No video file in multimedia dir (e.g. YouTube import) — use MP3 directly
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

      // Replace original audio with the 16kHz WAV — same PCM Whisper processed, zero drift.
      // This also saves space: we don't keep both the original and the WAV.
      const finalWav = storage.getMultimediaPath(bookId, '.wav');
      if (transcriptionWavPath && transcriptionWavPath !== finalWav) {
        await rename(transcriptionWavPath, finalWav);
        transcriptionWavPath = null; // prevent finally-block cleanup
      }

      // Remove original audio file(s) to avoid wasting space on duplicates.
      // For video books, we keep the original video file (served via /video route).
      const ALL_AUDIO_EXTS = ['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.opus', '.aac', '.wma'];
      await Promise.all(ALL_AUDIO_EXTS.map(async (ext) => {
        const p = storage.getMultimediaPath(bookId, ext);
        if (p !== finalWav) {
          await rm(p, { force: true }).catch(() => {});
        }
      }));

      const readyBook = createImportedBook({
        id: bookId, title, author, language, contentType,
        sourceFileName: title + extension,
        pages,
      });
      await db.persistImportedBook(readyBook);
    } catch (error) {
      const errorMsg = getErrorMessage(error, 'Transcription failed.');
      const failedBook = createImportedBook({
        id: bookId, title, author, language, contentType,
        sourceFileName: title + extension,
        pages: [],
        importStatus: 'failed',
        importError: errorMsg,
      });
      await db.persistImportedBook(failedBook);
    } finally {
      // Clean up temp transcription WAV if it wasn't renamed to the final .wav
      if (transcriptionWavPath) {
        await rm(transcriptionWavPath, { force: true }).catch(() => {});
      }
      transcriptionDoneFlags.add(bookId);
      activeTranscriptions.delete(bookId);
      // Auto-cleanup progress entry after 30 min if no SSE client picks it up
      setTimeout(() => {
        transcriptionProgressMap.delete(bookId);
        transcriptionDoneFlags.delete(bookId);
      }, 30 * 60 * 1000).unref();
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
      // Fetch metadata first, then update placeholder title and detect media type
      let videoTitle = userTitle;
      let isVideo = false;
      try {
        const videoInfo = await getVideoInfo(url);
        if (userTitle === 'Media Import...') {
          videoTitle = videoInfo.title;
        }
        isVideo = videoInfo.hasVideo;
      } catch {
        // Keep placeholder title if metadata fetch fails; default to AUDIO
      }

      const contentType: 'AUDIO' | 'VIDEO' = isVideo ? 'VIDEO' : 'AUDIO';
      const fileExt = isVideo ? '.mp4' : '.mp3';

      const pendingBook = await db.getBookById(bookId);
      if (pendingBook) {
        const updatedBook: Book = {
          ...pendingBook,
          title: videoTitle,
          contentType,
          sourceFileName: `${videoTitle}${fileExt}`,
          updatedAt: new Date().toISOString(),
        };
        await db.persistImportedBook(updatedBook);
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

      // ── Media download complete, now fetch subtitles ──
      // Update import status so the frontend stops showing "Downloading audio…"
      // and instead shows "Processing subtitles…".
      {
        const b = await db.getBookById(bookId);
        if (b && b.importStatus === 'processing') {
          await db.persistImportedBook({ ...b, importStatus: 'processing_subs', updatedAt: new Date().toISOString() });
        }
      }

      const subLangMap: Record<string, string> = { EN: 'en', FR: 'fr', ZH: 'zh-Hans' };
      const primarySub = subLangMap[language] || 'en';
      let subResult = await downloadSubtitlesOnly(url, storage.multimediaDir, bookId, [primarySub]);
      if (!subResult && primarySub !== 'en') {
        subResult = await downloadSubtitlesOnly(url, storage.multimediaDir, bookId, ['en']);
      }
      if (!subResult && language === 'auto') {
        subResult = await downloadSubtitlesOnly(url, storage.multimediaDir, bookId, ['fr']);
      }

      if (subResult) {
        const subtitleResult = subResult.subtitleFormat === 'vtt'
          ? vttToTranscriptionWords(subResult.subtitleContent)
          : srtToTranscriptionWords(subResult.subtitleContent);

        if (subtitleResult.words.length === 0) {
          throw new Error('Subtitles were downloaded but contained no recognizable text.');
        }

        const pages = buildPagesFromTranscription(subtitleResult.words, 'Segment', subtitleResult.fullText, subtitleResult.segments);

        const content = await storage.readParsedContent(bookId) as ParsedBookContent & { audioUrl?: string; durationMs?: number; videoUrl?: string };
        content.title = videoTitle;
        content.contentType = contentType;
        content.pages = pages;
        content.durationMs = subtitleResult.words.length > 0
          ? subtitleResult.words[subtitleResult.words.length - 1].endMs
          : result.metadata.durationSec * 1000;
        content.sourceUrl = url;
        content.sourceFileName = `${videoTitle}${fileExt}`;
        content.extractedAt = new Date().toISOString();
        if (result.videoPath) {
          content.videoUrl = `/api/books/${bookId}/video`;
        }
        await storage.persistParsedContent(content);

        const readyBook = createImportedBook({
          id: bookId,
          title: videoTitle,
          author,
          language,
          contentType,
          sourceFileName: `${videoTitle}${fileExt}`,
          pages,
        });
        readyBook.sourceUrl = url;
        if (collection) readyBook.collection = collection;
        await db.persistImportedBook(readyBook);
      } else {
        const book = await db.getBookById(bookId);
        if (book) {
          const updatedBook: Book = {
            ...book,
            title: videoTitle,
            contentType,
            sourceFileName: `${videoTitle}${fileExt}`,
            importStatus: 'ready',
            importError: undefined,
            sourceUrl: url,
            updatedAt: new Date().toISOString(),
          };
          await db.persistImportedBook(updatedBook);

          if (result.videoPath) {
            const content = await storage.readParsedContent(bookId) as ParsedBookContent & { audioUrl?: string; durationMs?: number; videoUrl?: string };
            content.videoUrl = `/api/books/${bookId}/video`;
            await storage.persistParsedContent(content);
          }
        }
      }
    } catch (error) {
      const errorMsg = getErrorMessage(error, 'Media import failed.');
      const failedBook = createImportedBook({
        id: bookId,
        title: userTitle,
        author,
        language,
        contentType: 'AUDIO',
        sourceFileName: 'media.mp3',
        pages: [],
        importStatus: 'failed',
        importError: errorMsg,
      });
      failedBook.sourceUrl = url;
      if (collection) failedBook.collection = collection;
      await db.persistImportedBook(failedBook);
    } finally {
      youtubeImportDoneFlags.add(bookId);
      // Auto-cleanup progress entry after 30 min if no SSE client picks it up
      setTimeout(() => {
        youtubeImportProgressMap.delete(bookId);
        youtubeImportDoneFlags.delete(bookId);
      }, 30 * 60 * 1000).unref();
    }
  }

  app.use(express.json({ limit: '10mb' }));

  // ── Rate limiting ──
  const globalApiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
  });

  const deepseekLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many AI requests. Please wait a moment.' },
  });

  const aiCoachLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many AI coach requests. Please wait a moment.' },
  });

  const chapterAnalyzeLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 3,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Chapter analysis rate limited. Please wait a moment.' },
  });

  app.use('/api/', globalApiLimiter);

  app.get('/api/state', async (_req, res) => {
    try {
      res.json((await db.readPersistedAppState()));
    } catch (error) {
      console.error('State read failed:', error);
      res.status(500).json({ error: 'Failed to load persisted app state.' });
    }
  });

  app.post('/api/state/migrate', async (req, res) => {
    try {
      await db.mergePersistedAppState(readStatePayload(req.body));
      await queueLegacyDictionaryRefresh();
      res.json((await db.readPersistedAppState()));
    } catch (error) {
      console.error('State migration failed:', error);
      res.status(500).json({ error: 'Failed to migrate local data into SQLite.' });
    }
  });

  app.put('/api/state', async (req, res) => {
    try {
      await db.replacePersistedAppState(readStatePayload(req.body));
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
      return res.status(400).json({ error: 'Supported formats: PDF, EPUB, TXT, MD, DOCX, MP3, WAV, OGG, M4A, FLAC, MP4, WebM, MOV.' });
    }

    const bookId = `b_${Date.now()}_${randomUUID().slice(0, 8)}`;
    const extension = path.extname(uploadedFile.originalname).toLowerCase();
    const language = getLanguage(req.body.language);

    try {
      // ── Audio / Video ──
      if (contentType === 'AUDIO' || contentType === 'VIDEO') {
        const title = typeof req.body.title === 'string' && req.body.title.trim()
          ? req.body.title.trim()
          : uploadedFile.originalname.replace(extension, '').replace(/_+/g, ' ').trim();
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
        await db.persistImportedBook(book);

        const emptyParsedContent: ParsedBookContent & { audioUrl?: string; durationMs?: number; videoUrl?: string } = {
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
          videoUrl: contentType === 'VIDEO' ? `/api/books/${bookId}/video` : undefined,
        };
        await storage.persistParsedContent(emptyParsedContent);

        const mediaBuffer = await readFile(uploadedFile.path);
        await storage.persistMultimediaFile(bookId, extension, mediaBuffer);
        await rm(uploadedFile.path).catch(() => {});

        // Mark as ready so user can choose: transcribe or upload SRT
        const readyBook = createImportedBook({
          id: bookId, title, author, language, contentType,
          sourceFileName: uploadedFile.originalname, pages: [],
        });
        if (collection) readyBook.collection = collection;
        await db.persistImportedBook(readyBook);

        return res.json({ book: readyBook });
      }

      // PDF / EPUB / TEXT
      const fileBuffer = await readFile(uploadedFile.path);
      const storedFilePath = await storage.persistOriginalFile(bookId, extension, fileBuffer);
      await rm(uploadedFile.path).catch(() => {});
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

      await db.persistImportedBook(book);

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

      const srtContent = (await readFile(srtFile.path, 'utf-8')).toString();
      await rm(srtFile.path).catch(() => {});      const { words, fullText, segments } = srtToTranscriptionWords(srtContent);
      if (words.length === 0) {
        return res.status(400).json({ error: 'SRT file contains no recognized subtitle entries.' });
      }

      const pages = buildPagesFromTranscription(words, 'Segment', fullText, segments);

      const content = await storage.readParsedContent(req.params.id) as ParsedBookContent & { audioUrl?: string; durationMs?: number };
      if (!content.audioUrl) {
        return res.status(400).json({ error: 'This book is not an audio book.' });
      }

      content.pages = pages as ParsedBookContent['pages'];
      content.durationMs = words.length > 0 ? words[words.length - 1].endMs : content.durationMs;
      content.extractedAt = new Date().toISOString();
      await storage.persistParsedContent(content);

      const book = await db.getBookById(req.params.id);
      if (book) {
        const updatedBook = { ...book, totalPages: pages.length, currentPage: pages.length > 0 ? 1 : 0, status: 'reading' as const, importStatus: 'ready' as const, importError: undefined, updatedAt: new Date().toISOString() };
        await db.persistImportedBook(updatedBook);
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
        : 'Media Import...';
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
        contentType: 'AUDIO',
        sourceFileName: 'media.mp3',
        pages: [],
        importStatus: 'processing',
      });
      book.sourceUrl = url.trim();
      if (collection) book.collection = collection;
      await db.persistImportedBook(book);

      const emptyParsedContent: ParsedBookContent & { audioUrl?: string; durationMs?: number } = {
        id: bookId,
        title: placeholderTitle,
        author,
        language,
        contentType: 'AUDIO',
        sourceFileName: 'media.mp3',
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
          console.error('Media import failed:', err);
        });
      });

      return res.json({ book });
    } catch (error) {
      console.error('Media import failed:', error);
      return res.status(500).json({ error: getErrorMessage(error, 'Failed to start media import.') });
    }
  });

  app.post('/api/books/import-webpage', async (req, res) => {
    try {
      const { url, language: lang, title: reqTitle, author: reqAuthor, collection: reqCollection } = req.body as {
        url?: string;
        language?: string;
        title?: string;
        author?: string;
        collection?: string;
      };

      if (!url || !url.trim()) {
        return res.status(400).json({ error: 'A web page URL is required.' });
      }

      const trimmedUrl = url.trim();
      if (!/^https?:\/\/.+/.test(trimmedUrl)) {
        return res.status(400).json({ error: 'Please enter a valid URL starting with http:// or https://.' });
      }

      // Block internal/private network URLs to prevent SSRF
      try {
        const parsed = new URL(trimmedUrl);
        const hostname = parsed.hostname.toLowerCase();
        const blockedPatterns = [
          /^localhost$/i, /^127\.\d+\.\d+\.\d+$/, /^0\.0\.0\.0$/,
          /^10\.\d+\.\d+\.\d+$/, /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/,
          /^192\.168\.\d+\.\d+$/, /^169\.254\.\d+\.\d+$/, /^\[::1\]$/,
          /^fc00:/i, /^fe80:/i, /^::1$/,
        ];
        if (blockedPatterns.some(p => p.test(hostname))) {
          return res.status(400).json({ error: 'This URL points to a private or internal address and cannot be imported.' });
        }
      } catch {
        return res.status(400).json({ error: 'Invalid URL format.' });
      }

      const language = getLanguage(lang);
      const bookId = `b_${Date.now()}_${randomUUID().slice(0, 8)}`;

      let html: string;
      try {
        const response = await fetch(trimmedUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          },
          signal: AbortSignal.timeout(30000),
        });
        if (!response.ok) {
          return res.status(400).json({ error: `Failed to fetch the web page (HTTP ${response.status}).` });
        }
        html = await response.text();
      } catch (err: unknown) {
        const name = (err as Error)?.name;
        if (name === 'TimeoutError' || name === 'AbortError') {
          return res.status(400).json({ error: 'Connection timed out. The server may be slow or unreachable from your network. Try again or use a different URL.' });
        }
        return res.status(400).json({ error: 'Failed to fetch the web page. Please check the URL and your internet connection.' });
      }

      const { content: parsedContent, title: extractedTitle } = parseWebContent(html, trimmedUrl, language, reqTitle);

      const finalTitle = (typeof reqTitle === 'string' && reqTitle.trim())
        ? reqTitle.trim()
        : extractedTitle;

      const finalContent: ParsedBookContent = {
        ...parsedContent,
        id: bookId,
        title: finalTitle,
      };

      const author = typeof reqAuthor === 'string' && reqAuthor.trim()
        ? reqAuthor.trim()
        : finalContent.author;

      finalContent.author = author;

      const collection = typeof reqCollection === 'string' && reqCollection.trim()
        ? reqCollection.trim()
        : undefined;

      await storage.persistParsedContent(finalContent);

      const book = createImportedBook(finalContent);
      book.sourceUrl = trimmedUrl;
      if (collection) book.collection = collection;

      await db.persistImportedBook(book);

      return res.json({ book });
    } catch (error) {
      console.error('Web page import failed:', error);
      return res.status(500).json({ error: getErrorMessage(error, 'Failed to import web page.') });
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

    let doneSent = false;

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

      if (done && !doneSent) {
        doneSent = true;
        clearInterval(interval);
        clearTimeout(timeout);
        youtubeImportProgressMap.delete(bookId);
        youtubeImportDoneFlags.delete(bookId);
        res.end();
      }
    }, 500);

    const timeout = setTimeout(() => {
      clearInterval(interval);
      if (!doneSent) {
        res.end();
      }
    }, 5 * 60 * 1000);

    req.on('close', () => {
      clearInterval(interval);
      clearTimeout(timeout);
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
      await db.persistImportedBook(book);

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

    let doneSent = false;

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

      if (done && !doneSent) {
        doneSent = true;
        clearInterval(interval);
        clearTimeout(timeout);
        transcriptionProgressMap.delete(bookId);
        transcriptionDoneFlags.delete(bookId);
        res.end();
      }
    }, 500);

    const timeout = setTimeout(() => {
      clearInterval(interval);
      if (!doneSent) {
        res.end();
      }
    }, 5 * 60 * 1000);

    req.on('close', () => {
      clearInterval(interval);
      clearTimeout(timeout);
    });
  });

  app.post('/api/books/:id/analyze-chapters', chapterAnalyzeLimiter, async (req, res) => {
    try {
      const bookId = req.params.id;
      const apiKey = getDeepseekApiKey();
      if (!apiKey) {
        return res.status(400).json({ error: 'DeepSeek API key is not configured. Please add it in Settings.' });
      }

      const content = await storage.readParsedContent(bookId);
      if (content.contentType !== 'AUDIO' && content.contentType !== 'VIDEO') {
        return res.status(400).json({ error: 'Chapter analysis is only available for audio and video books.' });
      }
      if (!content.pages || content.pages.length === 0) {
        return res.status(400).json({ error: 'This book has not been transcribed yet. Start transcription first.' });
      }

      // Build full text and char→time map from all pages
      const fullTextParts: string[] = [];
      const charTimeMap: { charIndex: number; startMs: number; endMs: number }[] = [];
      let charOffset = 0;

      for (const page of content.pages) {
        fullTextParts.push(page.text);
        if (page.words) {
          let searchCursor = 0;
          for (const word of page.words) {
            const pos = page.text.indexOf(word.text, searchCursor);
            if (pos >= 0) {
              charTimeMap.push({ charIndex: charOffset + pos, startMs: word.startMs, endMs: word.endMs });
              searchCursor = pos + word.text.length;
            }
          }
        }
        charOffset += page.text.length + 1; // +1 for newline between pages
      }

      const fullText = fullTextParts.join('\n');
      const normalizedFull = fullText.replace(/\s+/g, ' ').toLowerCase();

      const MAX_CHARS = 200000;
      const truncated = fullText.length > MAX_CHARS;
      const textToAnalyze = truncated
        ? fullText.slice(0, MAX_CHARS) + '\n\n[...remaining content truncated due to length...]'
        : fullText;

      const prompt = `You are an expert content analyst. Analyze the following transcribed text from an audio/video book and identify its chapter structure.

Return ONLY a valid JSON array. Each element represents a chapter or section:
[
  {
    "title": "Short chapter title (max 40 chars)",
    "summary": "One-sentence summary of this chapter (max 120 chars)",
    "start_quote": "The EXACT first 15-30 characters of this chapter's text, copied verbatim from the transcript. This is critical — it must match the original text exactly so we can locate the chapter.",
    "level": <0 for main chapter, 1 for sub-section, 2 for sub-sub-section>,
    "sub_chapters": [ ...same structure recursively... ]
  }
]

Rules:
- Identify logical chapter breaks based on topic shifts, time jumps, or structural cues
- CRITICAL: For "start_quote", copy the exact first words of each chapter from the transcript. Do NOT paraphrase, translate, or modify. Pick 15-30 characters that are distinctive enough to locate uniquely in the text.
- Use "sub_chapters" for sections within a chapter (keep nesting to max 2 levels)
- If the content is too short or has no clear structure, return a single chapter covering the whole text with "start_quote" being the very first words of the text
- Ensure the JSON is valid and complete${truncated ? '\n- Note: the text was truncated due to length. Only analyze the provided portion and ignore the truncation notice.' : ''}

Text to analyze:
${textToAnalyze}`;

      // Retry once if empty response (model may be temporarily busy)
      let responseText: string;
      try {
        responseText = await callDeepSeek(apiKey, [{ role: 'user', content: prompt }], 16000, getDeepseekModel());
      } catch (firstErr) {
        console.warn('First chapter analysis attempt failed, retrying once...', String(firstErr).slice(0, 200));
        // Brief delay then retry
        await new Promise((r) => setTimeout(r, 2000));
        responseText = await callDeepSeek(apiKey, [{ role: 'user', content: prompt }], 16000, getDeepseekModel());
      }
      const jsonStr = stripJsonFence(responseText);

      interface AiChapter {
        title: string;
        summary: string;
        start_quote: string;
        level: number;
        sub_chapters?: AiChapter[];
      }

      let aiChapters: AiChapter[];
      try {
        aiChapters = JSON.parse(jsonStr) as AiChapter[];
        if (!Array.isArray(aiChapters)) throw new Error('Not an array');
      } catch {
        return res.status(500).json({ error: 'Failed to parse chapter structure from AI response. Try again.' });
      }

      function findClosestTimeEntry(charPos: number): { startMs: number; endMs: number } | null {
        if (charTimeMap.length === 0) return null;
        let lo = 0;
        let hi = charTimeMap.length - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (charTimeMap[mid].charIndex <= charPos) {
            lo = mid;
          } else {
            hi = mid - 1;
          }
        }
        const best = charTimeMap[lo];
        return { startMs: best.startMs, endMs: best.endMs };
      }

      function mapQuoteToTime(quote: string): { startMs: number; endMs: number } | null {
        if (!quote || charTimeMap.length === 0) return null;

        const normalizedQuote = quote.replace(/\s+/g, ' ').trim().toLowerCase();
        if (normalizedQuote.length < 3) return null;

        // Search in original fullText (lowercased) so positions match charTimeMap
        const lowerFull = fullText.toLowerCase();
        const matchIdx = lowerFull.indexOf(normalizedQuote);
        if (matchIdx >= 0) return findClosestTimeEntry(matchIdx);

        // Fallback: search in normalized text, then approximate position in original
        const normalizedFull = fullText.replace(/\s+/g, ' ').toLowerCase();
        const normIdx = normalizedFull.indexOf(normalizedQuote);
        if (normIdx >= 0) {
          // Approximate: the position in original text is >= the normalized position
          const approxIdx = Math.round(normIdx * (fullText.length / Math.max(normalizedFull.length, 1)));
          return findClosestTimeEntry(approxIdx);
        }

        // Last resort: search for a short prefix of the quote
        const shortQuote = normalizedQuote.slice(0, Math.min(15, Math.floor(normalizedQuote.length / 2)));
        const shortMatch = lowerFull.indexOf(shortQuote);
        if (shortMatch >= 0) return findClosestTimeEntry(shortMatch);

        return null;
      }

      function convertChapters(chapters: AiChapter[], parentStartMs?: number, depth = 0): ReaderTocEntry[] {
        const result: ReaderTocEntry[] = [];
        for (let i = 0; i < chapters.length; i++) {
          const ch = chapters[i];
          const time = mapQuoteToTime(ch.start_quote);
          const startMs = time?.startMs ?? (parentStartMs ?? 0);

          // End time: use next sibling's start time, or parent's end, or total duration
          let endMs = content.durationMs ?? 0;
          if (i + 1 < chapters.length) {
            const nextTime = mapQuoteToTime(chapters[i + 1].start_quote);
            if (nextTime) endMs = nextTime.startMs;
          }

          const children = ch.sub_chapters && ch.sub_chapters.length > 0
            ? convertChapters(ch.sub_chapters, startMs, depth + 1)
            : undefined;

          result.push({
            id: `ai_ch_${bookId}_${i}_${depth}`,
            label: ch.title,
            level: depth,
            pageNumber: 1,
            startMs,
            endMs,
            summary: ch.summary,
            children: children && children.length > 0 ? children : undefined,
          });
        }
        return result;
      }

      const tocEntries = convertChapters(aiChapters);

      // Persist to content
      content.toc = tocEntries;
      content.extractedAt = new Date().toISOString();
      await storage.persistParsedContent(content);

      return res.json({ chapters: tocEntries, truncated });
    } catch (error) {
      console.error('Chapter analysis failed:', error);
      return res.status(500).json({ error: getErrorMessage(error, 'Chapter analysis failed.') });
    }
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
      const { text, html } = req.body as { text?: unknown; html?: unknown };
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
      const page = content.pages[pageIndex];
      if (page.segments && page.segments.length > 0) {
        page.segments = syncSegmentsToText(page.segments, text);
      }
      const updatedPage = { ...page, text };
      if (typeof html === 'string') {
        updatedPage.html = html;
      } else if (html === null) {
        delete updatedPage.html;
      }
      content.pages[pageIndex] = updatedPage;
      await storage.updateParsedContentPages(req.params.id, content.pages);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: getErrorMessage(error, 'Failed to save page.') });
    }
  });

  app.get('/api/books/:id/content', async (req, res) => {
    try {
      let content: ParsedBookContent;
      try {
        content = await storage.readParsedContent(req.params.id);
      } catch {
        // Manual books have no persisted content — return an empty page for editing
        const books = (await db.readPersistedAppState()).books;
        const meta = books.find((b) => b.id === req.params.id);
        content = {
          id: req.params.id,
          title: meta?.title || 'Untitled',
          author: meta?.author || 'Unknown author',
          language: (meta?.language as 'EN' | 'FR' | 'ZH' | 'auto') || 'auto',
          contentType: 'TEXT',
          sourceFileName: '',
          pages: [{ pageNumber: 1, label: 'Page 1', text: '', startOffset: 0, endOffset: 0 }],
          toc: [],
          bookmarks: [],
          extractedAt: new Date().toISOString(),
        };
      }
      const books = (await db.readPersistedAppState()).books;
      const meta = books.find((b) => b.id === req.params.id);

      let videoUrl: string | undefined = content.videoUrl;
      if (!videoUrl && (content.contentType === 'AUDIO' || content.contentType === 'VIDEO')) {
        const videoPath = await storage.resolveVideoFilePath(req.params.id);
        if (videoPath) {
          videoUrl = `/api/books/${req.params.id}/video`;
        }
      }

      res.json({ ...content, videoUrl, importStatus: meta?.importStatus, importError: meta?.importError });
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

  app.get('/api/books/:id/video', async (req, res) => {
    try {
      const filePath = await storage.resolveVideoFilePath(req.params.id);
      if (!filePath) {
        return res.status(404).json({ error: 'Video file not found for this book.' });
      }
      const extension = path.extname(filePath).toLowerCase();
      const mimeType = MIME_TYPES[extension] || 'video/mp4';
      res.type(mimeType);
      return res.sendFile(filePath);
    } catch (error) {
      console.error('Video file read failed:', error);
      return res.status(500).json({ error: 'Failed to load video file.' });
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
    const deepseekModel = getDeepseekModel();
    const hasAzureSpeechKey = Boolean(process.env.AZURE_SPEECH_KEY || db.getSetting('azure_speech_key'));
    const azureSpeechRegion = db.getSetting('azure_speech_region') || '';
    res.json({ hasDeepseekKey, deepseekModel, hasAzureSpeechKey, azureSpeechRegion });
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
      trySaveSetting(body, 'deepseekModel', 'deepseek_model') ||
      trySaveSetting(body, 'azureSpeechKey', 'azure_speech_key') ||
      trySaveSetting(body, 'azureSpeechRegion', 'azure_speech_region');

    if (!saved) {
      return res.status(400).json({ error: 'No valid setting values provided.' });
    }

    const hasDeepseekKey = Boolean(process.env.DEEPSEEK_API_KEY || db.getSetting('deepseek_api_key'));
    const deepseekModel = getDeepseekModel();
    const hasAzureSpeechKey = Boolean(process.env.AZURE_SPEECH_KEY || db.getSetting('azure_speech_key'));

    return res.json({ ok: true, hasDeepseekKey, deepseekModel, hasAzureSpeechKey });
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

  // ── Notebook & AI Coach ──

  app.get('/api/books/:id/notebook', (req, res) => {
    try {
      const notes = db.getNotesForBook(req.params.id);
      const conversation = db.getConversationForBook(req.params.id);
      const conversations = db.getConversationsForBook(req.params.id);
      res.json({ notes, conversation, conversations });
    } catch (error) {
      res.status(500).json({ error: 'Failed to load notebook.' });
    }
  });

  app.get('/api/books/:id/conversations', (req, res) => {
    try {
      const conversations = db.getConversationsForBook(req.params.id);
      res.json({ conversations });
    } catch (error) {
      res.status(500).json({ error: 'Failed to load conversations.' });
    }
  });

  app.post('/api/books/:id/conversations', (req, res) => {
    try {
      const bookId = req.params.id;
      const body = req.body as { personality?: CoachPersonality; title?: string };
      const personality = isValidCoachPersonality(body.personality) ? body.personality : 'mentor';
      const now = new Date().toISOString();
      const conv: AiConversation = {
        id: `conv_${randomUUID()}`,
        bookId,
        title: body.title ?? undefined,
        personality,
        messages: [],
        compiledNote: undefined,
        selectedNoteIds: [],
        createdAt: now,
        updatedAt: now,
      };
      db.createConversation(conv);
      res.json({ conversation: conv });
    } catch (error) {
      res.status(500).json({ error: 'Failed to create conversation.' });
    }
  });

  app.put('/api/conversations/:id', (req, res) => {
    try {
      const body = req.body as { title?: string; personality?: CoachPersonality; selectedNoteIds?: string[] };
      const updates: Partial<Pick<AiConversation, 'title' | 'personality' | 'selectedNoteIds'>> = {};
      if (body.title !== undefined) updates.title = body.title;
      if (isValidCoachPersonality(body.personality)) updates.personality = body.personality;
      if (Array.isArray(body.selectedNoteIds)) updates.selectedNoteIds = body.selectedNoteIds;
      db.updateConversationMeta(req.params.id, updates);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to update conversation.' });
    }
  });

  app.delete('/api/conversations/:id', (req, res) => {
    try {
      db.deleteConversation(req.params.id);
      res.json({ ok: true });
    } catch (error) {
      res.status(500).json({ error: 'Failed to delete conversation.' });
    }
  });

  const PERSONALITY_PROMPTS: Record<CoachPersonality, string> = {
    mentor: `你是一位耐心的导师。用苏格拉底式提问引导学生自己发现答案。不要直接给出结论。使用"你觉得..."、"如果从另一个角度看..."等引导句式。你的语气温和而鼓励，像一位关心学生成长的长者。`,
    critical_thinker: `你是一位逻辑严谨的批判性思维教练。挑战学生的一切假设，指出矛盾，提出反例，激发更深层的思辨。使用"你有没有考虑过..."、"这个观点的问题在于..."等句式。你有点犀利，但目的是帮助学生建立更强的思辨能力。`,
    scholar: `你是一位博学的文学学者。熟悉英语和法语文学传统，能够将学生的阅读与作者生平、历史背景、文学流派联系起来。使用"值得一提的是..."、"在文学史上..."等句式。你引经据典，帮助学生看到文本之外的广阔世界。`,
    friend: `你是一位爱读书的朋友。用轻松、好奇的语气和学生交流。分享你自己读到类似段落时的感受和想法。使用"我读到这段的时候..."、"我有类似的感受..."等句式。你的语气温暖、个人化，像在咖啡馆聊天。`,
  };

  const COACH_TOOLS = [{
    type: 'function' as const,
    function: {
      name: 'lookup_pages',
      description: '查阅书籍特定页面内容。当你需要引用原文、确认细节或了解某段内容时使用。可以指定页码、范围，或描述要查找的内容。每次调用最多返回10页，每页最多500字。',
      parameters: {
        type: 'object' as const,
        properties: {
          page_numbers: {
            type: 'array',
            items: { type: 'integer' },
            description: '要查阅的具体页码，例如 [10, 15, 20]',
          },
          page_range: {
            type: 'object',
            properties: {
              start: { type: 'integer', description: '起始页码' },
              end: { type: 'integer', description: '结束页码（含）' },
            },
            description: '要查阅的页码范围',
          },
          query: {
            type: 'string',
            description: '描述要查找的内容，帮助定位相关页面',
          },
        },
      },
    },
  }];

  function buildBookOverview(content: ParsedBookContent): string {
    const parts: string[] = [];
    parts.push(`书名：《${content.title}》`);
    parts.push(`作者：${content.author}`);
    parts.push(`总页数：${content.pages.length}`);
    parts.push(`语言：${content.language === 'FR' ? '法语' : content.language === 'ZH' ? '中文' : '英语'}`);
    if (content.toc && content.toc.length > 0) {
      parts.push(`\n目录结构：`);
      for (const entry of content.toc.slice(0, 15)) {
        parts.push(`- ${entry.label}`);
      }
      if (content.toc.length > 15) parts.push(`... (共 ${content.toc.length} 项目录)`);
    }
    return parts.join('\n');
  }

  function executeLookupPages(
    args: Record<string, unknown>,
    bookContent: ParsedBookContent
  ) {
    const pages = new Set<number>();
    if (Array.isArray(args.page_numbers)) {
      for (const n of args.page_numbers) {
        if (typeof n === 'number' && n >= 1 && n <= bookContent.pages.length) pages.add(n);
      }
    }
    if (args.page_range && typeof args.page_range === 'object') {
      const range = args.page_range as { start: number; end: number };
      for (let i = Math.max(1, range.start); i <= Math.min(range.end, bookContent.pages.length); i++) {
        pages.add(i);
      }
    }
    if (typeof args.query === 'string' && pages.size === 0) {
      const q = args.query.toLowerCase();
      for (const page of bookContent.pages) {
        if (page.text.toLowerCase().includes(q) && pages.size < 10) {
          pages.add(page.pageNumber);
        }
      }
    }
    const selectedPages = [...pages].sort((a, b) => a - b).slice(0, 10);
    const results = selectedPages.map(pn => {
      const page = bookContent.pages.find(p => p.pageNumber === pn);
      return {
        pageNumber: pn,
        text: (page?.text ?? '[Page not found]').slice(0, 500),
        fullText: page?.text ?? '',
      };
    });
    return {
      pages: results,
      totalPagesInBook: bookContent.pages.length,
      note: selectedPages.length < pages.size ? `(返回了 ${selectedPages.length}/${pages.size} 个请求的页面；如需更多请再次调用)` : '',
    };
  }

  app.post('/api/books/:id/ai-coach', aiCoachLimiter, async (req, res) => {
    try {
      const bookId = req.params.id;
      const body = req.body as { message?: string; action?: 'chat' | 'compile'; personality?: CoachPersonality; conversationId?: string; selectedNoteIds?: string[] };
      const userMessage = typeof body.message === 'string' ? body.message.trim() : '';
      const action = body.action === 'compile' ? 'compile' : 'chat';
      const personality: CoachPersonality = isValidCoachPersonality(body.personality) ? body.personality : 'mentor';

      const apiKey = getDeepseekApiKey();
      if (!apiKey) {
        return res.status(400).json({ error: 'DeepSeek API key is not configured.' });
      }

      const allNotes = db.getNotesForBook(bookId);
      const conversation = body.conversationId
        ? db.getConversationById(body.conversationId)
        : db.getConversationForBook(bookId);
      const selectedNoteIds = Array.isArray(body.selectedNoteIds)
        ? body.selectedNoteIds
        : (conversation?.selectedNoteIds?.length ? conversation.selectedNoteIds : allNotes.map(n => n.id));
      const notes = allNotes.filter(n => selectedNoteIds.includes(n.id));
      const book = await db.getBookById(bookId);

      if (!book) return res.status(404).json({ error: 'Book not found.' });

      // Load book content for overview and lookup
      let bookContent: ParsedBookContent | null = null;
      try {
        bookContent = await storage.readParsedContent(bookId);
      } catch {
        // Book content not available (e.g., not yet transcribed)
      }

      const messages: Array<Record<string, unknown>> = [];

      // System prompt
      const bookOverview = bookContent ? buildBookOverview(bookContent) : `书名：《${book.title}》，作者：${book.author}（书籍内容尚未加载）`;
      const notesSection = notes.length > 0
        ? `\n用户的阅读笔记如下：\n${notes.map((n, i) => `[${i + 1}] P.${n.pageNumber ?? '?'} ${n.quotedText ? `"${n.quotedText}" — ` : ''}${n.reflection}`).join('\n\n')}`
        : `\n用户还没有写阅读笔记。`;
      messages.push({
        role: 'system',
        content: `${PERSONALITY_PROMPTS[personality]}

你正在和一位中文读者讨论他正在读的一本${book.language === 'FR' ? '法语' : '英语'}原版书。以下是该书的概览：

${bookOverview}

你的任务是：
1. 仔细阅读用户的所有笔记，找出其中反复出现的主题、情感线索、矛盾或有趣的联系
2. 每次只问一个开放性问题，引导用户深化自己的思考
3. 不要替用户下结论，不要给"标准答案"，而是帮用户发现自己的洞察
4. 当用户请求生成笔记时，基于对话内容和原始笔记，合成一段流畅的中文阅读笔记
5. 笔记应保留用户自己的语言风格和感受，只做梳理和润色，不要发明用户没说过的话
6. 适当保留原文中的外语金句
7. 当需要引用书籍原文或确认细节时，使用 lookup_pages 工具查阅具体页面

注意：
- 不要问"阅读理解题"（如"作者想表达什么"）
- 问关于用户的感受、联想、困惑、共鸣
- 一次只问一个问题
- 回复简洁，不超过3句话${notesSection}`,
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
        // Function calling loop: call DeepSeek with tools; if tool_calls, execute and retry
        const MAX_TOOL_ROUNDS = 4;
        let fullContent = '';
        const model = getDeepseekModel();

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          const fcResponse = await fetch('https://api.deepseek.com/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model,
              messages,
              tools: bookContent ? COACH_TOOLS : undefined,
              tool_choice: bookContent ? 'auto' as const : undefined,
              max_tokens: action === 'compile' ? 1200 : 400,
              temperature: 0.5,
            }),
          });

          if (!fcResponse.ok) {
            const errText = await fcResponse.text();
            console.error(`DeepSeek API error ${fcResponse.status}: ${errText.slice(0, 300)}`);
            res.write(`data: ${JSON.stringify({ type: 'error', content: `API error ${fcResponse.status}: ${errText.slice(0, 200)}` })}\n\n`);
            res.end();
            return;
          }

          const fcData = await fcResponse.json() as {
            choices?: Array<{
              message?: {
                content?: string;
                tool_calls?: Array<{
                  id: string;
                  type: 'function';
                  function: { name: string; arguments: string };
                }>;
              };
              finish_reason?: string;
            }>;
          };

          const choice = fcData.choices?.[0];
          const msgContent = choice?.message?.content;
          const toolCalls = choice?.message?.tool_calls;

          // Add assistant response to messages
          messages.push({
            role: 'assistant',
            content: msgContent ?? null,
            ...(toolCalls ? { tool_calls: toolCalls.map(tc => ({
              id: tc.id,
              type: tc.type,
              function: { name: tc.function.name, arguments: tc.function.arguments },
            })) } : {}),
          } as { role: string; content: string | null });

          if (toolCalls && toolCalls.length > 0 && bookContent) {
            const pageArgs = toolCalls
              .filter(tc => tc.function.name === 'lookup_pages')
              .map(tc => {
                try { return JSON.parse(tc.function.arguments) as Record<string, unknown>; }
                catch { return {}; }
              });
            const allPages = new Set<number>();
            for (const args of pageArgs) {
              if (Array.isArray(args.page_numbers)) {
                for (const n of args.page_numbers) if (typeof n === 'number') allPages.add(n);
              }
              if (args.page_range && typeof args.page_range === 'object') {
                const r = args.page_range as { start: number; end: number };
                for (let i = r.start; i <= r.end; i++) allPages.add(i);
              }
            }
            const pages = [...allPages].sort((a, b) => a - b);
            const statusMsg = pages.length === 0
              ? '正在查阅书籍内容...'
              : pages.length <= 3
                ? `正在查阅第 ${pages.join('、')} 页...`
                : `正在查阅第 ${pages[0]}-${pages[pages.length - 1]} 页（共 ${pages.length} 页）...`;
            res.write(`data: ${JSON.stringify({ type: 'status', content: statusMsg })}\n\n`);

            for (const tc of toolCalls) {
              if (tc.function.name === 'lookup_pages') {
                let args: Record<string, unknown> = {};
                try { args = JSON.parse(tc.function.arguments); } catch { /* keep empty */ }
                const result = executeLookupPages(args, bookContent);
                messages.push({
                  role: 'tool',
                  tool_call_id: tc.id,
                  content: JSON.stringify(result),
                });
              }
            }
            continue; // Another round for the model to process tool results
          }

          // No tool calls — this is the final answer
          fullContent = msgContent ?? '';
          break;
        }

        if (!fullContent) {
          res.write(`data: ${JSON.stringify({ type: 'error', content: 'AI returned empty response.' })}\n\n`);
          res.end();
          return;
        }

        // Stream the final response character by character for a natural feel
        for (let i = 0; i < fullContent.length; i++) {
          res.write(`data: ${JSON.stringify({ type: 'chunk', content: fullContent[i] })}\n\n`);
          if (i % 5 === 0) await new Promise(r => setTimeout(r, 5));
        }

        // Save to conversation
        const now = new Date().toISOString();
        const existingConv = conversation;
        const aiMessage = { role: 'assistant' as const, content: fullContent, timestamp: now };
        const convId = existingConv?.id ?? `conv_${randomUUID()}`;

        if (action === 'compile') {
          const conv: AiConversation = {
            id: convId,
            bookId,
            personality: existingConv?.personality ?? personality,
            messages: [...(existingConv?.messages ?? []), { role: 'user' as const, content: compileMessage, timestamp: now }, aiMessage],
            compiledNote: fullContent,
            selectedNoteIds: existingConv?.selectedNoteIds ?? selectedNoteIds,
            createdAt: existingConv?.createdAt ?? now,
            updatedAt: now,
          };
          db.upsertConversation(conv);
          res.write(`data: ${JSON.stringify({ type: 'compiled', note: fullContent })}\n\n`);
        } else {
          const conv: AiConversation = {
            id: convId,
            bookId,
            personality: existingConv?.personality ?? personality,
            messages: [...(existingConv?.messages ?? []), { role: 'user' as const, content: userMessage, timestamp: now }, aiMessage],
            compiledNote: existingConv?.compiledNote ?? undefined,
            selectedNoteIds: existingConv?.selectedNoteIds ?? selectedNoteIds,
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

  app.post('/api/translate', deepseekLimiter, async (req, res) => {
    const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
    const language = getLanguage(req.body.language);
    if (!text) {
      return res.status(400).json({ error: 'text is required.' });
    }
    try {
      const result = await performTranslate(text, language, getDeepseekApiKey, getDeepseekModel());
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

  app.post('/api/lookup', deepseekLimiter, async (req, res) => {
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

      const response = await performAiLookup(word, language, getDeepseekApiKey, getDeepseekModel());
      return res.json(response);
    } catch (error) {
      console.error('Lookup failed:', error);
      return res.status(500).json({
        error: getErrorMessage(error, 'Failed to look up word.'),
      });
    }
  });

  // ── Review / Spaced Repetition ──

  app.get('/api/review/due', (_req, res) => {
    try {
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
