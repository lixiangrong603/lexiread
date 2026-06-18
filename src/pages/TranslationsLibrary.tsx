import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Search, Filter, BookIcon, Trash2, ExternalLink, Languages } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { PageWrapper } from '../components/layout/PageWrapper';
import { useApp } from '../context/AppContext';
import type { TranslatedSentence } from '../types';
import { useLanguage } from '../context/LanguageContext';

export default function TranslationsLibrary() {
  const { state } = useApp();
  const { t } = useLanguage();
  const [translations, setTranslations] = useState<TranslatedSentence[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBookId, setSelectedBookId] = useState<string>('all');
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let cancelled = false;

    async function loadTranslations() {
      setIsLoading(true);
      setLoadError('');

      try {
        const response = await fetch('/api/translations');
        const payload = await response.json() as TranslatedSentence[] & { error?: string };
        if (!response.ok) {
          throw new Error(payload.error || 'Failed to load translations.');
        }

        if (!cancelled) {
          setTranslations(Array.isArray(payload) ? payload : []);
        }
      } catch (error) {
        if (!cancelled) {
          setTranslations([]);
          setLoadError(error instanceof Error ? error.message : 'Failed to load translations.');
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadTranslations();

    return () => {
      cancelled = true;
    };
  }, []);

  const bookLookup = useMemo(() => new Map(state.books.map((book) => [book.id, book])), [state.books]);

  const filteredTranslations = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();

    return translations.filter((entry) => {
      const sourceBook = bookLookup.get(entry.bookId);
      const sourceTitle = sourceBook?.title ?? '';
      const matchesSearch = normalizedQuery.length === 0
        || entry.text.toLowerCase().includes(normalizedQuery)
        || entry.translation.toLowerCase().includes(normalizedQuery)
        || sourceTitle.toLowerCase().includes(normalizedQuery);
      const matchesBook = selectedBookId === 'all' || entry.bookId === selectedBookId;

      return matchesSearch && matchesBook;
    });
  }, [bookLookup, searchQuery, selectedBookId, translations]);

  const handleDeleteTranslation = async (translationId: string) => {
    const previousEntries = translations;
    setTranslations((current) => current.filter((entry) => entry.id !== translationId));

    try {
      const response = await fetch(`/api/translations/${translationId}`, { method: 'DELETE' });
      if (!response.ok) {
        throw new Error('Failed to delete translation.');
      }
    } catch {
      setTranslations(previousEntries);
    }
  };

  const showEmptyState = !isLoading && filteredTranslations.length === 0;

  return (
    <PageWrapper title={t('translib.title')} subtitle={t('translib.subtitle')}>
      <div className="bg-surface rounded-3xl border border-border p-6 mb-12 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center gap-6">
          <div className="relative flex-1">
            <Search className="absolute left-5 top-1/2 -translate-y-1/2 text-text-muted" size={18} />
            <input
              type="text"
              placeholder={t('translib.searchPlaceholder')}
              className="w-full pl-14 pr-6 py-4 bg-bg border border-border rounded-2xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium text-sm"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-3 px-5 py-4 bg-bg border border-border rounded-2xl">
              <Filter size={18} className="text-accent" />
              <select
                className="bg-transparent focus:outline-none text-xs font-bold text-text-primary uppercase tracking-widest cursor-pointer"
                value={selectedBookId}
                onChange={(event) => setSelectedBookId(event.target.value)}
              >
                <option value="all">{t('translib.everySource')}</option>
                {state.books.map((book) => (
                  <option key={book.id} value={book.id}>{book.title}</option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      {loadError ? (
        <div className="mb-6 rounded-2xl border border-red-500/20 bg-red-500/5 px-4 py-3 text-sm text-red-500">
          {loadError}
        </div>
      ) : null}

      {filteredTranslations.length > 0 ? (
        <div className="bg-surface rounded-3xl border border-border shadow-sm overflow-hidden">
          <div className="hidden lg:grid grid-cols-[8rem_1.35fr_1fr_10rem_7rem] gap-4 px-6 py-3 border-b border-border bg-bg/60">
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">{t('translib.page')}</span>
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">{t('translib.originalText')}</span>
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">{t('translib.translation')}</span>
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">{t('translib.source')}</span>
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted text-right">{t('translib.actions')}</span>
          </div>

          <AnimatePresence initial={false} mode="popLayout">
            {filteredTranslations.map((entry) => {
              const sourceBook = bookLookup.get(entry.bookId);

              return (
                <motion.div
                  key={entry.id}
                  layout
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  className="group border-b border-border/70 last:border-b-0 px-4 py-4 lg:px-6 lg:py-3 hover:bg-bg/40 transition-colors"
                >
                  <div className="flex flex-col gap-3 lg:grid lg:grid-cols-[8rem_1.35fr_1fr_10rem_7rem] lg:gap-4 lg:items-center">
                    <div className="flex items-center gap-2 lg:flex-col lg:items-start lg:gap-1">
                      <span className="inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-accent-light text-accent">
                        Page {entry.pageNumber}
                      </span>
                      <span className="text-[10px] font-bold text-text-muted lg:hidden">{new Date(entry.savedAt).toLocaleDateString()}</span>
                    </div>

                    <div className="min-w-0">
                      <p className="text-sm lg:text-[15px] font-serif italic text-text-primary leading-relaxed line-clamp-3">&quot;{entry.text}&quot;</p>
                    </div>

                    <div className="min-w-0">
                      <p className="text-sm lg:text-[13px] text-accent font-medium leading-relaxed line-clamp-3">{entry.translation}</p>
                    </div>

                    <div className="flex items-center gap-2 min-w-0">
                      <BookIcon size={13} className="text-accent flex-shrink-0" />
                      <span className="text-[11px] font-semibold text-text-secondary truncate" title={sourceBook?.title ?? t('translib.unknownSource')}>
                        {sourceBook?.title ?? t('translib.unknownSource')}
                      </span>
                    </div>

                    <div className="flex items-center justify-between lg:justify-end gap-1">
                      <span className="hidden lg:inline text-[10px] text-text-muted font-bold mr-2 whitespace-nowrap">
                        {new Date(entry.savedAt).toLocaleDateString()}
                      </span>
                      {sourceBook ? (
                        <Link to={`/books/${entry.bookId}`} className="p-1.5 text-text-muted hover:text-accent rounded-lg hover:bg-bg transition-colors" title={t('translib.openSourceBook')}>
                          <ExternalLink size={15} />
                        </Link>
                      ) : (
                        <span className="p-1.5 text-text-muted/40 rounded-lg" title={t('translib.sourceUnavailable')}>
                          <ExternalLink size={15} />
                        </span>
                      )}
                      <button
                        onClick={() => void handleDeleteTranslation(entry.id)}
                        className="p-1.5 text-text-muted hover:text-red-500 rounded-lg hover:bg-red-500/10 transition-colors"
                        title={t('translib.delete')}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </div>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      ) : null}

      {showEmptyState ? (
        <div className="bg-surface border border-dashed border-border p-20 rounded-3xl flex flex-col items-center justify-center text-center">
          <div className="w-20 h-20 bg-bg rounded-full flex items-center justify-center text-text-muted mb-6">
            <Languages size={40} />
          </div>
          <h3 className="text-xl font-serif font-medium text-text-primary mb-2">{t('translib.noTranslations')}</h3>
          <p className="text-text-secondary">
            {searchQuery || selectedBookId !== 'all'
              ? t('translib.adjustFilters')
              : t('translib.saveWhileReading')}
          </p>
        </div>
      ) : null}

      {isLoading ? (
        <div className="bg-surface border border-dashed border-border p-20 rounded-3xl flex flex-col items-center justify-center text-center">
          <div className="w-20 h-20 bg-bg rounded-full flex items-center justify-center text-text-muted mb-6">
            <Languages size={40} />
          </div>
          <h3 className="text-xl font-serif font-medium text-text-primary mb-2">{t('translib.loading')}</h3>
          <p className="text-text-secondary">{t('translib.fetching')}</p>
        </div>
      ) : null}
    </PageWrapper>
  );
}