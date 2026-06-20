import { mkdirSync } from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import type { Book, VocabEntry, TranslatedSentence, ReadingNote, AiConversation, CoachPersonality, ReviewStats, ReviewDueWord, ReviewResult } from '../src/types';

export interface PersistedAppState {
  books: Book[];
  vocab: VocabEntry[];
}

function isSqliteRetryableErr(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  const errcode = (err as { errcode?: number })?.errcode;
  // 266 = SQLITE_IOERR, 778 = SQLITE_IOERR_WRITE, 5 = SQLITE_BUSY, 261 = SQLITE_BUSY_RECOVERY, 517 = SQLITE_BUSY_SNAPSHOT
  return code === 'ERR_SQLITE_ERROR' && [266, 778, 5, 261, 517].includes(errcode as number);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withRetry<T>(fn: () => T, maxRetries = 8): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries - 1 && isSqliteRetryableErr(err)) {
        // Exponential backoff: 50, 100, 200, 400, 800, 1600, 3200ms
        await sleep(50 * Math.pow(2, attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export class AppStateDatabase {
  private database: DatabaseSync;
  private selectBooksStatement;
  private selectBookByIdStatement;
  private upsertBookStatement;
  private deleteBookStatement;
  private deleteAllBooksStatement;
  private selectVocabStatement;
  private selectVocabByIdStatement;
  private upsertVocabStatement;
  private deleteAllVocabStatement;
  private deleteVocabByBookStatement;
  private deleteVocabStatement;
  private deleteTranslationsByBookStatement;
  private getSettingStatement;
  private setSettingStatement;
  private getTranslationsByBookStatement;
  private getAllTranslationsStatement;
  private upsertTranslationStatement;
  private deleteTranslationStatement;
  private selectDueVocabStatement;
  private countDueStatement;
  private selectScheduleByVocabIdStatement;
  private upsertScheduleStatement;
  private insertReviewLogStatement;
  private countTodayReviewedStatement;
  private getStreakStatement;
  private setStreakStatement;
  private totalReviewedStatement;
  private togglePauseStatement;
  private getScheduleStatusStatement;
  private ensureScheduleStatement;
  private deleteScheduleStatement;
  private deleteReviewLogStatement;
  private selectNotesByBookStatement;
  private upsertNoteStatement;
  private deleteNoteStatement;
  private selectConversationsByBookStatement;
  private selectConversationByIdStatement;
  private upsertConversationStatement;
  private deleteConversationStatement;
  private deleteNotesByBookStatement;
  private deleteConversationsByBookStatement;

  constructor(databasePath: string) {
    mkdirSync(path.dirname(databasePath), { recursive: true });
    this.database = new DatabaseSync(databasePath);

    this.database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA wal_autocheckpoint = 1000;
      PRAGMA foreign_keys = ON;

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
        collection TEXT,
        source_file_name TEXT,
        source_url TEXT,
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
        details TEXT,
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

      CREATE TABLE IF NOT EXISTS review_schedule (
        vocab_id TEXT PRIMARY KEY,
        easiness_factor REAL NOT NULL DEFAULT 2.5,
        interval INTEGER NOT NULL DEFAULT 0,
        repetitions INTEGER NOT NULL DEFAULT 0,
        next_review_date TEXT NOT NULL,
        last_review_date TEXT,
        last_quality INTEGER,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS review_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vocab_id TEXT NOT NULL,
        reviewed_at TEXT NOT NULL,
        quality INTEGER NOT NULL,
        interval_before INTEGER NOT NULL,
        interval_after INTEGER NOT NULL,
        easiness_factor REAL NOT NULL
      );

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
        book_id TEXT NOT NULL,
        title TEXT,
        personality TEXT NOT NULL DEFAULT 'mentor',
        messages TEXT NOT NULL DEFAULT '[]',
        compiled_note TEXT,
        selected_note_ids TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
      );
    `);

    // Migrate ai_conversations from old schema (with UNIQUE book_id, no personality/title/selected_note_ids)
    this.migrateConversationsTable();
    this.database.exec('CREATE INDEX IF NOT EXISTS idx_ai_conversations_book ON ai_conversations(book_id)');

    // Safe migration: add new columns if they don't exist yet
    try { this.database.exec('ALTER TABLE vocab_entries ADD COLUMN matched_term TEXT'); } catch { /* already exists */ }
    try { this.database.exec('ALTER TABLE vocab_entries ADD COLUMN original_word TEXT'); } catch { /* already exists */ }
    try { this.database.exec('ALTER TABLE vocab_entries ADD COLUMN details TEXT'); } catch { /* already exists */ }
    try { this.database.exec('ALTER TABLE books ADD COLUMN collection TEXT'); } catch { /* already exists */ }
    try { this.database.exec('ALTER TABLE books ADD COLUMN source_url TEXT'); } catch { /* already exists */ }

    this.selectBooksStatement = this.database.prepare(`
      SELECT id, title, author, language, total_pages, current_page, status, cover_color,
             source_type, content_type, collection, source_file_name, source_url, import_status, import_error, created_at, updated_at
      FROM books ORDER BY updated_at DESC, created_at DESC
    `);

    this.selectBookByIdStatement = this.database.prepare(`
      SELECT id, title, author, language, total_pages, current_page, status, cover_color,
             source_type, content_type, collection, source_file_name, import_status, import_error, created_at, updated_at
      FROM books WHERE id = ?
    `);

    this.upsertBookStatement = this.database.prepare(`
      INSERT INTO books (id, title, author, language, total_pages, current_page, status, cover_color,
        source_type, content_type, collection, source_file_name, source_url, import_status, import_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title, author = excluded.author, language = excluded.language,
        total_pages = excluded.total_pages, current_page = excluded.current_page, status = excluded.status,
        cover_color = excluded.cover_color, source_type = excluded.source_type, content_type = excluded.content_type,
        collection = excluded.collection,
        source_file_name = excluded.source_file_name, source_url = excluded.source_url,
        import_status = excluded.import_status, import_error = excluded.import_error,
        created_at = excluded.created_at, updated_at = excluded.updated_at
    `);

    this.deleteBookStatement = this.database.prepare('DELETE FROM books WHERE id = ?');
    this.deleteAllBooksStatement = this.database.prepare('DELETE FROM books');

    this.selectVocabStatement = this.database.prepare(`
      SELECT id, word, language, definition, details, example, example_translation, user_note,
             book_id, book_title, page_number, context, lookup_source, matched_term, original_word, saved_at
      FROM vocab_entries ORDER BY saved_at DESC
    `);

    this.selectVocabByIdStatement = this.database.prepare(`
      SELECT id, word, language, definition, details, example, example_translation, user_note,
             book_id, book_title, page_number, context, lookup_source, matched_term, original_word, saved_at
      FROM vocab_entries WHERE id = ?
    `);

    this.upsertVocabStatement = this.database.prepare(`
      INSERT INTO vocab_entries (id, word, language, definition, details, example, example_translation, user_note,
        book_id, book_title, page_number, context, lookup_source, matched_term, original_word, saved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        word = excluded.word, language = excluded.language, definition = excluded.definition,
        details = excluded.details,
        example = excluded.example, example_translation = excluded.example_translation,
        user_note = excluded.user_note, book_id = excluded.book_id, book_title = excluded.book_title,
        page_number = excluded.page_number, context = excluded.context, lookup_source = excluded.lookup_source,
        matched_term = excluded.matched_term, original_word = excluded.original_word, saved_at = excluded.saved_at
    `);

    this.deleteAllVocabStatement = this.database.prepare('DELETE FROM vocab_entries');
    this.deleteVocabByBookStatement = this.database.prepare('DELETE FROM vocab_entries WHERE book_id = ?');
    this.deleteVocabStatement = this.database.prepare('DELETE FROM vocab_entries WHERE id = ?');
    this.deleteTranslationsByBookStatement = this.database.prepare('DELETE FROM translated_sentences WHERE book_id = ?');

    this.getSettingStatement = this.database.prepare('SELECT value FROM app_settings WHERE key = ?');
    this.setSettingStatement = this.database.prepare(
      'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );

    this.getTranslationsByBookStatement = this.database.prepare(
      'SELECT * FROM translated_sentences WHERE book_id = ? ORDER BY saved_at DESC'
    );
    this.getAllTranslationsStatement = this.database.prepare(
      'SELECT * FROM translated_sentences ORDER BY saved_at DESC'
    );
    this.upsertTranslationStatement = this.database.prepare(
      'INSERT INTO translated_sentences (id, book_id, page_number, text, translation, saved_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET translation = excluded.translation, saved_at = excluded.saved_at'
    );
    this.deleteTranslationStatement = this.database.prepare('DELETE FROM translated_sentences WHERE id = ?');

    // Review prepared statements
    this.selectDueVocabStatement = this.database.prepare(`
      SELECT v.id, v.word, v.language, v.definition, v.details, v.example, v.example_translation, v.user_note,
             v.book_id, v.book_title, v.page_number, v.context, v.lookup_source, v.matched_term, v.original_word, v.saved_at,
             r.easiness_factor, r.interval, r.repetitions
      FROM vocab_entries v
      JOIN review_schedule r ON v.id = r.vocab_id
      WHERE r.status = 'active' AND r.next_review_date <= date('now')
      ORDER BY r.interval ASC
      LIMIT ?
    `);

    this.countDueStatement = this.database.prepare(`
      SELECT COUNT(*) as count FROM review_schedule r
      JOIN vocab_entries v ON v.id = r.vocab_id
      WHERE r.status = 'active' AND r.next_review_date <= date('now')
    `);

    this.selectScheduleByVocabIdStatement = this.database.prepare(
      'SELECT * FROM review_schedule WHERE vocab_id = ?'
    );

    this.upsertScheduleStatement = this.database.prepare(`
      INSERT INTO review_schedule (vocab_id, easiness_factor, interval, repetitions, next_review_date, last_review_date, last_quality, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(vocab_id) DO UPDATE SET
        easiness_factor = excluded.easiness_factor, interval = excluded.interval,
        repetitions = excluded.repetitions, next_review_date = excluded.next_review_date,
        last_review_date = excluded.last_review_date, last_quality = excluded.last_quality,
        status = excluded.status
    `);

    this.insertReviewLogStatement = this.database.prepare(
      'INSERT INTO review_log (vocab_id, reviewed_at, quality, interval_before, interval_after, easiness_factor) VALUES (?, ?, ?, ?, ?, ?)'
    );

    this.countTodayReviewedStatement = this.database.prepare(`
      SELECT COUNT(DISTINCT rl.vocab_id) as count FROM review_log rl
      JOIN vocab_entries v ON v.id = rl.vocab_id
      WHERE date(rl.reviewed_at) = date('now')
    `);

    this.getStreakStatement = this.database.prepare(`
      SELECT value FROM app_settings WHERE key = 'review_streak_data'
    `);

    this.setStreakStatement = this.database.prepare(
      'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );

    this.totalReviewedStatement = this.database.prepare(
      'SELECT COUNT(*) as count FROM review_log rl JOIN vocab_entries v ON v.id = rl.vocab_id'
    );

    this.togglePauseStatement = this.database.prepare(`
      UPDATE review_schedule SET status = CASE WHEN status = 'active' THEN 'paused' ELSE 'active' END WHERE vocab_id = ?
    `);

    this.getScheduleStatusStatement = this.database.prepare(
      'SELECT status FROM review_schedule WHERE vocab_id = ?'
    );

    this.ensureScheduleStatement = this.database.prepare(`
      INSERT OR IGNORE INTO review_schedule (vocab_id, easiness_factor, interval, repetitions, next_review_date, status, created_at)
      VALUES (?, 2.5, 0, 0, date('now'), 'active', ?)
    `);

    this.deleteScheduleStatement = this.database.prepare('DELETE FROM review_schedule WHERE vocab_id = ?');
    this.deleteReviewLogStatement = this.database.prepare('DELETE FROM review_log WHERE vocab_id = ?');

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
    this.selectConversationsByBookStatement = this.database.prepare(
      'SELECT * FROM ai_conversations WHERE book_id = ? ORDER BY updated_at DESC'
    );
    this.selectConversationByIdStatement = this.database.prepare(
      'SELECT * FROM ai_conversations WHERE id = ?'
    );
    this.upsertConversationStatement = this.database.prepare(
      `INSERT INTO ai_conversations (id, book_id, title, personality, messages, compiled_note, selected_note_ids, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         personality = excluded.personality,
         messages = excluded.messages,
         compiled_note = excluded.compiled_note,
         selected_note_ids = excluded.selected_note_ids,
         updated_at = excluded.updated_at`
    );
    this.deleteConversationStatement = this.database.prepare(
      'DELETE FROM ai_conversations WHERE id = ?'
    );
    this.deleteNotesByBookStatement = this.database.prepare(
      'DELETE FROM reading_notes WHERE book_id = ?'
    );
    this.deleteConversationsByBookStatement = this.database.prepare(
      'DELETE FROM ai_conversations WHERE book_id = ?'
    );

    // Backfill existing vocab entries into review_schedule (deferred to avoid blocking startup)
    setImmediate(() => {
      try {
        this.backfillReviewSchedule();
      } catch (err) {
        console.error('Backfill review schedule failed:', err);
      }
    });
  }

  private migrateConversationsTable(): void {
    try {
      // Check if the old schema is still in place (missing personality column)
      this.database.prepare('SELECT personality FROM ai_conversations LIMIT 0').all();
      // Column exists, migration already done
    } catch {
      // Column missing, run migration
      try {
        this.database.exec('BEGIN');
        // Create new table with updated schema
        this.database.exec(`
          CREATE TABLE IF NOT EXISTS ai_conversations_new (
            id TEXT PRIMARY KEY,
            book_id TEXT NOT NULL,
            title TEXT,
            personality TEXT NOT NULL DEFAULT 'mentor',
            messages TEXT NOT NULL DEFAULT '[]',
            compiled_note TEXT,
            selected_note_ids TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
          )
        `);
        // Copy existing data with defaults for new columns
        this.database.exec(`
          INSERT INTO ai_conversations_new (id, book_id, title, personality, messages, compiled_note, selected_note_ids, created_at, updated_at)
          SELECT id, book_id, NULL, 'mentor', messages, compiled_note, '[]', created_at, updated_at
          FROM ai_conversations
        `);
        // Swap tables
        this.database.exec('DROP TABLE ai_conversations');
        this.database.exec('ALTER TABLE ai_conversations_new RENAME TO ai_conversations');
        this.database.exec('COMMIT');
      } catch (migErr) {
        try { this.database.exec('ROLLBACK'); } catch { /* ignore */ }
        console.error('Failed to migrate ai_conversations table:', migErr);
      }
    }
  }

  // SM-2 algorithm: quality 0=forgot, 3=fuzzy, 5=remembered
  private sm2(ef: number, interval: number, repetitions: number, quality: number): { ef: number; interval: number; repetitions: number } {
    let newEf = ef + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02));
    if (newEf < 1.3) newEf = 1.3;

    let newInterval: number;
    let newRepetitions: number;

    if (quality < 3) {
      // Failed — re-review today
      newInterval = 0;
      newRepetitions = 0;
    } else {
      if (repetitions === 0) {
        newInterval = 1;
      } else if (repetitions === 1) {
        newInterval = 3;
      } else {
        newInterval = Math.round(interval * ef);
      }
      newRepetitions = repetitions + 1;
    }

    return { ef: newEf, interval: newInterval, repetitions: newRepetitions };
  }

  private backfillReviewSchedule(): void {
    const now = new Date().toISOString();
    this.database.exec(`
      INSERT OR IGNORE INTO review_schedule (vocab_id, easiness_factor, interval, repetitions, next_review_date, status, created_at)
      SELECT id, 2.5, 0, 0, date('now'), 'active', '${now}'
      FROM vocab_entries
    `);
  }

  ensureVocabInSchedule(vocabId: string): void {
    this.ensureScheduleStatement.run(vocabId, new Date().toISOString());
  }

  getDueVocab(limit: number): { words: ReviewDueWord[]; total: number } {
    const rows = this.selectDueVocabStatement.all(limit) as Record<string, unknown>[];
    const countRow = this.countDueStatement.get() as { count: number };
    const words = rows.map(mapReviewDueWordRow);
    return { words, total: countRow.count };
  }

  submitReview(results: ReviewResult[]): { todayDone: number; todayTotal: number; streak: number } {
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    for (const result of results) {
      const scheduleRow = this.selectScheduleByVocabIdStatement.get(result.vocabId) as Record<string, unknown> | undefined;
      if (!scheduleRow) continue;

      const ef = Number(scheduleRow.easiness_factor);
      const interval = Number(scheduleRow.interval);
      const repetitions = Number(scheduleRow.repetitions);

      const next = this.sm2(ef, interval, repetitions, result.quality);
      const nextReviewDate = new Date();
      nextReviewDate.setDate(nextReviewDate.getDate() + next.interval);
      const nextDateStr = nextReviewDate.toISOString().slice(0, 10);
      const createdAt = scheduleRow.created_at ? String(scheduleRow.created_at) : now;

      this.upsertScheduleStatement.run(
        result.vocabId, next.ef, next.interval, next.repetitions,
        nextDateStr, now, result.quality, 'active', createdAt
      );

      this.insertReviewLogStatement.run(
        result.vocabId, now, result.quality, interval, next.interval, next.ef
      );
    }

    const todayDoneRow = this.countTodayReviewedStatement.get() as { count: number };
    const totalDueRow = this.countDueStatement.get() as { count: number };
    const streak = this.calculateStreak(today);

    return {
      todayDone: todayDoneRow.count,
      todayTotal: todayDoneRow.count + totalDueRow.count,
      streak,
    };
  }

  private calculateStreak(today: string): number {
    const row = this.getStreakStatement.get() as { value: string } | undefined;
    const data = row ? JSON.parse(row.value) as { lastDate: string; streak: number } : { lastDate: '', streak: 0 };

    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().slice(0, 10);

    if (data.lastDate === today) return data.streak;

    if (data.lastDate === yesterdayStr) {
      const newStreak = data.streak + 1;
      this.setStreakStatement.run('review_streak_data', JSON.stringify({ lastDate: today, streak: newStreak }));
      return newStreak;
    }

    // Streak broken or first time
    const newStreak = 1;
    this.setStreakStatement.run('review_streak_data', JSON.stringify({ lastDate: today, streak: newStreak }));
    return newStreak;
  }

  getReviewStats(): ReviewStats {
    const todayDoneRow = this.countTodayReviewedStatement.get() as { count: number };
    const totalDueRow = this.countDueStatement.get() as { count: number };
    const totalRow = this.totalReviewedStatement.get() as { count: number };

    const today = new Date().toISOString().slice(0, 10);
    const streakRow = this.getStreakStatement.get() as { value: string } | undefined;
    let streak = 0;
    if (streakRow) {
      const data = JSON.parse(streakRow.value) as { lastDate: string; streak: number };
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = yesterday.toISOString().slice(0, 10);
      if (data.lastDate === today || data.lastDate === yesterdayStr) {
        streak = data.streak;
      }
    }

    const todayDone = todayDoneRow.count;
    const todayDue = totalDueRow.count;

    return {
      todayDue,
      todayDone,
      todayRemaining: todayDue,
      streak,
      totalReviewed: totalRow.count,
    };
  }

  toggleVocabPause(vocabId: string): { status: string } {
    this.togglePauseStatement.run(vocabId);
    const row = this.getScheduleStatusStatement.get(vocabId) as { status: string };
    return { status: row.status };
  }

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
    const rows = this.selectConversationsByBookStatement.all(bookId) as Record<string, unknown>[];
    return rows.length > 0 ? mapConversationRow(rows[0]) : null;
  }

  getConversationsForBook(bookId: string): AiConversation[] {
    const rows = this.selectConversationsByBookStatement.all(bookId) as Record<string, unknown>[];
    return rows.map(mapConversationRow);
  }

  getConversationById(id: string): AiConversation | null {
    const row = this.selectConversationByIdStatement.get(id) as Record<string, unknown> | undefined;
    return row ? mapConversationRow(row) : null;
  }

  createConversation(conversation: AiConversation): void {
    this.upsertConversationStatement.run(
      conversation.id, conversation.bookId,
      conversation.title ?? null,
      conversation.personality,
      JSON.stringify(conversation.messages),
      conversation.compiledNote ?? null,
      JSON.stringify(conversation.selectedNoteIds),
      conversation.createdAt, conversation.updatedAt
    );
  }

  upsertConversation(conversation: AiConversation): void {
    this.upsertConversationStatement.run(
      conversation.id, conversation.bookId,
      conversation.title ?? null,
      conversation.personality,
      JSON.stringify(conversation.messages),
      conversation.compiledNote ?? null,
      JSON.stringify(conversation.selectedNoteIds),
      conversation.createdAt, conversation.updatedAt
    );
  }

  deleteConversation(id: string): void {
    this.deleteConversationStatement.run(id);
  }

  updateConversationMeta(id: string, updates: Partial<Pick<AiConversation, 'title' | 'personality' | 'selectedNoteIds'>>): void {
    const conv = this.getConversationById(id);
    if (!conv) return;
    if (updates.title !== undefined) conv.title = updates.title;
    if (updates.personality !== undefined) conv.personality = updates.personality;
    if (updates.selectedNoteIds !== undefined) conv.selectedNoteIds = updates.selectedNoteIds;
    conv.updatedAt = new Date().toISOString();
    this.upsertConversation(conv);
  }

  deleteReviewDataForVocab(vocabId: string): void {
    this.deleteReviewLogStatement.run(vocabId);
    this.deleteScheduleStatement.run(vocabId);
  }

  deleteVocabEntry(vocabId: string): void {
    this.deleteReviewLogStatement.run(vocabId);
    this.deleteScheduleStatement.run(vocabId);
    this.deleteVocabStatement.run(vocabId);
  }

  getDatabasePath(): string {
    return this.database.constructor.name;
  }

  close(): void {
    try {
      this.database.exec('PRAGMA optimize');
      this.database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // Best-effort cleanup, ignore errors during shutdown
    }
    this.database.close();
  }

  private readPersistedAppStateSync(): PersistedAppState {
    const books = this.selectBooksStatement.all().map((row) => mapBookRow(row as Record<string, unknown>));
    const vocab = this.selectVocabStatement.all().map((row) => mapVocabRow(row as Record<string, unknown>));
    return { books, vocab };
  }

  async readPersistedAppState(): Promise<PersistedAppState> {
    return withRetry(() => this.readPersistedAppStateSync());
  }

  async replacePersistedAppState(nextState: PersistedAppState): Promise<PersistedAppState> {
    return withRetry(() => {
      this.database.exec('BEGIN IMMEDIATE');
      try {
        const existingBookRows = this.database.prepare('SELECT id FROM books').all() as { id: string }[];
        const existingVocabRows = this.database.prepare('SELECT id FROM vocab_entries').all() as { id: string }[];

        const nextBookIds = new Set(nextState.books.map((book) => book.id));
        const nextVocabIds = new Set(nextState.vocab.map((entry) => entry.id));

        for (const { id } of existingVocabRows) {
          if (!nextVocabIds.has(id)) {
            this.deleteVocabGraph(id);
          }
        }

        for (const { id } of existingBookRows) {
          if (!nextBookIds.has(id)) {
            this.deleteBookGraph(id);
          }
        }

        for (const book of nextState.books) this.upsertBook(book);
        for (const entry of nextState.vocab) this.upsertVocabEntry(entry);
        this.database.exec('COMMIT');
      } catch (error) {
        try { this.database.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw error;
      }
      return this.readPersistedAppStateSync();
    });
  }

  async mergePersistedAppState(nextState: PersistedAppState): Promise<PersistedAppState> {
    return withRetry(() => {
      this.database.exec('BEGIN IMMEDIATE');
      try {
        for (const book of nextState.books) {
          const currentRow = this.selectBookByIdStatement.get(book.id) as Record<string, unknown> | undefined;
          const currentBook = currentRow ? mapBookRow(currentRow) : null;
          if (!currentBook || isIncomingNewer(currentBook.updatedAt, book.updatedAt)) {
            this.upsertBook(book);
          }
        }
        for (const entry of nextState.vocab) {
          const currentRow = this.selectVocabByIdStatement.get(entry.id) as Record<string, unknown> | undefined;
          const currentEntry = currentRow ? mapVocabRow(currentRow) : null;
          if (!currentEntry || isIncomingNewer(currentEntry.savedAt, entry.savedAt)) {
            this.upsertVocabEntry(entry);
          }
        }
        this.database.exec('COMMIT');
      } catch (error) {
        try { this.database.exec('ROLLBACK'); } catch { /* already rolled back */ }
        throw error;
      }
      return this.readPersistedAppStateSync();
    });
  }

  async persistImportedBook(book: Book): Promise<void> {
    return withRetry(() => { this.upsertBook(book); });
  }

  getBookByIdSync(bookId: string): Book | null {
    const row = this.selectBookByIdStatement.get(bookId) as Record<string, unknown> | undefined;
    return row ? mapBookRow(row) : null;
  }

  async getBookById(bookId: string): Promise<Book | null> {
    return withRetry(() => this.getBookByIdSync(bookId));
  }

  getSetting(key: string): string | null {
    const row = this.getSettingStatement.get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.setSettingStatement.run(key, value);
  }

  getTranslationsForBook(bookId?: string): TranslatedSentence[] {
    if (bookId) {
      const rows = this.getTranslationsByBookStatement.all(bookId) as Record<string, unknown>[];
      return rows.map(mapTranslationRow);
    }
    const rows = this.getAllTranslationsStatement.all() as Record<string, unknown>[];
    return rows.map(mapTranslationRow);
  }

  upsertTranslation(entry: TranslatedSentence): void {
    this.upsertTranslationStatement.run(entry.id, entry.bookId, entry.pageNumber, entry.text, entry.translation, entry.savedAt);
  }

  deleteTranslation(id: string): void {
    this.deleteTranslationStatement.run(id);
  }

  deletePersistedBook(bookId: string): void {
    this.database.exec('BEGIN');
    try {
      this.deleteBookGraph(bookId);
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  private upsertBook(book: Book): void {
    this.upsertBookStatement.run(...serializeBook(book));
  }

  private upsertVocabEntry(entry: VocabEntry): void {
    this.upsertVocabStatement.run(...serializeVocab(entry));
    this.ensureVocabInSchedule(entry.id);
  }

  private deleteBookGraph(bookId: string): void {
    const vocabRows = this.database.prepare('SELECT id FROM vocab_entries WHERE book_id = ?').all(bookId) as { id: string }[];
    for (const row of vocabRows) {
      this.deleteReviewLogStatement.run(row.id);
      this.deleteScheduleStatement.run(row.id);
    }
    this.deleteVocabByBookStatement.run(bookId);
    this.deleteTranslationsByBookStatement.run(bookId);
    this.deleteNotesByBookStatement.run(bookId);
    this.deleteConversationsByBookStatement.run(bookId);
    this.deleteBookStatement.run(bookId);
  }

  private deleteVocabGraph(vocabId: string): void {
    this.deleteReviewLogStatement.run(vocabId);
    this.deleteScheduleStatement.run(vocabId);
    this.deleteVocabStatement.run(vocabId);
  }
}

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

function mapBookRow(row: Record<string, unknown>): Book {
  return {
    id: String(row.id),
    title: repairMojibake(String(row.title)),
    author: String(row.author),
    language: row.language === 'FR' || row.language === 'ZH' || row.language === 'auto' ? row.language : 'EN',
    totalPages: Number(row.total_pages),
    currentPage: Number(row.current_page),
    status: row.status === 'finished' || row.status === 'paused' ? row.status : 'reading',
    coverColor: String(row.cover_color),
    sourceType: row.source_type === 'imported' ? 'imported' : row.source_type === 'manual' ? 'manual' : undefined,
    contentType: row.content_type === 'PDF' || row.content_type === 'EPUB' || row.content_type === 'AUDIO' || row.content_type === 'VIDEO' || row.content_type === 'TEXT' ? row.content_type as Book['contentType'] : undefined,
    collection: row.collection ? String(row.collection) : undefined,
    sourceFileName: row.source_file_name ? String(row.source_file_name) : undefined,
    sourceUrl: row.source_url ? String(row.source_url) : undefined,
    importStatus: row.import_status === 'ready' || row.import_status === 'failed' || row.import_status === 'processing' ? row.import_status as Book['importStatus'] : undefined,
    importError: row.import_error ? String(row.import_error) : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapVocabRow(row: Record<string, unknown>): VocabEntry {
  return {
    id: String(row.id),
    word: String(row.word),
    language: row.language === 'FR' || row.language === 'ZH' || row.language === 'auto' ? row.language : 'EN',
    definition: String(row.definition),
    details: row.details ? String(row.details) : undefined,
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

function mapReviewDueWordRow(row: Record<string, unknown>): ReviewDueWord {
  return {
    ...mapVocabRow(row),
    ef: Number(row.easiness_factor),
    interval: Number(row.interval),
    repetitions: Number(row.repetitions),
  };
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
  const parseJsonArray = (val: unknown): string[] => {
    if (typeof val === 'string') {
      try { const parsed = JSON.parse(val); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
    }
    return [];
  };
  return {
    id: String(row.id),
    bookId: String(row.book_id),
    title: row.title ? String(row.title) : undefined,
    personality: (row.personality as CoachPersonality) || 'mentor',
    messages: typeof row.messages === 'string' ? JSON.parse(row.messages) : [],
    compiledNote: row.compiled_note ? String(row.compiled_note) : undefined,
    selectedNoteIds: parseJsonArray(row.selected_note_ids),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function serializeBook(book: Book) {
  return [
    book.id, book.title, book.author, book.language, book.totalPages, book.currentPage,
    book.status, book.coverColor, book.sourceType ?? null, book.contentType ?? null,
    book.collection ?? null,
    book.sourceFileName ?? null, book.sourceUrl ?? null,
    book.importStatus ?? null, book.importError ?? null,
    book.createdAt, book.updatedAt,
  ] as const;
}

function serializeVocab(entry: VocabEntry) {
  return [
    entry.id, entry.word, entry.language, entry.definition, entry.details ?? null,
    entry.example, entry.exampleTranslation, entry.userNote, entry.bookId, entry.bookTitle,
    entry.pageNumber ?? null, entry.context ?? null, entry.lookupSource ?? null,
    entry.matchedTerm ?? null, entry.originalWord ?? null, entry.savedAt,
  ] as const;
}

function getComparableTimestamp(value: string | undefined) {
  const timestamp = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

function isIncomingNewer(existingTimestamp: string | undefined, incomingTimestamp: string | undefined) {
  return getComparableTimestamp(incomingTimestamp) >= getComparableTimestamp(existingTimestamp);
}

// Backward-compatible default instance (lazy to avoid mkdir at import time)
let _defaultDb: AppStateDatabase | null = null;
function getDefaultDb(): AppStateDatabase {
  if (!_defaultDb) {
    const root = path.join(process.cwd(), 'storage');
    _defaultDb = new AppStateDatabase(path.join(root, 'lexiread.sqlite'));
  }
  return _defaultDb;
}

export const readPersistedAppState = () => getDefaultDb().readPersistedAppState();
export const replacePersistedAppState = (nextState: PersistedAppState) => getDefaultDb().replacePersistedAppState(nextState);
export const mergePersistedAppState = (nextState: PersistedAppState) => getDefaultDb().mergePersistedAppState(nextState);
export const persistImportedBook = (book: Book) => getDefaultDb().persistImportedBook(book);
export const getBookById = (bookId: string) => getDefaultDb().getBookById(bookId);
export const getSetting = (key: string) => getDefaultDb().getSetting(key);
export const setSetting = (key: string, value: string) => getDefaultDb().setSetting(key, value);
export const getTranslationsForBook = (bookId?: string) => getDefaultDb().getTranslationsForBook(bookId);
export const upsertTranslation = (entry: TranslatedSentence) => getDefaultDb().upsertTranslation(entry);
export const deleteTranslation = (id: string) => getDefaultDb().deleteTranslation(id);
export const deletePersistedBook = (bookId: string) => getDefaultDb().deletePersistedBook(bookId);
export const getDatabasePath = () => {
  const root = path.join(process.cwd(), 'storage');
  return path.join(root, 'lexiread.sqlite');
};

// Review exports
export const ensureVocabInSchedule = (vocabId: string) => getDefaultDb().ensureVocabInSchedule(vocabId);
export const getDueVocab = (limit: number) => getDefaultDb().getDueVocab(limit);
export const submitReview = (results: ReviewResult[]) => getDefaultDb().submitReview(results);
export const getReviewStats = () => getDefaultDb().getReviewStats();
export const toggleVocabPause = (vocabId: string) => getDefaultDb().toggleVocabPause(vocabId);
export const deleteReviewDataForVocab = (vocabId: string) => getDefaultDb().deleteReviewDataForVocab(vocabId);
export const deleteVocabEntry = (vocabId: string) => getDefaultDb().deleteVocabEntry(vocabId);
export const getNotesForBook = (bookId: string) => getDefaultDb().getNotesForBook(bookId);
export const upsertNote = (note: ReadingNote) => getDefaultDb().upsertNote(note);
export const deleteNote = (noteId: string) => getDefaultDb().deleteNote(noteId);
export const getConversationForBook = (bookId: string) => getDefaultDb().getConversationForBook(bookId);
export const getConversationsForBook = (bookId: string) => getDefaultDb().getConversationsForBook(bookId);
export const getConversationById = (id: string) => getDefaultDb().getConversationById(id);
export const createConversation = (conversation: AiConversation) => getDefaultDb().createConversation(conversation);
export const upsertConversation = (conversation: AiConversation) => getDefaultDb().upsertConversation(conversation);
export const deleteConversation = (id: string) => getDefaultDb().deleteConversation(id);
export const updateConversationMeta = (id: string, updates: Partial<Pick<AiConversation, 'title' | 'personality' | 'selectedNoteIds'>>) => getDefaultDb().updateConversationMeta(id, updates);
