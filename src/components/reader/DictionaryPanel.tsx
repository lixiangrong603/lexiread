import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, useDragControls } from 'motion/react';
import { BookmarkPlus, BookOpen, Loader2, RotateCcw, Sparkles, X } from 'lucide-react';
import DOMPurify from 'dompurify';
import { BUILTIN_DICTIONARIES, type Book, type DictionaryMeta, type LookupResult, type VocabEntry } from '../../types';
import { useLanguage } from '../../context/LanguageContext';

function orderDictionaries(dicts: DictionaryMeta[], preferredLanguage: Book['language']) {
  return [...dicts].sort((left, right) => {
    const leftScore = left.language === preferredLanguage ? 0 : 1;
    const rightScore = right.language === preferredLanguage ? 0 : 1;
    return leftScore - rightScore;
  });
}

function getDictionaryHtmlClassName(dictionaryId?: string) {
  return dictionaryId ? `dict-html dict-html--${dictionaryId}` : 'dict-html';
}

export function applyConjugationCollapse(container: HTMLElement): () => void {
  const verbBlocks = Array.from(container.querySelectorAll<HTMLElement>('.content-verb'));
  verbBlocks.forEach((block) => { block.style.display = 'none'; });

  const handlers: Array<[HTMLElement, EventListener]> = [];
  const labelBtns = Array.from(container.querySelectorAll<HTMLElement>('.labelbtn'));
  labelBtns.forEach((btn) => {
    let verbBlock: HTMLElement | null = null;
    let sibling = btn.nextElementSibling as HTMLElement | null;
    while (sibling) {
      if (sibling.classList.contains('content-verb')) { verbBlock = sibling; break; }
      sibling = sibling.nextElementSibling as HTMLElement | null;
    }
    if (!verbBlock) {
      const parent = btn.parentElement;
      let ps = parent?.nextElementSibling as HTMLElement | null;
      while (ps) {
        if (ps.classList.contains('content-verb')) { verbBlock = ps; break; }
        ps = ps.nextElementSibling as HTMLElement | null;
      }
    }
    if (verbBlock) {
      const vb = verbBlock;
      const toggle: EventListener = () => { vb.style.display = vb.style.display === 'none' ? '' : 'none'; };
      btn.addEventListener('click', toggle);
      handlers.push([btn, toggle]);
    }
  });
  return () => handlers.forEach(([btn, h]) => btn.removeEventListener('click', h));
}

