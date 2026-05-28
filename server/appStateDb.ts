import { mkdirSync } from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import type { Book, VocabEntry, TranslatedSentence } from '../src/types';

export interface PersistedAppState {
  books: Book[];
  vocab: VocabEntry[];
}

const STORAGE_ROOT = path.join(process.cwd(), 'storage');
const DATABASE_PATH = path.join(STORAGE_ROOT, 'lexiread.sqlite');

mkdirSync(STORAGE_ROOT, { recursive: true });

const database = new DatabaseSync(DATABASE_PATH);

database.exec(`
  PRAGMA journal_mode = WAL;

  CREATE TABLE IF NOT EXISTS books (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    language TEXT NOT NULL,
    total_pages INTEGER NOT NULL,
    current_page INTEGER NOT NULL,
    status TEXT NOT NULL,
    cover_color TEXT NOT NULL,
    source_type TEXT,
    content_type TEXT,
    source_file_name TEXT,
    import_status TEXT,
    import_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS vocab_entries (
    id TEXT PRIMARY KEY,
    word TEXT NOT NULL,
    language TEXT NOT NULL,
    definition TEXT NOT NULL,
    example TEXT NOT NULL,
    example_translation TEXT NOT NULL,
    user_note TEXT NOT NULL,
    book_id TEXT NOT NULL,
    book_title TEXT NOT NULL,
    page_number INTEGER,
    context TEXT,
    lookup_source TEXT,
    saved_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_books_updated_at ON books(updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_vocab_saved_at ON vocab_entries(saved_at DESC);
  CREATE INDEX IF NOT EXISTS idx_vocab_book_id ON vocab_entries(book_id);

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS translated_sentences (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    page_number INTEGER NOT NULL,
    text TEXT NOT NULL,
    translation TEXT NOT NULL,
    saved_at TEXT NOT NULL
  );
`);

// Safe migration: add new columns if they don't exist yet
try { database.exec('ALTER TABLE vocab_entries ADD COLUMN matched_term TEXT'); } catch { /* already exists */ }
try { database.exec('ALTER TABLE vocab_entries ADD COLUMN original_word TEXT'); } catch { /* already exists */ }

const selectBooksStatement = database.prepare(`
  SELECT
    id,
    title,
    author,
    language,
    total_pages,
    current_page,
    status,
    cover_color,
    source_type,
    content_type,
    source_file_name,
    import_status,
    import_error,
    created_at,
    updated_at
  FROM books
  ORDER BY updated_at DESC, created_at DESC
`);

const selectBookByIdStatement = database.prepare(`
  SELECT
    id,
    title,
    author,
    language,
    total_pages,
    current_page,
    status,
    cover_color,
    source_type,
    content_type,
    source_file_name,
    import_status,
    import_error,
    created_at,
    updated_at
  FROM books
  WHERE id = ?
`);

const upsertBookStatement = database.prepare(`
  INSERT INTO books (
    id,
    title,
    author,
    language,
    total_pages,
    current_page,
    status,
    cover_color,
    source_type,
    content_type,
    source_file_name,
    import_status,
    import_error,
    created_at,
    updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    title = excluded.title,
    author = excluded.author,
    language = excluded.language,
    total_pages = excluded.total_pages,
    current_page = excluded.current_page,
    status = excluded.status,
    cover_color = excluded.cover_color,
    source_type = excluded.source_type,
    content_type = excluded.content_type,
    source_file_name = excluded.source_file_name,
    import_status = excluded.import_status,
    import_error = excluded.import_error,
    created_at = excluded.created_at,
    updated_at = excluded.updated_at
`);

const deleteBookStatement = database.prepare('DELETE FROM books WHERE id = ?');
const deleteAllBooksStatement = database.prepare('DELETE FROM books');

const selectVocabStatement = database.prepare(`
  SELECT
    id,
    word,
    language,
    definition,
    example,
    example_translation,
    user_note,
    book_id,
    book_title,
    page_number,
    context,
    lookup_source,
    matched_term,
    original_word,
    saved_at
  FROM vocab_entries
  ORDER BY saved_at DESC
`);

