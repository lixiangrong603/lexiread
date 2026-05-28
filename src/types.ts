/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const COVER_COLORS = ['#D4A373', '#A3B18A', '#FAEDCD', '#CCD5AE', '#E9EDC9', '#FEFAE0'] as const;

export function pickCoverColor(): string {
  return COVER_COLORS[Math.floor(Math.random() * COVER_COLORS.length)];
}

export interface Book {
  id: string;
  title: string;
  author: string;
  language: 'EN' | 'FR';
  totalPages: number;
  currentPage: number;
  status: 'reading' | 'finished' | 'paused';
  coverColor: string;
  sourceType?: 'manual' | 'imported';
  contentType?: 'PDF' | 'EPUB';
  sourceFileName?: string;
  importStatus?: 'ready' | 'failed';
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
  language: 'EN' | 'FR';
  definition: string;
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

export interface ReaderPage {
  pageNumber: number;
  label: string;
  text: string;
  startOffset: number;
  endOffset: number;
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
  language: 'EN' | 'FR';
  contentType: 'PDF' | 'EPUB';
  sourceFileName: string;
  pages: ReaderPage[];
  toc?: ReaderTocEntry[];
  bookmarks?: ReaderBookmark[];
  extractedAt: string;
}

export interface LookupResult {
  word: string;
  definition: string;
  example: string;
  example_translation: string;
  source: 'dictionary' | 'ai';
  details?: string;
  matchedTerm?: string;
}

export interface AppStats {
  totalBooksFinished: number;
  totalWordsLearned: number;
  currentlyReading: Book[];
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
