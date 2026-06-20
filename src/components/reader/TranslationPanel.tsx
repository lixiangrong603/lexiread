import { useCallback, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { BookmarkPlus, Loader2, X } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';
import { useDragHandle } from '../../hooks/useDragHandle';
import type { Book, TranslatedSentence, TranslationResult } from '../../types';

interface TranslationPanelProps {
  text: string;
  pageNumber: number;
  language: Book['language'];
  bookId: string;
  panelTop?: number;
  panelLeft?: number;
  maxPanelHeight?: number;
  onSaveTranslation: (entry: TranslatedSentence) => void;
  onClose: () => void;
}

export function TranslationPanel({
  text,
  pageNumber,
  language,
  bookId,
  panelTop,
  panelLeft,
  maxPanelHeight,
  onSaveTranslation,
  onClose,
}: TranslationPanelProps) {
  const [translationResult, setTranslationResult] = useState<TranslationResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const { t } = useLanguage();
  const { dragControls, dragHandleClassName, dragHandleDown } = useDragHandle();
  const requestIdRef = useRef(0);

  const performTranslation = useCallback(async (sourceText: string) => {
    const currentRequestId = ++requestIdRef.current;
    setIsLoading(true);
    setError('');
    setTranslationResult(null);

    try {
      const response = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: sourceText, language }),
      });
      const data = await response.json() as TranslationResult & { error?: string };
      if (currentRequestId !== requestIdRef.current) return;
      if (!response.ok) throw new Error(data.error || t('translation.translationFailed'));
      setTranslationResult(data);
    } catch (err) {
      if (currentRequestId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : t('translation.translationFailed'));
    } finally {
      if (currentRequestId === requestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [language]);

  const handleSave = () => {
    if (!translationResult) return;
    onSaveTranslation({
      id: `t_${Date.now()}`,
      bookId,
      pageNumber,
      text,
      translation: translationResult.translation,
      savedAt: new Date().toISOString(),
    });
    onClose();
  };

  const displayText = text.length > 120 ? text.slice(0, 117) + '…' : text;

  return (
    <motion.div
      drag
      dragControls={dragControls}
      dragListener={false}
      dragMomentum={false}
      initial={{ opacity: 0, x: 28, y: 16 }}
      animate={{ opacity: 1, x: 0, y: 0 }}
      exit={{ opacity: 0, x: 28, y: 16 }}
      className="fixed z-[200] w-[min(26rem,calc(100vw-1.5rem))] max-h-[calc(100vh-7rem)]"
      style={{
        top: panelTop !== undefined ? `${panelTop}px` : '6rem',
        left: panelLeft !== undefined ? `${panelLeft}px` : undefined,
        right: panelLeft === undefined ? '1.5rem' : undefined,
        ...(maxPanelHeight !== undefined ? { maxHeight: `${maxPanelHeight}px`, overflow: 'hidden' } : {}),
      }}
    >
      <div className="bg-surface rounded-2xl shadow-2xl border border-accent/20 overflow-hidden">
        <div
          className={`flex items-start justify-between gap-3 px-5 py-4 border-b border-bg bg-bg/60 ${dragHandleClassName}`}
          onPointerDown={dragHandleDown}
        >
          <div className="flex-1 min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted mb-1">
              {t('translation.pageDrag', {page: pageNumber})}
            </p>
            <p className="text-sm text-text-primary leading-snug line-clamp-2">
              &ldquo;{displayText}&rdquo;
            </p>
          </div>
          <button
            onClick={onClose}
            className="text-text-muted hover:text-text-primary transition-colors flex-shrink-0 mt-0.5"
          >
            <X size={18} />
          </button>
        </div>

        <div
          className="px-5 py-5 overflow-y-auto space-y-4"
          style={maxPanelHeight !== undefined ? { maxHeight: `${Math.max(maxPanelHeight - 100, 120)}px` } : {}}
        >
          {isLoading ? (
            <div className="py-8 flex flex-col items-center justify-center text-text-muted gap-2">
              <Loader2 size={24} className="animate-spin text-accent" />
              <span className="text-[10px] font-bold uppercase tracking-[0.2em]">{t('translation.translating')}</span>
            </div>
          ) : translationResult ? (
            <>
              <div className="bg-bg p-3 rounded-xl border-l-4 border-accent">
                <p className="text-sm text-text-primary leading-relaxed">{translationResult.translation}</p>
              </div>
              <button
                onClick={handleSave}
                className="w-full bg-accent text-white py-2.5 rounded-full text-xs font-bold hover:bg-opacity-90 transition-all flex items-center justify-center gap-2"
              >
                <BookmarkPlus size={13} />
                {t('translation.saveHighlight')}
              </button>
            </>
          ) : error ? (
            <div className="space-y-3">
              <div className="py-3 text-center text-xs text-red-500">{error}</div>
              <button
                onClick={() => void performTranslation(text)}
                className="w-full bg-accent text-white py-2.5 rounded-full text-xs font-bold hover:bg-opacity-90 transition-all"
              >
                {t('translation.retry')}
              </button>
            </div>
          ) : (
            <div className="py-2">
              <button
                onClick={() => void performTranslation(text)}
                className="w-full bg-accent text-white py-3 rounded-full text-sm font-bold hover:bg-opacity-90 transition-all"
              >
                {t('translation.translateAnalyze')}
              </button>
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
}