const selectVocabByIdStatement = database.prepare(`
  SELECT
    id,
    word,
    language,
    definition,
    example,
    example_translation,
    user_note,
    book_id,
    book_title,
    page_number,
    context,
    lookup_source,
    matched_term,
    original_word,
    saved_at
  FROM vocab_entries
  WHERE id = ?
`);

const upsertVocabStatement = database.prepare(`
  INSERT INTO vocab_entries (
    id,
    word,
    language,
    definition,
    example,
    example_translation,
    user_note,
    book_id,
    book_title,
    page_number,
    context,
    lookup_source,
    matched_term,
    original_word,
    saved_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    word = excluded.word,
    language = excluded.language,
    definition = excluded.definition,
    example = excluded.example,
    example_translation = excluded.example_translation,
    user_note = excluded.user_note,
    book_id = excluded.book_id,
    book_title = excluded.book_title,
    page_number = excluded.page_number,
    context = excluded.context,
    lookup_source = excluded.lookup_source,
    matched_term = excluded.matched_term,
    original_word = excluded.original_word,
    saved_at = excluded.saved_at
`);

const deleteAllVocabStatement = database.prepare('DELETE FROM vocab_entries');
const deleteVocabByBookStatement = database.prepare('DELETE FROM vocab_entries WHERE book_id = ?');
const deleteTranslationsByBookStatement = database.prepare('DELETE FROM translated_sentences WHERE book_id = ?');

