import { useState, useMemo, useRef } from 'react';
import { useApp } from '../context/AppContext';
import { PageWrapper } from '../components/layout/PageWrapper';
import { Search, Filter, BookIcon, Trash2, ExternalLink, BookMarked, CirclePause, Play } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { clsx } from 'clsx';
import { Link } from 'react-router-dom';
import { languageBadgeClass } from '../types';
import { useLanguage } from '../context/LanguageContext';

export default function VocabLibrary() {
  const { t } = useLanguage();
  const { state, dispatch, reviewStats, refreshReviewStats } = useApp();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBookId, setSelectedBookId] = useState<string>('all');
  const [pausedVocabIds, setPausedVocabIds] = useState<Set<string>>(new Set());
  const listRef = useRef<HTMLDivElement>(null);

  const filteredVocab = useMemo(() => state.vocab.filter(v => {
    const matchesSearch = v.word.toLowerCase().includes(searchQuery.toLowerCase()) ||
                          v.definition.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesBook = selectedBookId === 'all' || v.bookId === selectedBookId;
    return matchesSearch && matchesBook;
  }), [state.vocab, searchQuery, selectedBookId]);

  const virtualizer = useVirtualizer({
    count: filteredVocab.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 80,
    overscan: 5,
  });

  const handleDelete = async (vocabId: string) => {
    try {
      const res = await fetch(`/api/vocab/${vocabId}`, { method: 'DELETE' });
      if (res.ok) {
        dispatch({ type: 'DELETE_VOCAB', payload: vocabId });
      }
    } catch {
      // Will retry next time
    }
  };

  const handleTogglePause = async (vocabId: string) => {
    const wasPaused = pausedVocabIds.has(vocabId);
    setPausedVocabIds(prev => {
      const next = new Set(prev);
      if (wasPaused) next.delete(vocabId);
      else next.add(vocabId);
      return next;
    });
    try {
      const res = await fetch(`/api/review/${vocabId}/toggle-pause`, { method: 'PUT' });
      if (res.ok) {
        refreshReviewStats();
      }
    } catch {
      setPausedVocabIds(prev => {
        const next = new Set(prev);
        if (wasPaused) next.add(vocabId);
        else next.delete(vocabId);
        return next;
      });
    }
  };

  return (
    <PageWrapper title={t('vocab.title')} subtitle={t('vocab.subtitle')}>
      {reviewStats && reviewStats.todayDue > 0 && (
        <div className="bg-accent-light border border-accent/20 rounded-2xl p-4 flex items-center justify-between mb-6">
          <div>
            <p className="text-sm font-bold text-accent">{reviewStats.todayDue} {t('vocab.wordsDue')}</p>
            <p className="text-xs text-text-secondary mt-0.5">{t('vocab.keepStreak')}</p>
          </div>
          <Link to="/review" className="bg-accent text-white px-5 py-2 rounded-full text-sm font-bold shadow-sm hover:bg-opacity-90 transition-all flex-shrink-0">
            {t('vocab.startReview')}
          </Link>
        </div>
      )}

      <div className="bg-surface rounded-3xl border border-border p-6 mb-12 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center gap-6">
          <div className="relative flex-1">
            <Search className="absolute left-5 top-1/2 -translate-y-1/2 text-text-muted" size={18} />
            <input
              type="text"
              placeholder={t('vocab.searchPlaceholder')}
              className="w-full pl-14 pr-6 py-4 bg-bg border border-border rounded-2xl focus:outline-none focus:ring-2 focus:ring-accent/20 transition-all font-medium text-sm"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="flex items-center gap-3">
            <div className="flex items-center gap-3 px-5 py-4 bg-bg border border-border rounded-2xl">
              <Filter size={18} className="text-accent" />
              <select
                className="bg-transparent focus:outline-none text-xs font-bold text-text-primary uppercase tracking-widest cursor-pointer"
                value={selectedBookId}
                onChange={(e) => setSelectedBookId(e.target.value)}
              >
                <option value="all">{t('vocab.everySource')}</option>
                {state.books.map(book => (
                  <option key={book.id} value={book.id}>{book.title}</option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>

      {filteredVocab.length > 0 ? (
        <div className="bg-surface rounded-3xl border border-border shadow-sm overflow-hidden">
          <div className="hidden lg:grid grid-cols-[8rem_1.3fr_1fr_10rem_7rem] gap-4 px-6 py-3 border-b border-border bg-bg/60">
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">{t('vocab.language')}</span>
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">{t('vocab.wordDefinition')}</span>
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">{t('vocab.example')}</span>
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">{t('vocab.source')}</span>
            <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted text-right">{t('vocab.actions')}</span>
          </div>

          <div ref={listRef} className="max-h-[60vh] overflow-auto">
            <div
              style={{
                height: `${virtualizer.getTotalSize()}px`,
                width: '100%',
                position: 'relative',
              }}
            >
              {virtualizer.getVirtualItems().map((virtualItem) => {
                const v = filteredVocab[virtualItem.index];
                return (
                  <div
                    key={v.id}
                    className="absolute top-0 left-0 w-full border-b border-border/70 last:border-b-0 px-4 py-4 lg:px-6 lg:py-3 hover:bg-bg/40 transition-colors"
                    style={{
                      height: `${virtualItem.size}px`,
                      transform: `translateY(${virtualItem.start}px)`,
                    }}
                  >
                    <div className="flex flex-col gap-3 lg:grid lg:grid-cols-[8rem_1.3fr_1fr_10rem_7rem] lg:gap-4 lg:items-center">
                      <div className="flex items-center gap-2 lg:flex-col lg:items-start lg:gap-1">
                        <span className={clsx(
                          "inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold text-white uppercase tracking-wider",
                          languageBadgeClass(v.language)
                        )}>
                          {v.language}
                        </span>
                        <span className="text-[10px] font-bold text-text-muted lg:hidden">{new Date(v.savedAt).toLocaleDateString()}</span>
                      </div>

                      <div className="min-w-0">
                        <p className="text-lg lg:text-base font-serif font-bold text-accent leading-tight truncate">{v.word}</p>
                        <p className="text-sm lg:text-[13px] text-text-primary leading-relaxed line-clamp-2">{v.definition}</p>
                      </div>

                      <div className="min-w-0">
                        <p className="text-xs italic text-text-secondary leading-snug line-clamp-2">"{v.example}"</p>
                        <p className="text-[11px] text-text-muted leading-snug line-clamp-1">— {v.exampleTranslation}</p>
                      </div>

                      <div className="flex items-center gap-2 min-w-0">
                        <BookIcon size={13} className="text-accent flex-shrink-0" />
                        <span className="text-[11px] font-semibold text-text-secondary truncate" title={v.bookTitle}>{v.bookTitle}</span>
                      </div>

                      <div className="flex items-center justify-between lg:justify-end gap-1">
                        <span className="hidden lg:inline text-[10px] text-text-muted font-bold mr-2 whitespace-nowrap">
                          {new Date(v.savedAt).toLocaleDateString()}
                        </span>
                        <button
                          onClick={() => handleTogglePause(v.id)}
                          className="p-1.5 text-text-muted hover:text-accent rounded-lg hover:bg-bg transition-colors"
                          title={t('vocab.togglePause')}
                        >
                          {pausedVocabIds.has(v.id) ? <Play size={15} /> : <CirclePause size={15} />}
                        </button>
                        <Link to={`/books/${v.bookId}`} className="p-1.5 text-text-muted hover:text-accent rounded-lg hover:bg-bg transition-colors" title={t('vocab.openSourceBook')}>
                          <ExternalLink size={15} />
                        </Link>
                        <button
                          onClick={() => handleDelete(v.id)}
                          className="p-1.5 text-text-muted hover:text-red-500 rounded-lg hover:bg-red-500/10 transition-colors"
                          title={t('vocab.delete')}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="bg-surface border border-dashed border-border p-20 rounded-3xl flex flex-col items-center justify-center text-center">
          <div className="w-20 h-20 bg-bg rounded-full flex items-center justify-center text-text-muted mb-6">
            <BookMarked size={40} />
          </div>
          <h3 className="text-xl font-serif font-medium text-text-primary mb-2">{t('vocab.noWordsFound')}</h3>
          <p className="text-text-secondary">{t('vocab.startReading')}</p>
        </div>
      )}
    </PageWrapper>
  );
}