function DictResultBody({
  t,
  lookupResult,
  isLoading,
  lookupError,
  canUseAiLookup,
  activeDictionaryId,
  onUseAiLookup,
  dictPanelRef,
  footer,
}: {
  t: (key: string, params?: Record<string, string | number>) => string;
  lookupResult: LookupResult | null;
  isLoading: boolean;
  lookupError: string;
  canUseAiLookup: boolean;
  activeDictionaryId?: string;
  onUseAiLookup?: () => void;
  dictPanelRef: React.RefObject<HTMLDivElement | null>;
  footer?: React.ReactNode;
}) {
  if (isLoading) {
    return (
      <div className="py-8 flex flex-col items-center justify-center text-text-muted gap-2">
        <Loader2 size={24} className="animate-spin text-accent" />
        <span className="text-[10px] font-bold uppercase tracking-[0.2em]">{t('translation.translating')}</span>
      </div>
    );
  }

  if (lookupResult) {
    const renderedDictionaryId = lookupResult.source === 'dictionary'
      ? lookupResult.dictionaryId ?? activeDictionaryId
      : undefined;

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <span className="px-2.5 py-1 rounded-full bg-bg text-[10px] font-bold uppercase tracking-[0.16em] text-text-secondary">
            {lookupResult.source === 'dictionary' ? t('dict.localDictionary') : t('dict.aiLookup')}
          </span>
          {lookupResult.matchedTerm && lookupResult.matchedTerm !== lookupResult.word ? (
            <span className="text-[10px] text-text-muted">{t('dict.matched', { word: lookupResult.matchedTerm })}</span>
          ) : null}
        </div>

        {!lookupResult.details ? (
          <div className="bg-bg p-3 rounded-lg border-l-4 border-accent">
            <p className="text-sm font-bold text-text-primary leading-tight">{lookupResult.definition}</p>
          </div>
        ) : null}

        {lookupResult.details ? (
          <div
            ref={dictPanelRef}
            className={getDictionaryHtmlClassName(renderedDictionaryId)}
            data-dictionary-id={renderedDictionaryId}
            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(lookupResult.details) }}
          />
        ) : null}

        {lookupResult.example ? (
          <div className="space-y-1">
            <p className="text-[10px] font-bold text-text-muted uppercase tracking-tight">{t('dict.example')}</p>
            <p className="text-sm italic text-text-primary leading-snug">"{lookupResult.example}"</p>
            {lookupResult.example_translation ? (
              <p className="text-xs text-text-secondary">{lookupResult.example_translation}</p>
            ) : null}
          </div>
        ) : null}

        {footer}
      </div>
    );
  }

  return (
    <div className="py-4 text-center">
      <p className="text-xs text-red-500">{lookupError || t('dict.lookupFailed')}</p>
      {canUseAiLookup && onUseAiLookup ? (
        <button
          onClick={onUseAiLookup}
          className="mt-3 inline-flex items-center justify-center px-3 py-2 rounded-full bg-accent text-white text-[11px] font-bold tracking-wide hover:bg-accent/90 transition-colors"
        >
          {t('dict.useAiLookup')}
        </button>
      ) : null}
    </div>
  );
}

interface DictionaryPanelProps {
  word: string;
  language: Book['language'];
  panelTop: number;
  panelLeft?: number;
  maxPanelHeight?: number;
  onClose: () => void;
  readOnly?: boolean;
  readOnlyFooter?: React.ReactNode;
  subtitle?: React.ReactNode;
  lookupWord?: string;
  initialResult?: LookupResult | null;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  zIndexClassName?: string;
  // Editable-mode props (required when readOnly is false/undefined)
  originalTextWord?: string;
  pageNumber?: number;
  context?: string;
  bookId?: string;
  bookTitle?: string;
  savedVocab?: VocabEntry[];
  onSaveVocab?: (entry: VocabEntry) => void;
}