function mapBookRow(row: Record<string, unknown>): Book {
  return {
    id: String(row.id),
    title: String(row.title),
    author: String(row.author),
    language: row.language === 'FR' ? 'FR' : 'EN',
    totalPages: Number(row.total_pages),
    currentPage: Number(row.current_page),
    status: row.status === 'finished' || row.status === 'paused' ? row.status : 'reading',
    coverColor: String(row.cover_color),
    sourceType: row.source_type === 'imported' ? 'imported' : row.source_type === 'manual' ? 'manual' : undefined,
    contentType: row.content_type === 'PDF' || row.content_type === 'EPUB' ? row.content_type : undefined,
    sourceFileName: row.source_file_name ? String(row.source_file_name) : undefined,
    importStatus: row.import_status === 'ready' || row.import_status === 'failed' ? row.import_status : undefined,
    importError: row.import_error ? String(row.import_error) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapVocabRow(row: Record<string, unknown>): VocabEntry {
  return {
    id: String(row.id),
    word: String(row.word),
    language: row.language === 'FR' ? 'FR' : 'EN',
    definition: String(row.definition),
    example: String(row.example),
    exampleTranslation: String(row.example_translation),
    userNote: String(row.user_note),
    bookId: String(row.book_id),
    bookTitle: String(row.book_title),
    pageNumber: row.page_number == null ? undefined : Number(row.page_number),
    context: row.context ? String(row.context) : undefined,
    lookupSource: row.lookup_source === 'dictionary' || row.lookup_source === 'ai' ? row.lookup_source : undefined,
    matchedTerm: row.matched_term ? String(row.matched_term) : undefined,
    originalWord: row.original_word ? String(row.original_word) : undefined,
    savedAt: String(row.saved_at),
  };
}

function serializeBook(book: Book) {
  return [
    book.id,
    book.title,
    book.author,
    book.language,
    book.totalPages,
    book.currentPage,
    book.status,
    book.coverColor,
    book.sourceType ?? null,
    book.contentType ?? null,
    book.sourceFileName ?? null,
    book.importStatus ?? null,
    book.importError ?? null,
    book.createdAt,
    book.updatedAt,
  ] as const;
}

function serializeVocab(entry: VocabEntry) {
  return [
    entry.id,
    entry.word,
    entry.language,
    entry.definition,
    entry.example,
    entry.exampleTranslation,
    entry.userNote,
    entry.bookId,
    entry.bookTitle,
    entry.pageNumber ?? null,
    entry.context ?? null,
    entry.lookupSource ?? null,
    entry.matchedTerm ?? null,
    entry.originalWord ?? null,
    entry.savedAt,
  ] as const;
}

function getComparableTimestamp(value: string | undefined) {
  const timestamp = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function isIncomingNewer(existingTimestamp: string | undefined, incomingTimestamp: string | undefined) {
  return getComparableTimestamp(incomingTimestamp) >= getComparableTimestamp(existingTimestamp);
}

function upsertBook(book: Book) {
  upsertBookStatement.run(...serializeBook(book));
}

function upsertVocabEntry(entry: VocabEntry) {
  upsertVocabStatement.run(...serializeVocab(entry));
}

export function readPersistedAppState(): PersistedAppState {
  const books = selectBooksStatement.all().map((row) => mapBookRow(row as Record<string, unknown>));
  const vocab = selectVocabStatement.all().map((row) => mapVocabRow(row as Record<string, unknown>));
  return { books, vocab };
}

export function replacePersistedAppState(nextState: PersistedAppState) {
  database.exec('BEGIN');
  try {
    deleteAllVocabStatement.run();
    deleteAllBooksStatement.run();

    for (const book of nextState.books) {
      upsertBook(book);
    }

    for (const entry of nextState.vocab) {
      upsertVocabEntry(entry);
    }

    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }

  return readPersistedAppState();
}

export function mergePersistedAppState(nextState: PersistedAppState) {
  database.exec('BEGIN');
  try {
    for (const book of nextState.books) {
      const currentRow = selectBookByIdStatement.get(book.id) as Record<string, unknown> | undefined;
      const currentBook = currentRow ? mapBookRow(currentRow) : null;
      if (!currentBook || isIncomingNewer(currentBook.updatedAt, book.updatedAt)) {
        upsertBook(book);
      }
    }

    for (const entry of nextState.vocab) {
      const currentRow = selectVocabByIdStatement.get(entry.id) as Record<string, unknown> | undefined;
      const currentEntry = currentRow ? mapVocabRow(currentRow) : null;
      if (!currentEntry || isIncomingNewer(currentEntry.savedAt, entry.savedAt)) {
        upsertVocabEntry(entry);
      }
    }

    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }

  return readPersistedAppState();
}

export function persistImportedBook(book: Book) {
  upsertBook(book);
}

export function getSetting(key: string): string | null {
  const row = database.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string): void {
  database.prepare(
    'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}

function mapTranslationRow(row: Record<string, unknown>): TranslatedSentence {
  return {
    id: row.id as string,
    bookId: row.book_id as string,
    pageNumber: row.page_number as number,
    text: row.text as string,
    translation: row.translation as string,
    savedAt: row.saved_at as string,
  };
}

export function getTranslationsForBook(bookId?: string): TranslatedSentence[] {
  if (bookId) {
    const rows = database.prepare(
      'SELECT * FROM translated_sentences WHERE book_id = ? ORDER BY saved_at DESC'
    ).all(bookId) as Record<string, unknown>[];
    return rows.map(mapTranslationRow);
  }
  const rows = database.prepare(
    'SELECT * FROM translated_sentences ORDER BY saved_at DESC'
  ).all() as Record<string, unknown>[];
  return rows.map(mapTranslationRow);
}

export function upsertTranslation(entry: TranslatedSentence): void {
  database.prepare(
    'INSERT INTO translated_sentences (id, book_id, page_number, text, translation, saved_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET translation = excluded.translation, saved_at = excluded.saved_at'
  ).run(entry.id, entry.bookId, entry.pageNumber, entry.text, entry.translation, entry.savedAt);
}

export function deleteTranslation(id: string): void {
  database.prepare('DELETE FROM translated_sentences WHERE id = ?').run(id);
}

export function deletePersistedBook(bookId: string) {
  database.exec('BEGIN');
  try {
    deleteVocabByBookStatement.run(bookId);
    deleteTranslationsByBookStatement.run(bookId);
    deleteBookStatement.run(bookId);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

export function getDatabasePath() {
  return DATABASE_PATH;
}