import { useMemo, useState } from 'react';
import { useApp } from '../context/AppContext';
import { languageBadgeClass, type Book } from '../types';
import { motion } from 'motion/react';
import { Plus } from 'lucide-react';
import { Skeleton } from '../components/ui/Skeleton';
import { Link } from 'react-router-dom';
import { PageWrapper } from '../components/layout/PageWrapper';
import { clsx } from 'clsx';
import { useLanguage } from '../context/LanguageContext';

function ProgressBar({ book }: { book: Book }) {
  const { t } = useLanguage();
  const safeTotalPages = Math.max(book.totalPages, 1);
  const progress = Math.round((book.currentPage / safeTotalPages) * 100);
  return (
    <>
      <div className="flex justify-between text-[10px] font-bold text-text-secondary uppercase mb-2">
        <span>{t('dashboard.progress')} {progress}%</span>
      </div>
      <div className="h-2 bg-accent-light rounded-full overflow-hidden">
        <div
          className="bg-accent h-full transition-all duration-500 rounded-full"
          style={{ width: `${progress}%` }}
        />
      </div>
    </>
  );
}

export default function Dashboard() {
  const { getStats, state, reviewStats } = useApp();
  const { t } = useLanguage();
  const [activeTab, setActiveTab] = useState<'reading' | 'finished'>('reading');
  
  const stats = useMemo(() => getStats(), [state.books, state.vocab]);

  const finishedBooks = useMemo(() => 
    state.books.filter(b => b.currentPage >= b.totalPages && b.totalPages > 0),
    [state.books]
  );

  const displayBooks = activeTab === 'reading' ? stats.currentlyReading : finishedBooks;

  return (
    <PageWrapper title={t('dashboard.title')} subtitle={t('dashboard.subtitle')}>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-12">
        <button
          onClick={() => setActiveTab(prev => prev === 'finished' ? 'reading' : 'finished')}
          className={clsx(
            "bg-surface p-6 rounded-2xl border shadow-sm flex flex-col items-center justify-center text-center gap-2 transition-all hover:border-accent group",
            activeTab === 'finished' ? "border-accent ring-2 ring-accent/10" : "border-border"
          )}
        >
          <div className="text-3xl font-serif font-bold text-accent group-hover:scale-110 transition-transform">{stats.totalBooksFinished}</div>
          <div className="text-text-muted text-[10px] font-bold uppercase tracking-widest">{t('dashboard.booksFinished')}</div>
          {activeTab === 'finished' && <div className="text-[9px] font-bold text-accent uppercase tracking-tighter mt-1">{t('dashboard.viewingFinished')}</div>}
        </button>

        <Link to="/vocab" className="bg-surface p-6 rounded-2xl border border-border shadow-sm flex flex-col items-center justify-center text-center gap-2 transition-all hover:border-accent hover:bg-accent/[0.02] group">
          <div className="text-3xl font-serif font-bold text-accent group-hover:scale-110 transition-transform">{stats.totalWordsLearned}</div>
          <div className="text-text-muted text-[10px] font-bold uppercase tracking-widest">{t('dashboard.vocabularyAccumulation')}</div>
        </Link>

        <Link to="/books" className="bg-surface p-6 rounded-2xl border border-border shadow-sm flex flex-col items-center justify-center text-center gap-2 transition-all hover:border-accent hover:bg-accent/[0.02] group">
          <div className="text-3xl font-serif font-bold text-accent group-hover:scale-110 transition-transform">{state.books.length}</div>
          <div className="text-text-muted text-[10px] font-bold uppercase tracking-widest">{t('dashboard.totalLibrarySize')}</div>
        </Link>

        {/* Review card */}
        <div className="bg-surface p-6 rounded-2xl border shadow-sm flex flex-col items-center justify-center text-center gap-2 transition-all hover:border-accent hover:bg-accent/[0.02] group"
          style={{ borderColor: reviewStats && reviewStats.todayDue > 0 ? 'var(--color-accent)' : undefined }}
        >
          {reviewStats && reviewStats.todayDue > 0 ? (
            <>
              <div className="text-3xl font-serif font-bold text-accent group-hover:scale-110 transition-transform">{reviewStats.todayDue}</div>
              <div className="text-text-muted text-[10px] font-bold uppercase tracking-widest">{t('dashboard.wordsToReview')}</div>
              <Link to="/review" className="mt-2 bg-accent text-white px-6 py-2 rounded-full text-xs font-bold shadow-sm hover:bg-opacity-90 transition-all">
                {t('dashboard.startReview')}
              </Link>
            </>
          ) : reviewStats ? (
            <>
              <div className="text-3xl">✅</div>
              <div className="text-text-muted text-[10px] font-bold uppercase tracking-widest">{t('dashboard.allCaughtUp')}</div>
              {reviewStats.streak > 0 && (
                <div className="text-xs font-bold text-accent mt-1">🔥 {reviewStats.streak} {t('dashboard.dayStreak')}</div>
              )}
            </>
          ) : (
            <>
              <Skeleton className="w-12 h-8" />
              <div className="text-text-muted text-[10px] font-bold uppercase tracking-widest">{t('dashboard.reviewStatsLoading')}</div>
            </>
          )}
        </div>
      </div>

      <section>
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-xl font-serif font-bold text-text-primary flex items-center gap-2">
            <span className="text-accent text-2xl group-hover:animate-bounce">
              {activeTab === 'reading' ? '📖' : '🏆'}
            </span>
            {activeTab === 'reading' ? t('dashboard.currentlyReading') : t('dashboard.finishedReading')}
          </h2>
          <div className="flex items-center gap-4">
            {activeTab === 'finished' && (
              <button
                onClick={() => setActiveTab('reading')}
                className="text-text-muted font-bold text-sm hover:text-accent"
              >
                {t('dashboard.backToReading')}
              </button>
            )}
            <Link to="/books" className="text-accent font-bold text-sm hover:underline">{t('dashboard.manageAll')}</Link>
          </div>
        </div>

        {displayBooks.length > 0 ? (
          <div className="overflow-hidden rounded-3xl border border-border bg-surface shadow-sm">
            {displayBooks.map((book) => (
              <Link key={book.id} to={`/books/${book.id}`} className="block border-b border-bg last:border-b-0">
                <motion.div
                  whileHover={{ x: 4 }}
                  className="group flex items-center gap-4 px-4 py-3 transition-colors hover:bg-bg/70 sm:px-5"
                >
                  <div
                    className="flex h-16 w-12 flex-shrink-0 flex-col items-center justify-end rounded-lg px-1.5 py-2 text-center text-black shadow-inner"
                    style={{ backgroundColor: book.coverColor }}
                  >
                    <p className="w-full truncate font-serif text-[7px] italic opacity-80">{book.author}</p>
                    <h4 className="line-clamp-2 font-serif text-[9px] font-bold leading-tight">{book.title}</h4>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <h3 className="truncate font-serif text-base font-bold text-text-primary">{book.title}</h3>
                        <p className="truncate text-xs italic text-text-secondary">by {book.author}</p>
                      </div>
                      <div className="flex flex-col items-end gap-1">
                        <span className="rounded-full bg-bg px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-text-secondary">
                          {book.currentPage} / {Math.max(book.totalPages, 1)}
                        </span>
                        <span className={clsx(
                          'rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-white',
                          languageBadgeClass(book.language)
                        )}>
                          {book.language}
                        </span>
                      </div>
                    </div>
                    <div className="mt-2">
                      <ProgressBar book={book} />
                    </div>
                    <div className="mt-2 flex items-center justify-end text-[10px] font-semibold uppercase tracking-[0.14em] text-text-secondary">
                      <span className="text-accent">{t('dashboard.open')}</span>
                    </div>
                  </div>
                </motion.div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="bg-surface border border-dashed border-border p-12 rounded-3xl flex flex-col items-center justify-center text-center">
            <div className="w-16 h-16 bg-bg rounded-full flex items-center justify-center text-text-muted mb-4">
              <Plus size={32} />
            </div>
            <p className="text-text-secondary mb-6">{t('dashboard.noBooksInProgress')}</p>
            <Link
              to="/books"
              className="bg-accent text-white px-6 py-2.5 rounded-full font-medium shadow-sm hover:bg-opacity-90 transition-all"
            >
              {t('dashboard.addFirstBook')}
            </Link>
          </div>
        )}
      </section>
    </PageWrapper>
  );
}
