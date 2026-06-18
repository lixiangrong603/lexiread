import { useMemo } from 'react';
import type { Book, LookupResult, VocabEntry } from '../../types';
import { DictionaryPanel } from './DictionaryPanel';

const DESKTOP_PANEL_WIDTH = 352;

type DesktopPanelSide = 'left' | 'right';

interface PanelPosition {
  top: number;
  left?: number;
}

interface SavedVocabLookupPanelProps {
  entry: VocabEntry;
  language: Book['language'];
  position: PanelPosition;
  maxPanelHeight?: number;
  onClose: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  contextLabel?: string;
  zIndexClassName?: string;
}

function clampPanelOffset(value: number, min: number, max: number) {
  if (max <= min) return min;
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

  if (!isDesktop) return { top };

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

function buildInitialResult(entry: VocabEntry): LookupResult {
  return {
    word: entry.word,
    definition: entry.definition,
    example: entry.example,
    example_translation: entry.exampleTranslation,
    source: entry.lookupSource ?? 'dictionary',
    matchedTerm: entry.matchedTerm,
  };
}

export function SavedVocabLookupPanel({
  entry,
  language,
  position,
  maxPanelHeight,
  onClose,
  onMouseEnter,
  onMouseLeave,
  contextLabel = 'Saved word',
  zIndexClassName = 'z-[199]',
}: SavedVocabLookupPanelProps) {
  const subtitleParts = useMemo(() => [
    typeof entry.pageNumber === 'number' ? `Page ${entry.pageNumber}` : null,
    contextLabel,
  ].filter(Boolean), [entry.pageNumber, contextLabel]);

  const footer = useMemo(() => (
    <div className="space-y-3">
      <p className="text-[10px] text-text-muted font-bold uppercase tracking-widest pt-1 border-t border-border/40">
        {typeof entry.pageNumber === 'number' ? `Page ${entry.pageNumber} · ` : ''}
        {new Date(entry.savedAt).toLocaleDateString()}
      </p>
    </div>
  ), [entry.pageNumber, entry.savedAt]);

  const initialResult = useMemo(() => buildInitialResult(entry), [entry]);

  return (
    <DictionaryPanel
      word={entry.word}
      language={language}
      panelTop={position.top}
      panelLeft={position.left}
      maxPanelHeight={maxPanelHeight}
      onClose={onClose}
      readOnly
      initialResult={initialResult}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      zIndexClassName={zIndexClassName}
      subtitle={
        <p className="min-w-0 text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">
          {subtitleParts.join(' · ')}
        </p>
      }
      readOnlyFooter={footer}
      lookupWord={initialResult.matchedTerm && initialResult.matchedTerm !== entry.word
        ? initialResult.matchedTerm
        : entry.word}
    />
  );
}
