import React, { createContext, useContext, useReducer, useEffect, useState, ReactNode } from 'react';
import { Book, VocabEntry, AppStats, ReviewStats } from '../types';
import { storage } from '../utils/storage';

interface AppState {
  books: Book[];
  vocab: VocabEntry[];
}

type Action =
  | { type: 'SET_BOOKS'; payload: Book[] }
  | { type: 'SET_VOCAB'; payload: VocabEntry[] }
  | { type: 'ADD_BOOK'; payload: Book }
  | { type: 'UPDATE_BOOK'; payload: Book }
  | { type: 'ADD_VOCAB'; payload: VocabEntry }
  | { type: 'DELETE_VOCAB'; payload: string }
  | { type: 'SET_REVIEW_STATS'; payload: ReviewStats };

const AppContext = createContext<{
  state: AppState;
  dispatch: React.Dispatch<Action>;
  getStats: () => AppStats;
  reviewStats: ReviewStats | null;
  refreshReviewStats: () => Promise<void>;
} | undefined>(undefined);

const appReducer = (state: AppState, action: Action): AppState => {
  switch (action.type) {
    case 'SET_BOOKS':
      return { ...state, books: action.payload };
    case 'SET_VOCAB':
      return { ...state, vocab: action.payload };
    case 'ADD_BOOK':
      return { ...state, books: [action.payload, ...state.books] };
    case 'UPDATE_BOOK':
      return {
        ...state,
        books: state.books.map(b => b.id === action.payload.id ? action.payload : b)
      };
    case 'ADD_VOCAB':
      return { ...state, vocab: [action.payload, ...state.vocab] };
    case 'DELETE_VOCAB':
      return { ...state, vocab: state.vocab.filter(v => v.id !== action.payload) };
    case 'SET_REVIEW_STATS':
      return state; // reviewStats is managed separately, this action is a no-op at reducer level
    default:
      return state;
  }
};

export const AppProvider = ({ children }: { children: ReactNode }) => {
  const [state, dispatch] = useReducer(appReducer, {
    books: [],
    vocab: []
  });
  const [hasHydrated, setHasHydrated] = useState(false);
  const [reviewStats, setReviewStats] = useState<ReviewStats | null>(null);

  const refreshReviewStats = async () => {
    try {
      const res = await fetch('/api/review/stats');
      if (res.ok) {
        const stats = await res.json() as ReviewStats;
        setReviewStats(stats);
      }
    } catch {
      // Silently fail — review stats are non-critical
    }
  };

  useEffect(() => {
    let cancelled = false;

    async function hydrateState() {
      const localBooks = storage.getBooks();
      const localVocab = storage.getVocab();
      const hasLocalData = localBooks.length > 0 || localVocab.length > 0;

      try {
        const stateResponse = await fetch('/api/state');
        const persistedState = await stateResponse.json();
        if (!stateResponse.ok) {
          throw new Error(persistedState.error || 'Failed to load persisted app state.');
        }

        const serverHasData = (persistedState.books as Book[] | undefined)?.length || (persistedState.vocab as VocabEntry[] | undefined)?.length;
        const shouldMigrateLocalData = hasLocalData && (!storage.hasCompletedSqliteMigration() || !serverHasData);

        const payload = shouldMigrateLocalData
          ? await fetch('/api/state/migrate', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ books: localBooks, vocab: localVocab }),
            }).then(async (response) => {
              const body = await response.json();
              if (!response.ok) {
                throw new Error(body.error || 'Failed to migrate local data into SQLite.');
              }
              return body;
            })
          : persistedState;

        if (cancelled) {
          return;
        }

        dispatch({ type: 'SET_BOOKS', payload: payload.books as Book[] });
        dispatch({ type: 'SET_VOCAB', payload: payload.vocab as VocabEntry[] });

        if (shouldMigrateLocalData) {
          storage.markSqliteMigrationComplete();
        }
      } catch (error) {
        console.error('Failed to hydrate app state from SQLite, falling back to local storage.', error);

        if (cancelled) {
          return;
        }

        dispatch({ type: 'SET_BOOKS', payload: localBooks });
        dispatch({ type: 'SET_VOCAB', payload: localVocab });
      } finally {
        if (!cancelled) {
          setHasHydrated(true);
        }
      }
    }

    void hydrateState();
    void refreshReviewStats();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hasHydrated) {
      return;
    }

    storage.saveBooks(state.books);
    storage.saveVocab(state.vocab);

    const timeoutId = window.setTimeout(() => {
      void fetch('/api/state', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ books: state.books, vocab: state.vocab }),
      }).then((response) => {
        if (!response.ok) {
          throw new Error('Failed to sync app state to SQLite.');
        }
      }).catch((error) => {
        console.error('Failed to sync app state to SQLite.', error);
      });
    }, 250);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [hasHydrated, state.books, state.vocab]);

  const getStats = (): AppStats => {
    return {
      totalBooksFinished: state.books.filter(b => b.status === 'finished').length,
      totalWordsLearned: state.vocab.length,
      currentlyReading: state.books.filter(b => b.status === 'reading')
    };
  };

  return (
    <AppContext.Provider value={{ state, dispatch, getStats, reviewStats, refreshReviewStats }}>
      {children}
    </AppContext.Provider>
  );
};

export const useApp = () => {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
};
