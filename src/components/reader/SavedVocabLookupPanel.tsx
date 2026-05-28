import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { Loader2, X } from 'lucide-react';
import type { Book, LookupResult, VocabEntry } from '../../types';

const DESKTOP_PANEL_WIDTH = 352;
const hoverLookupCache = new Map<string, LookupResult>();

type DesktopPanelSide = 'left' | 'right';

interface PanelPosition {
  top: number;
  left?: number;
}

interface SavedVocabLookupPanelProps {
  entry: VocabEntry;
  language: Book['language'];
  position: PanelPosition;
  onClose: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  contextLabel?: string;
  zIndexClassName?: string;
}

function applyConjugationCollapse(container: HTMLElement): () => void {
  const verbBlocks = Array.from(container.querySelectorAll<HTMLElement>('.content-verb'));
  verbBlocks.forEach((block) => { block.style.display = 'none'; });

  const handlers: Array<[HTMLElement, EventListener]> = [];
  const labelBtns = Array.from(container.querySelectorAll<HTMLElement>('.labelbtn'));
  labelBtns.forEach((btn) => {
    let verbBlock: HTMLElement | null = null;
    let sibling = btn.nextElementSibling as HTMLElement | null;
    while (sibling) {
      if (sibling.classList.contains('content-verb')) {
        verbBlock = sibling;
        break;
      }
      sibling = sibling.nextElementSibling as HTMLElement | null;
    }
    if (!verbBlock) {
      const parent = btn.parentElement;
      let parentSibling = parent?.nextElementSibling as HTMLElement | null;
      while (parentSibling) {
        if (parentSibling.classList.contains('content-verb')) {
          verbBlock = parentSibling;
          break;
        }
        parentSibling = parentSibling.nextElementSibling as HTMLElement | null;
      }
    }
    if (verbBlock) {
      const toggle: EventListener = () => {
        verbBlock.style.display = verbBlock.style.display === 'none' ? '' : 'none';
      };
      btn.addEventListener('click', toggle);
      handlers.push([btn, toggle]);
    }
  });

  return () => handlers.forEach(([btn, handler]) => btn.removeEventListener('click', handler));
}

function clampPanelOffset(value: number, min: number, max: number) {
  if (max <= min) {
    return min;
  }
  return Math.min(Math.max(value, min), max);
}

export function getLookupPanelPosition(
  anchorRect?: DOMRect | null,
  containerRect?: DOMRect | null,
  desktopSide: DesktopPanelSide = 'right',
) {
  const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const isDesktop = viewportWidth >= 1024;
  const panelHeight = isDesktop
    ? Math.min(640, Math.max(viewportHeight - 128, 320))
    : Math.min(608, Math.max(viewportHeight - 112, 280));
  const top = clampPanelOffset(
    (anchorRect?.top ?? 96) - 24,
    80,
    viewportHeight - panelHeight - 24,
  );

  if (!isDesktop) {
    return { top };
  }

  const desktopLeft = desktopSide === 'left'
    ? clampPanelOffset(
        (anchorRect?.left ?? viewportWidth - DESKTOP_PANEL_WIDTH - 24) - DESKTOP_PANEL_WIDTH - 24,
        24,
        viewportWidth - DESKTOP_PANEL_WIDTH - 24,
      )
    : clampPanelOffset(
        (containerRect?.right ?? 0) + 32,
        24,
        viewportWidth - DESKTOP_PANEL_WIDTH - 24,
      );

  return { top, left: desktopLeft };
}

function buildFallbackLookupResult(entry: VocabEntry): LookupResult {
  return {
    word: entry.word,
    definition: entry.definition,
    example: entry.example,
    example_translation: entry.exampleTranslation,
    source: entry.lookupSource ?? 'dictionary',
    matchedTerm: entry.matchedTerm,
  };
}

async function requestLookup(word: string, language: Book['language'], mode: 'dictionary' | 'ai' = 'dictionary') {
  const response = await fetch('/api/lookup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ word, language, mode }),
  });

  const payload = await response.json() as LookupResult & { error?: string; code?: string; canUseAi?: boolean };
  return { response, payload };
}