export function DictionaryPanel(props: DictionaryPanelProps) {
  const {
    word,
    language,
    panelTop,
    panelLeft,
    maxPanelHeight,
    onClose,
    readOnly = false,
    readOnlyFooter,
    subtitle,
    lookupWord,
    initialResult,
    onMouseEnter,
    onMouseLeave,
    zIndexClassName = 'z-[200]',
    originalTextWord,
    pageNumber,
    context,
    bookId,
    bookTitle,
    savedVocab,
    onSaveVocab,
  } = props;
  const { t } = useLanguage();
  const isEditable = !readOnly;
  const dragControls = useDragControls();

  const [dictionaries, setDictionaries] = useState<DictionaryMeta[]>([]);
  const [selectedDictId, setSelectedDictId] = useState<string>('');
  const [dictResults, setDictResults] = useState<Map<string, LookupResult | null>>(new Map());
  const [editableWord, setEditableWord] = useState(word);
  const [isLookupLoading, setIsLookupLoading] = useState(true);
  const [lookupError, setLookupError] = useState('');
  const [canUseAiLookup, setCanUseAiLookup] = useState(false);
  const [pendingLookupWord, setPendingLookupWord] = useState('');
  const [userNote, setUserNote] = useState('');
  const [isAiMode, setIsAiMode] = useState(false);
  const editableWordRef = useRef<HTMLInputElement>(null);
  const dictPanelRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);

  const lookupResult = isAiMode
    ? dictResults.get('__ai__') ?? null
    : dictResults.get(selectedDictId) ?? null;

  // Show all configured dictionaries, but prefer the current reading language first.
  useEffect(() => {
    const builtin = orderDictionaries(BUILTIN_DICTIONARIES, language);
    setDictionaries(builtin);
    setSelectedDictId((prev) => {
      if (prev && builtin.some((d) => d.id === prev)) return prev;
      return builtin[0]?.id ?? '';
    });

    let cancelled = false;
    fetch('/api/dictionaries')
      .then((r) => r.json())
      .then((data: { dictionaries: DictionaryMeta[] }) => {
        if (cancelled) return;
        const apiDicts = orderDictionaries(data.dictionaries ?? [], language);
        if (apiDicts.length > 0) {
          setDictionaries(apiDicts);
          setSelectedDictId((prev) => {
            if (prev && apiDicts.some((d) => d.id === prev)) return prev;
            return apiDicts[0]?.id ?? '';
          });
        }
      })
      .catch(() => {}); // API not available — builtin list already shown
    return () => { cancelled = true; };
  }, [language]);

  const performLookup = useCallback(async (
    lookupWordInner: string,
    mode: 'dictionary' | 'ai' = 'dictionary',
    dictId?: string,
  ) => {
    const currentRequestId = ++requestIdRef.current;
    const targetDictId = dictId ?? selectedDictId;
    setIsLookupLoading(true);
    setLookupError('');
    setCanUseAiLookup(false);
    setPendingLookupWord(lookupWordInner);
    setIsAiMode(mode === 'ai');

    if (mode === 'ai') {
      setDictResults((prev) => {
        const next = new Map(prev);
        next.set('__ai__', null);
        return next;
      });
    } else if (targetDictId) {
      setDictResults((prev) => {
        const next = new Map(prev);
        next.set(targetDictId, null);
        return next;
      });
    }

    try {
      const body: Record<string, string> = { word: lookupWordInner, language, mode };
      if (mode === 'dictionary' && targetDictId) {
        body.dictionaryId = targetDictId;
      }
      const response = await fetch('/api/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = await response.json() as LookupResult & { error?: string; code?: string; canUseAi?: boolean };
      if (currentRequestId !== requestIdRef.current) return;

      if (!response.ok) {
        if (payload.code === 'DICTIONARY_NOT_FOUND') {
          setLookupError(payload.error || t('dict.noLocalResult'));
          setCanUseAiLookup(Boolean(payload.canUseAi));
          return;
        }
        throw new Error(payload.error || t('dict.lookupFailedGeneric'));
      }
      const result = payload as LookupResult;
      setDictResults((prev) => {
        const next = new Map(prev);
        if (mode === 'ai') {
          next.set('__ai__', result);
        } else if (targetDictId) {
          next.set(targetDictId, result);
        }
        return next;
      });
    } catch (error) {
      if (currentRequestId !== requestIdRef.current) return;
      setLookupError(error instanceof Error ? error.message : t('dict.lookupFailedGeneric'));
    } finally {
      if (currentRequestId === requestIdRef.current) {
        setIsLookupLoading(false);
      }
    }
  }, [language, selectedDictId]);

  // Auto-lookup when word changes or first dictionary loads
  useEffect(() => {
    if (!word) return;
    setEditableWord(word);
    setIsLookupLoading(false);

    // Pre-fill userNote from an existing vocab entry for this word+book
    const candidates = (savedVocab ?? []).filter((v) => v.word === word && v.bookId === bookId);
    const existingNote = candidates.find((v) => v.userNote?.trim())?.userNote ?? '';
    setUserNote(existingNote);

    // When readOnly has a pre-built result (e.g. from saved vocab), show it directly
    if (readOnly && initialResult) {
      const isAi = initialResult.source === 'ai';
      setIsAiMode(isAi);
      setLookupError('');
      setDictResults((prev) => {
        const next = new Map(prev);
        if (isAi) {
          next.set('__ai__', initialResult);
        } else {
          next.set(selectedDictId, initialResult);
        }
        return next;
      });
      return;
    }

    setDictResults(new Map());
    setIsAiMode(false);

    const effectiveLookupWord = lookupWord ?? word;
    if (selectedDictId) {
      void performLookup(effectiveLookupWord, 'dictionary', selectedDictId);
    }
  }, [word, lookupWord, selectedDictId, readOnly, initialResult]);

  useEffect(() => {
    const container = dictPanelRef.current;
    if (!container) return;
    return applyConjugationCollapse(container);
  }, [lookupResult?.details]);

  const handleSwitchDict = (dictId: string) => {
    if (dictId === selectedDictId && !isAiMode) return;
    setSelectedDictId(dictId);
    setIsAiMode(false);
    setLookupError('');
    if (dictResults.has(dictId) && dictResults.get(dictId) !== null) return;
    void performLookup(pendingLookupWord || lookupWord || editableWord, 'dictionary', dictId);
  };

  const handleSave = () => {
    if (!onSaveVocab || !lookupResult) return;

    // Use the selected dictionary's language for dictionary lookups;
    // fall back to the book's language for AI lookups.
    let entryLanguage = language;
    if (!isAiMode) {
      const dict = dictionaries.find((d) => d.id === selectedDictId);
      if (dict) entryLanguage = dict.language;
    }

    onSaveVocab({
      id: `v_${Date.now()}`,
      word: lookupResult.word,
      language: entryLanguage,
      definition: lookupResult.definition,
      details: lookupResult.details,
      example: lookupResult.example,
      exampleTranslation: lookupResult.example_translation,
      userNote,
      bookId: bookId ?? '',
      bookTitle: bookTitle ?? '',
      pageNumber: pageNumber ?? 0,
      context: context ?? '',
      lookupSource: lookupResult.source,
      matchedTerm: lookupResult.matchedTerm,
      originalWord: (originalTextWord ?? '').trim() || undefined,
      savedAt: new Date().toISOString(),
    });

    onClose();
  };

  const handleReLookup = () => {
    const trimmed = editableWord.trim();
    if (!trimmed) return;
    if (isAiMode) {
      void performLookup(trimmed, 'ai');
    } else if (selectedDictId) {
      void performLookup(trimmed, 'dictionary', selectedDictId);
    }
  };

  const handleAiLookup = () => {
    void performLookup(pendingLookupWord || lookupWord || editableWord, 'ai');
  };

  const hasDictionaries = dictionaries.length > 0;

  return (
    <motion.div
      drag
      dragControls={dragControls}
      dragListener={false}
      dragMomentum={false}
      initial={{ opacity: 0, x: 28, y: 16 }}
      animate={{ opacity: 1, x: 0, y: 0 }}
      exit={{ opacity: 0, x: 28, y: 16 }}
      style={{
        top: `${panelTop}px`,
        ...(typeof panelLeft === 'number' ? { left: `${panelLeft}px` } : {}),
        ...(maxPanelHeight !== undefined ? { maxHeight: `${maxPanelHeight}px`, overflow: 'hidden' } : {}),
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={`fixed right-4 ${zIndexClassName} w-[min(24rem,calc(100vw-1.5rem))] max-h-[min(38rem,calc(100vh-7rem))] md:right-6 lg:right-auto lg:w-[22rem] lg:h-[min(40rem,calc(100vh-8rem))] lg:max-h-none`}
    >
      <div
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        className="bg-surface rounded-2xl shadow-2xl border border-accent/20 overflow-hidden backdrop-blur lg:flex lg:h-full lg:flex-col"
        style={maxPanelHeight !== undefined ? { maxHeight: `${maxPanelHeight}px` } : undefined}
      >
        {/* Header */}
        <div
          className="border-b border-bg px-5 py-4 bg-bg/60 cursor-grab active:cursor-grabbing"
          onPointerDown={(e) => dragControls.start(e)}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex-1 min-w-0 pr-2">
              {readOnly ? (
                <h3 className="text-xl font-bold font-serif text-accent leading-tight truncate">
                  {word}
                </h3>
              ) : (
                <div className="flex items-center gap-1.5">
                  <input
                    ref={editableWordRef}
                    value={editableWord}
                    onChange={(e) => setEditableWord(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        const trimmed = editableWord.trim();
                        if (trimmed) handleReLookup();
                      }
                    }}
                    className="flex-1 min-w-0 text-xl font-bold font-serif text-accent bg-transparent border-b border-transparent hover:border-accent/40 focus:border-accent focus:outline-none transition-colors leading-tight pb-0.5"
                    aria-label={t('dict.editWord')}
                  />
                  <button
                    onClick={handleReLookup}
                    disabled={isLookupLoading || !editableWord.trim()}
                    className="flex-shrink-0 w-7 h-7 rounded-full text-text-muted hover:text-accent hover:bg-accent-light disabled:opacity-30 transition-colors flex items-center justify-center"
                    aria-label={t('dict.lookUpEdited')}
                    title={t('dict.lookUpWord')}
                  >
                    <RotateCcw size={13} />
                  </button>
                </div>
              )}
            </div>
            <button
              onClick={onClose}
              className="text-text-muted hover:text-text-primary transition-colors flex-shrink-0"
            >
              <X size={18} />
            </button>
          </div>

          {/* Dictionary selector tabs — shared between readOnly and editable */}
          {hasDictionaries && (
            <div className="flex items-center gap-1.5 mt-2 flex-wrap">
              {dictionaries.map((dict) => (
                <button
                  key={dict.id}
                  onClick={() => handleSwitchDict(dict.id)}
                  title={dict.name}
                  className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all ${
                    dict.id === selectedDictId && !isAiMode
                      ? 'bg-accent text-white shadow-sm'
                      : 'bg-bg text-text-muted hover:text-text-primary hover:bg-surface'
                  }`}
                >
                  <BookOpen size={13} />
                </button>
              ))}
              {canUseAiLookup && (
                <button
                  onClick={handleAiLookup}
                  title={t('dict.aiLookup')}
                  className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all ${
                    isAiMode
                      ? 'bg-accent text-white shadow-sm'
                      : 'bg-bg text-text-muted hover:text-text-primary hover:bg-surface'
                  }`}
                >
                  <Sparkles size={13} />
                </button>
              )}
            </div>
          )}

          {/* Subtitle row */}
          <div className="mt-2 flex items-center gap-2 min-w-0">
            {subtitle ?? (isEditable ? (
              <p className="min-w-0 text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">{t('translib.page')} {pageNumber}</p>
            ) : null)}
            {isEditable && (
              <button
                onClick={handleSave}
                disabled={!lookupResult || isLookupLoading}
                className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-accent-light hover:text-accent disabled:cursor-not-allowed disabled:opacity-30"
                aria-label={t('dict.saveToLibrary')}
                title={t('dict.saveToLibrary')}
              >
                <BookmarkPlus size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Body */}
        <div className="px-5 py-5 overflow-y-auto max-h-[min(33rem,calc(100vh-12rem))] lg:min-h-0 lg:flex-1 lg:max-h-none">
          <DictResultBody
            t={t}
            lookupResult={lookupResult}
            isLoading={isLookupLoading}
            lookupError={lookupError}
            canUseAiLookup={canUseAiLookup && !hasDictionaries}
            activeDictionaryId={isAiMode ? undefined : selectedDictId}
            onUseAiLookup={handleAiLookup}
            dictPanelRef={dictPanelRef}
            footer={readOnly
              ? readOnlyFooter
              : lookupResult ? (
                <div className="relative">
                  <input
                    type="text"
                    placeholder={t('dict.addNote')}
                    className="w-full text-xs px-3 py-2 bg-bg border border-border rounded-xl focus:outline-none focus:ring-1 focus:ring-accent/30 transition-all"
                    value={userNote}
                    onChange={(event) => setUserNote(event.target.value)}
                    onKeyDown={(event) => event.key === 'Enter' && handleSave()}
                  />
                </div>
              ) : null
            }
          />
        </div>
      </div>
    </motion.div>
  );
}
