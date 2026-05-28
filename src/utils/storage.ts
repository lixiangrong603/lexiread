import { Book, VocabEntry } from '../types';

const BOOKS_KEY = 'lexiread_books';
const VOCAB_KEY = 'lexiread_vocab';
const SQLITE_MIGRATION_KEY = 'lexiread_sqlite_migrated';

function readStoredArray<T>(key: string): T[] {
  try {
    const data = localStorage.getItem(key);
    if (!data) {
      return [];
    }

    const parsed = JSON.parse(data);
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch (error) {
    console.error(`Failed to parse local storage key "${key}".`, error);
    return [];
  }
}

export const storage = {
  getBooks: (): Book[] => {
    return readStoredArray<Book>(BOOKS_KEY);
  },
  
  saveBooks: (books: Book[]) => {
    localStorage.setItem(BOOKS_KEY, JSON.stringify(books));
  },

  getVocab: (): VocabEntry[] => {
    return readStoredArray<VocabEntry>(VOCAB_KEY);
  },

  saveVocab: (vocab: VocabEntry[]) => {
    localStorage.setItem(VOCAB_KEY, JSON.stringify(vocab));
  },

  hasCompletedSqliteMigration: () => localStorage.getItem(SQLITE_MIGRATION_KEY) === '1',

  markSqliteMigrationComplete: () => {
    localStorage.setItem(SQLITE_MIGRATION_KEY, '1');
  },
};
