/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type SupportedLanguage = 'EN' | 'FR' | 'ZH' | 'auto';

export const COVER_COLORS = ['#D4A373', '#A3B18A', '#FAEDCD', '#CCD5AE', '#E9EDC9', '#FEFAE0'] as const;

export function pickCoverColor(): string {
  return COVER_COLORS[Math.floor(Math.random() * COVER_COLORS.length)];
}

export function languageBadgeClass(language: SupportedLanguage): string {
  if (language === 'EN') return 'bg-en';
  if (language === 'FR') return 'bg-fr';
  return 'bg-zh';
}

export function languageDisplayName(language: SupportedLanguage): string {
  if (language === 'EN') return 'English';
  if (language === 'FR') return 'French';
  if (language === 'ZH') return 'Chinese';
  return 'Auto';
}

export interface Book {
  id: string;
  title: string;
  author: string;
  language: 'EN' | 'FR' | 'ZH' | 'auto';
  totalPages: number;
  currentPage: number;
  status: 'reading' | 'finished' | 'paused';
  coverColor: string;
  sourceType?: 'manual' | 'imported';
  contentType?: 'PDF' | 'EPUB' | 'AUDIO' | 'VIDEO';
  collection?: string;
  sourceFileName?: string;
  sourceUrl?: string;
  importStatus?: 'ready' | 'failed' | 'processing';
  importError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface JumpTarget {
  word: string;
  pageNumber?: number;
  originalWord?: string;
  matchedTerm?: string;
}

export interface VocabEntry {
  id: string;
  word: string;
  language: 'EN' | 'FR' | 'ZH' | 'auto';
  definition: string;
  details?: string;
  example: string;
  exampleTranslation: string;
  userNote: string;
  bookId: string;
  bookTitle: string;
  pageNumber?: number;
  context?: string;
  lookupSource?: 'dictionary' | 'ai';
  matchedTerm?: string;
  originalWord?: string;
  savedAt: string;
}

export interface WordTimestamp {
  text: string;
  startMs: number;
  endMs: number;
}

export interface PageSegment {
  text: string;
  startMs: number;
  endMs: number;
}

export interface ReaderPage {
  pageNumber: number;
  label: string;
  text: string;
  startOffset: number;
  endOffset: number;
  words?: WordTimestamp[];
  segments?: PageSegment[];
}

export interface ReaderTocEntry {
  id: string;
  label: string;
  level: number;
  href?: string;
  pageNumber: number;
}

export interface ReaderBookmark {
  id: string;
  pageNumber: number;
  label: string;
  preview: string;
  createdAt: string;
}

export interface ParsedBookContent {
  id: string;
  title: string;
  author: string;
  language: 'EN' | 'FR' | 'ZH' | 'auto';
  contentType: 'PDF' | 'EPUB' | 'AUDIO' | 'VIDEO';
  sourceFileName: string;
  pages: ReaderPage[];
  toc?: ReaderTocEntry[];
  bookmarks?: ReaderBookmark[];
  extractedAt: string;
  audioUrl?: string;
  durationMs?: number;
  sourceUrl?: string;
}

export interface LookupResult {
  word: string;
  definition: string;
  example: string;
  example_translation: string;
  source: 'dictionary' | 'ai';
  details?: string;
  matchedTerm?: string;
  dictionaryId?: string;
}

export interface DictionaryMeta {
  id: string;
  name: string;
  language: 'EN' | 'FR' | 'ZH' | 'auto';
}

export const BUILTIN_DICTIONARIES: DictionaryMeta[] = [
  { id: 'xin-fahan', name: '新法汉', language: 'FR' },
  { id: 'lerobert-dixel', name: 'Le Robert DixEL', language: 'FR' },
  { id: 'yinghan-dacidian', name: '英汉大词典（第2版）', language: 'EN' },
];

export interface AppStats {
  totalBooksFinished: number;
  totalWordsLearned: number;
  currentlyReading: Book[];
}

export interface ReviewStats {
  todayDue: number;
  todayDone: number;
  todayRemaining: number;
  streak: number;
  totalReviewed: number;
}

export interface ReviewDueWord extends VocabEntry {
  ef: number;
  interval: number;
  repetitions: number;
}

export interface ReviewResult {
  vocabId: string;
  quality: 0 | 3 | 5;
}

export interface TranslationResult {
  translation: string;
}

export interface TranslatedSentence {
  id: string;
  bookId: string;
  pageNumber: number;
  text: string;
  translation: string;
  savedAt: string;
}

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
