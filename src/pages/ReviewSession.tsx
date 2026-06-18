import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { useLanguage } from '../context/LanguageContext';
import { PageWrapper } from '../components/layout/PageWrapper';
import { motion, AnimatePresence } from 'motion/react';
import { clsx } from 'clsx';
import { X } from 'lucide-react';
import { languageBadgeClass, type ReviewDueWord } from '../types';

const BATCH_SIZE = 10;

type Phase = 'loading' | 'empty' | 'reviewing' | 'batchComplete' | 'allDone';

export default function ReviewSession() {
  const navigate = useNavigate();
  const { refreshReviewStats } = useApp();
  const { t } = useLanguage();

  const [phase, setPhase] = useState<Phase>('loading');
  const [words, setWords] = useState<ReviewDueWord[]>([]);
  const [dueTotal, setDueTotal] = useState(0);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [hintVisible, setHintVisible] = useState(false);
  const [results, setResults] = useState<{ vocabId: string; quality: 0 | 3 | 5 }[]>([]);
  const [batchScores, setBatchScores] = useState<{ correct: number; total: number }[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const fetchBatch = useCallback(async () => {
    setPhase('loading');
    try {
      const res = await fetch(`/api/review/due?limit=${BATCH_SIZE}`);
      const data = await res.json() as { words: ReviewDueWord[]; total: number };
      if (data.words.length === 0) {
        setPhase('empty');
        return;
      }
      setWords(data.words);
      setDueTotal(data.total);
      setCurrentIndex(0);
      setIsFlipped(false);
      setHintVisible(false);
      setResults([]);
      setPhase('reviewing');
    } catch {
      setPhase('empty');
    }
  }, []);

  useEffect(() => {
    fetchBatch();
  }, [fetchBatch]);

  const submitResults = useCallback(async (resultsToSubmit: { vocabId: string; quality: 0 | 3 | 5 }[]) => {
    if (resultsToSubmit.length === 0) return;
    try {
      const res = await fetch('/api/review/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ results: resultsToSubmit }),
      });
      if (res.ok) {
        refreshReviewStats();
      }
    } catch {
      // Will try again next session
    }
  }, [refreshReviewStats]);

  const handleRate = async (quality: 0 | 3 | 5) => {
    const word = words[currentIndex];
    const newResults = [...results, { vocabId: word.id, quality }];

    if (currentIndex + 1 >= words.length) {
      // Batch complete — submit before showing next steps
      setResults(newResults);
      setSubmitting(true);
      await submitResults(newResults);
      setResults([]);
      setSubmitting(false);
      const correctCount = newResults.filter(r => r.quality >= 3).length;
      setBatchScores(prev => [...prev, { correct: correctCount, total: newResults.length }]);
      setPhase('batchComplete');
    } else {
      setResults(newResults);
      setIsFlipped(false);
      setHintVisible(false);
      setCurrentIndex(prev => prev + 1);
    }
  };

  const handleContinue = () => {
    fetchBatch();
  };

  const handleExit = async () => {
    if (results.length > 0) {
      setSubmitting(true);
      await submitResults(results);
      setSubmitting(false);
    }
    navigate('/');
  };

  // Loading state
  if (phase === 'loading') {
    return (
      <PageWrapper title={t('review.title')} subtitle={t('review.loadingQueue')}>
        <div className="bg-surface rounded-3xl border border-border shadow-sm p-20 flex items-center justify-center">
          <div className="flex flex-col items-center gap-4">
            <div className="w-10 h-10 border-4 border-accent-light border-t-accent rounded-full animate-spin" />
            <p className="text-text-muted text-sm font-medium">{t('review.preparingWords')}</p>
          </div>
        </div>
      </PageWrapper>
    );
  }

  // Empty state — no words due
  if (phase === 'empty') {
    return (
      <PageWrapper title={t('review.title')} subtitle={t('review.noWordsDue')}>
        <div className="bg-surface border border-dashed border-border p-20 rounded-3xl flex flex-col items-center justify-center text-center">
          <div className="text-6xl mb-4">🎉</div>
          <h3 className="text-xl font-serif font-medium text-text-primary mb-2">{t('review.allCaughtUp')}</h3>
          <p className="text-text-secondary mb-6">{t('review.noWordsDueToday')}</p>
          <button onClick={() => navigate('/vocab')} className="bg-accent text-white px-6 py-2.5 rounded-full font-medium shadow-sm hover:bg-opacity-90 transition-all">
            {t('review.browseVocab')}
          </button>
        </div>
      </PageWrapper>
    );
  }

  // All batches done
  if (phase === 'allDone') {
    return (
      <PageWrapper title={t('review.title')} subtitle={t('review.sessionComplete')}>
        <div className="bg-surface border border-border p-12 rounded-3xl flex flex-col items-center justify-center text-center shadow-sm">
          <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 200, damping: 15 }} className="text-6xl mb-6">
            🔥
          </motion.div>
          <h3 className="text-2xl font-serif font-bold text-text-primary mb-3">{t('review.reviewComplete')}</h3>
          <p className="text-text-secondary mb-2">
            {t('review.reviewed')} <span className="font-bold text-accent">{batchScores.reduce((s, b) => s + b.total, 0)}</span> {t('review.wordsAcross')}{' '}
            <span className="font-bold text-accent">{batchScores.length}</span> {t('review.batches')}
          </p>
          <p className="text-text-muted text-sm mb-8">{t('review.comeBackTomorrow')}</p>
          <button onClick={() => navigate('/')} className="bg-accent text-white px-8 py-3 rounded-full font-bold shadow-sm hover:bg-opacity-90 transition-all">
            {t('review.backToDashboard')}
          </button>
        </div>
      </PageWrapper>
    );
  }

  // Batch complete — show summary before next batch
  if (phase === 'batchComplete') {
    const lastBatch = batchScores[batchScores.length - 1];
    const totalRemaining = dueTotal - batchScores.reduce((s, b) => s + b.total, 0);
    return (
      <PageWrapper title={t('review.title')} subtitle={t('review.batchComplete')}>
        <div className="bg-surface border border-border p-12 rounded-3xl flex flex-col items-center justify-center text-center shadow-sm max-w-md mx-auto">
          <motion.div initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 200 }} className="text-5xl mb-4">
            {lastBatch.correct >= lastBatch.total * 0.8 ? '👏' : lastBatch.correct >= lastBatch.total * 0.5 ? '💪' : '📚'}
          </motion.div>
          <h3 className="text-2xl font-serif font-bold text-text-primary mb-2">{t('review.batchComplete')}</h3>
          <p className="text-4xl font-serif font-bold text-accent mb-4">
            {lastBatch.correct}/{lastBatch.total}
          </p>
          <p className="text-text-secondary text-sm mb-8">
            {totalRemaining > 0 ? `${totalRemaining} ${t('review.wordsRemaining')}` : t('review.allWordsReviewed')}
          </p>
          {totalRemaining > 0 ? (
            <div className="flex flex-col gap-3 w-full">
              <button onClick={handleContinue} className="bg-accent text-white px-8 py-3 rounded-full font-bold shadow-sm hover:bg-opacity-90 transition-all">
                {t('review.nextBatch')}
              </button>
              <button onClick={handleExit} className="text-text-muted hover:text-text-secondary font-medium text-sm transition-colors">
                {t('review.finishLater')}
              </button>
            </div>
          ) : (
            <button onClick={() => setPhase('allDone')} className="bg-accent text-white px-8 py-3 rounded-full font-bold shadow-sm hover:bg-opacity-90 transition-all">
              {t('review.seeSummary')}
            </button>
          )}
        </div>
      </PageWrapper>
    );
  }

  // Active reviewing
  const currentWord = words[currentIndex];

  return (
    <PageWrapper title={t('review.title')} subtitle={`${currentIndex + 1} ${t('pdf.of')} ${words.length} in this batch`}>
      {/* Close button */}
      <button
        onClick={handleExit}
        disabled={submitting}
        className="fixed top-4 right-4 z-50 p-2 text-text-muted hover:text-text-primary bg-surface rounded-full border border-border shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <X size={20} />
      </button>

      {/* Batch progress dots */}
      <div className="flex items-center justify-center gap-2 mb-8">
        {words.map((_, i) => (
          <div
            key={i}
            className={clsx(
              'w-2 h-2 rounded-full transition-all',
              i < currentIndex
                ? 'bg-accent'
                : i === currentIndex
                  ? 'bg-accent w-4'
                  : 'bg-border'
            )}
          />
        ))}
      </div>

      {/* Flip card */}
      <div className="max-w-lg mx-auto mb-8">
        <AnimatePresence mode="wait">
          <motion.div
            key={currentWord.id}
            initial={{ opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -40 }}
            transition={{ duration: 0.2 }}
          >
            <div
              className="cursor-pointer perspective-[1000px]"
              style={{ minHeight: '280px' }}
              onClick={() => setIsFlipped(!isFlipped)}
            >
              <div
                className={clsx(
                  'relative w-full h-full transition-transform duration-500',
                  '[transform-style:preserve-3d]'
                )}
                style={{ transform: isFlipped ? 'rotateY(180deg)' : 'rotateY(0deg)' }}
              >
                {/* Front */}
                <div className="[backface-visibility:hidden] bg-surface rounded-3xl border border-border shadow-sm p-8 flex flex-col items-center justify-center gap-6">
                  <span className={clsx(
                    "inline-flex px-3 py-1 rounded-full text-[10px] font-bold text-white uppercase tracking-wider",
                    languageBadgeClass(currentWord.language)
                  )}>
                    {currentWord.language}
                  </span>
                  <p className="text-4xl font-serif font-bold text-accent text-center">{currentWord.word}</p>
                  {currentWord.context && (
                    <div className="w-full">
                      {!hintVisible ? (
                        <button
                          onClick={(e) => { e.stopPropagation(); setHintVisible(true); }}
                          className="text-text-muted hover:text-accent text-xs font-medium transition-colors mx-auto block"
                        >
                          {t('review.showHint')}
                        </button>
                      ) : (
                        <p className="text-xs italic text-text-secondary text-center leading-relaxed px-4 py-3 bg-bg rounded-2xl">
                          "{currentWord.context}"
                        </p>
                      )}
                    </div>
                  )}
                  <p className="text-xs text-text-muted mt-2">{t('review.tapToFlip')}</p>
                </div>

                {/* Back */}
                <div
                  className="[backface-visibility:hidden] absolute inset-0 bg-surface rounded-3xl border border-border shadow-sm p-6 flex flex-col items-center overflow-y-auto"
                  style={{ transform: 'rotateY(180deg)' }}
                >
                  <p className="text-lg text-text-primary text-center leading-relaxed">{currentWord.definition}</p>
                  {currentWord.example && (
                    <div className="w-full mt-3 pt-3 border-t border-border">
                      <p className="text-sm italic text-text-secondary text-center leading-snug">"{currentWord.example}"</p>
                      {currentWord.exampleTranslation && (
                        <p className="text-xs text-text-muted text-center mt-1">— {currentWord.exampleTranslation}</p>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </motion.div>
        </AnimatePresence>

        {/* Rating buttons — only visible when flipped */}
        {isFlipped && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            className="flex gap-3 mt-6 justify-center"
          >
            <button
              onClick={() => handleRate(0)}
              disabled={submitting}
              className="flex-1 max-w-[120px] py-3 bg-bg border border-border text-text-secondary rounded-full text-sm font-bold hover:bg-red-50 hover:border-red-300 hover:text-red-500 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('review.forgot')}
            </button>
            <button
              onClick={() => handleRate(3)}
              disabled={submitting}
              className="flex-1 max-w-[120px] py-3 bg-[#F5E6D3] text-[#B86E1B] rounded-full text-sm font-bold hover:bg-[#F0D8B8] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('review.fuzzy')}
            </button>
            <button
              onClick={() => handleRate(5)}
              disabled={submitting}
              className="flex-1 max-w-[120px] py-3 bg-accent-light text-accent rounded-full text-sm font-bold hover:bg-[#D8E8C8] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('review.gotIt')}
            </button>
          </motion.div>
        )}
      </div>
    </PageWrapper>
  );
}