export function SavedVocabLookupPanel({
  entry,
  language,
  position,
  onClose,
  onMouseEnter,
  onMouseLeave,
  contextLabel = 'Saved word',
  zIndexClassName = 'z-[199]',
}: SavedVocabLookupPanelProps) {
  const [lookupResult, setLookupResult] = useState<LookupResult>(() => buildFallbackLookupResult(entry));
  const [isLookupLoading, setIsLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [canUseAiLookup, setCanUseAiLookup] = useState(false);
  const dictPanelRef = useRef<HTMLDivElement>(null);
  const requestIdRef = useRef(0);

  const fallbackLookupResult = useMemo(() => buildFallbackLookupResult(entry), [entry]);
  const cacheKey = useMemo(() => `${language}:${entry.word.trim().toLowerCase()}`, [entry.word, language]);

  useEffect(() => {
    const container = dictPanelRef.current;
    if (!container || !lookupResult.details) {
      return;
    }
    return applyConjugationCollapse(container);
  }, [lookupResult.details]);

  const performLookup = useCallback(async (mode: 'dictionary' | 'ai' = 'dictionary') => {
    const currentRequestId = ++requestIdRef.current;
    setIsLookupLoading(true);
    setLookupError('');
    if (mode === 'dictionary') {
      setCanUseAiLookup(false);
    }

    try {
      const { response, payload } = await requestLookup(entry.word, language, mode);
      if (currentRequestId !== requestIdRef.current) {
        return;
      }

      if (!response.ok) {
        if (payload.code === 'DICTIONARY_NOT_FOUND') {
          setLookupError(payload.error || 'No local dictionary result found for this word.');
          setCanUseAiLookup(Boolean(payload.canUseAi));
          return;
        }
        throw new Error(payload.error || 'Lookup failed.');
      }

      hoverLookupCache.set(cacheKey, payload as LookupResult);
      setLookupResult(payload as LookupResult);
      setCanUseAiLookup(false);
    } catch (error) {
      if (currentRequestId !== requestIdRef.current) {
        return;
      }
      setLookupError(error instanceof Error ? error.message : 'Lookup failed.');
    } finally {
      if (currentRequestId === requestIdRef.current) {
        setIsLookupLoading(false);
      }
    }
  }, [cacheKey, entry.word, language]);

  useEffect(() => {
    setLookupResult(fallbackLookupResult);
    setLookupError('');
    setCanUseAiLookup(false);
    setIsLookupLoading(false);

    const cached = hoverLookupCache.get(cacheKey);
    if (cached) {
      setLookupResult(cached);
      return;
    }

    void performLookup('dictionary');

    return () => {
      requestIdRef.current += 1;
    };
  }, [cacheKey, fallbackLookupResult, performLookup]);

  const subtitleParts = [
    typeof entry.pageNumber === 'number' ? `Page ${entry.pageNumber}` : null,
    contextLabel,
  ].filter(Boolean);

  return (
    <motion.div
      initial={{ opacity: 0, x: 28, y: 16 }}
      animate={{ opacity: 1, x: 0, y: 0 }}
      exit={{ opacity: 0, x: 28, y: 16 }}
      style={{
        top: `${position.top}px`,
        ...(typeof position.left === 'number' ? { left: `${position.left}px` } : {}),
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={`fixed right-4 ${zIndexClassName} w-[min(24rem,calc(100vw-1.5rem))] max-h-[min(38rem,calc(100vh-7rem))] md:right-6 lg:right-auto lg:w-[22rem] lg:h-[min(40rem,calc(100vh-8rem))] lg:max-h-none`}
    >
      <div className="bg-surface rounded-2xl shadow-2xl border border-accent/20 overflow-hidden backdrop-blur lg:flex lg:h-full lg:flex-col">
        <div className="flex items-center justify-between mb-3 gap-3 border-b border-bg px-5 py-4 bg-bg/60">
          <div className="flex-1 min-w-0 pr-2">
            <h3 className="text-xl font-bold font-serif text-accent leading-tight truncate">
              {entry.word}
            </h3>
            {subtitleParts.length > 0 ? (
              <p className="mt-1 text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">
                {subtitleParts.join(' · ')}
              </p>
            ) : null}
          </div>
          <button
            onClick={onClose}
            className="text-text-muted hover:text-text-primary transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        <div className="px-5 py-5 overflow-y-auto max-h-[min(33rem,calc(100vh-12rem))] lg:min-h-0 lg:flex-1 lg:max-h-none">
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <span className="px-2.5 py-1 rounded-full bg-bg text-[10px] font-bold uppercase tracking-[0.16em] text-text-secondary">
                {lookupResult.source === 'dictionary' ? 'Local Dictionary' : 'AI Lookup'}
              </span>
              {lookupResult.matchedTerm && lookupResult.matchedTerm !== lookupResult.word ? (
                <span className="text-[10px] text-text-muted">Matched {lookupResult.matchedTerm}</span>
              ) : null}
            </div>

            {isLookupLoading && !lookupResult.details ? (
              <div className="inline-flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">
                <Loader2 size={12} className="animate-spin text-accent" />
                Loading full dictionary entry
              </div>
            ) : null}

            {!lookupResult.details ? (
              <div className="bg-bg p-3 rounded-lg border-l-4 border-accent">
                <p className="text-sm font-bold text-text-primary leading-tight">{lookupResult.definition}</p>
              </div>
            ) : null}

            {lookupResult.details ? (
              <div
                ref={dictPanelRef}
                className="dict-html"
                dangerouslySetInnerHTML={{ __html: lookupResult.details }}
              />
            ) : null}

            {lookupResult.example ? (
              <div className="space-y-1">
                <p className="text-[10px] font-bold text-text-muted uppercase tracking-tight">Example</p>
                <p className="text-sm italic text-text-primary leading-snug">"{lookupResult.example}"</p>
                {lookupResult.example_translation ? (
                  <p className="text-xs text-text-secondary">{lookupResult.example_translation}</p>
                ) : null}
              </div>
            ) : null}

            {lookupError && !lookupResult.details ? (
              <p className="text-[11px] text-text-muted leading-relaxed">{lookupError}</p>
            ) : null}

            {canUseAiLookup ? (
              <button
                onClick={() => void performLookup('ai')}
                className="inline-flex items-center justify-center px-3 py-2 rounded-full bg-accent text-white text-[11px] font-bold tracking-wide hover:bg-accent/90 transition-colors"
              >
                Use AI Lookup
              </button>
            ) : null}

            <p className="text-[10px] text-text-muted font-bold uppercase tracking-widest pt-1 border-t border-border/40">
              {typeof entry.pageNumber === 'number' ? `Page ${entry.pageNumber} · ` : ''}
              {new Date(entry.savedAt).toLocaleDateString()}
            </p>
          </div>
        </div>
      </div>
    </motion.div>
  );
}