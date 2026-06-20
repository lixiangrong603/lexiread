import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bookmark, ChevronLeft, ChevronRight, Loader2, X } from 'lucide-react';
import type {
  Book,
  JumpTarget,
  ParsedBookContent,
  ReaderBookmark,
  ReadingNote,
  TranslatedSentence,
  VocabEntry,
} from '../../types';
import { ReaderFloatingControls } from './ReaderFloatingControls';
import { SavedVocabLookupPanel, getLookupPanelPosition } from './SavedVocabLookupPanel';
import { DictionaryPanel } from './DictionaryPanel';
import { TranslationPanel } from './TranslationPanel';
import { ReflectionPanel } from './ReflectionPanel';
import { buildSentenceHighlightKey, buildHighlightMap, buildHighlightRegex, normalizeChar } from './highlightUtils';
import { useLanguage } from '../../context/LanguageContext';

interface PdfLayoutReaderProps {
  book: Book;
  savedVocab: VocabEntry[];
  savedTranslations: TranslatedSentence[];
  savedNotes?: ReadingNote[];
  onSaveVocab: (entry: VocabEntry) => void;
  onSaveTranslation: (entry: TranslatedSentence) => void;
  onDeleteTranslation: (id: string) => void;
  onUpdateBook: (book: Book) => void;
  onSaveReflection: (note: ReadingNote) => void;
  jumpToVocab?: JumpTarget | null;
  onJumpToVocabHandled?: () => void;
}

interface SelectionState {
  word: string;
  originalTextWord: string;
  pageNumber: number;
  context: string;
  panelTop: number;
  panelLeft?: number;
}

function normalizeContent(parsed: ParsedBookContent): ParsedBookContent {
  return {
    ...parsed,
    toc: parsed.toc ?? [],
    bookmarks: parsed.bookmarks ?? [],
  };
}

function buildBookmarkPreview(pageNumber: number) {
  return `Jump back to page ${pageNumber}`;
}

function sanitizeSelectedWord(selectedText: string) {
  return selectedText
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function findJumpTargetHighlight(container: HTMLElement, entry: JumpTarget) {
  const preferredTerms = [entry.originalWord, entry.matchedTerm, entry.word]
    .filter((term): term is string => Boolean(term && term.trim()))
    .map((term) => sanitizeSelectedWord(term).toLowerCase())
    .filter(Boolean);

  const highlights = Array.from(container.querySelectorAll<HTMLElement>('.pdf-saved-vocab-highlight, .vocab-highlight'));
  const vocabTarget = highlights.find((highlight) => {
    const text = sanitizeSelectedWord(highlight.textContent ?? '').toLowerCase();
    return preferredTerms.includes(text);
  });

  if (vocabTarget) {
    return { element: vocabTarget, kind: 'vocab' as const };
  }

  // Search note-underline elements for reflection/note targets
  const noteUnderlines = Array.from(container.querySelectorAll<HTMLElement>('.pdf-note-underline, .reflection-inline'));
  const noteTarget = noteUnderlines.find((node) => {
    const nodeText = (node.textContent ?? '').trim().toLowerCase();
    return preferredTerms.some((term) => nodeText.includes(term));
  });
  if (noteTarget) {
    return { element: noteTarget, kind: 'sentence' as const };
  }

  const sentenceKey = buildSentenceHighlightKey(entry.word ?? '');
  if (!sentenceKey) {
    return null;
  }

  const sentenceFragments = Array.from(container.querySelectorAll<HTMLElement>('.pdf-saved-sentence-highlight[data-sentence-text]'));
  const directSentenceFragment = sentenceFragments.find((fragment) => fragment.dataset.sentenceText === sentenceKey);
  if (directSentenceFragment) {
    return { element: directSentenceFragment, kind: 'sentence' as const };
  }

  const textSpans = Array.from(container.querySelectorAll<HTMLElement>('span:not([data-pdf-highlight-fragment="true"])'));
  const exactSentenceSpan = textSpans.find((span) => buildSentenceHighlightKey(span.textContent ?? '') === sentenceKey);
  if (exactSentenceSpan) {
    return { element: exactSentenceSpan, kind: 'sentence' as const };
  }

  const sentencePrefix = sentenceKey.slice(0, 48).trim();
  const prefixMatch = textSpans.find((span) => {
    const text = buildSentenceHighlightKey(span.textContent ?? '');
    return text.length >= 5 && sentencePrefix.includes(text);
  });
  if (prefixMatch) {
    return { element: prefixMatch, kind: 'sentence' as const };
  }

  const anchorTokens: string[] = sentenceKey.match(/[\p{L}\p{N}'’-]+/gu) ?? [];
  const anchorToken = anchorTokens.find((token) => token.length >= 4) ?? anchorTokens[0] ?? '';
  if (!anchorToken) {
    return null;
  }

  const tokenMatch = textSpans.find((span) => {
    const text = buildSentenceHighlightKey(span.textContent ?? '');
    return text.length >= 3 && (text.includes(anchorToken) || anchorToken.includes(text));
  });

  return tokenMatch ? { element: tokenMatch, kind: 'sentence' as const } : null;
}

interface PdfInteractiveCanvasPageProps {
  bookId: string;
  pageNumber: number;
  highlightMap: Map<string, VocabEntry>;
  sentenceHighlightMap: Map<string, TranslatedSentence>;
  savedTranslations?: TranslatedSentence[];
  savedNotes?: ReadingNote[];
  jumpToVocab?: JumpTarget | null;
  onJumpToVocabHandled?: () => void;
  onHighlightClick?: (entry: VocabEntry, rect: DOMRect) => void;
  onSentenceClick?: (entry: TranslatedSentence, rect: DOMRect) => void;
  onNoteClick?: (notes: ReadingNote[], element: HTMLElement) => void;
  onMouseUp: () => void;
}

interface PdfCollapsedTextIndex {
  text: string;
  rawStartByIndex: number[];
  rawEndByIndex: number[];
}

interface PdfWordRange {
  start: number;
  end: number;
  vocabWord: string;
}

interface PdfSentenceRange {
  start: number;
  end: number;
  sentenceKey: string;
}

interface PdfNoteRange {
  start: number;
  end: number;
  notes: ReadingNote[];
}

interface PdfTextSpanRecord {
  span: HTMLSpanElement;
  rawText: string;
  start: number;
  end: number;
}

function extractSelectedTextFromPdfSpans(selection: Selection, textLayer: HTMLElement): string {
  const range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  if (!range) return '';

  const spans = getPdfTextSpans(textLayer);
  if (spans.length === 0) return '';

  const selectedSpans: HTMLSpanElement[] = [];
  for (const span of spans) {
    if (range.intersectsNode(span)) {
      selectedSpans.push(span);
    }
  }

  if (selectedSpans.length === 0) return '';

  const parts: string[] = [(selectedSpans[0].textContent ?? '').trimStart()];
  for (let i = 1; i < selectedSpans.length; i++) {
    const prev = selectedSpans[i - 1].textContent ?? '';
    const curr = selectedSpans[i].textContent ?? '';
    if (curr && !curr.startsWith(' ') && !prev.endsWith(' ')) {
      parts.push(' ');
    }
    parts.push(curr);
  }

  const last = parts[parts.length - 1] ?? '';
  parts[parts.length - 1] = last.trimEnd();

  return parts.join('').replace(/\s+/g, ' ').trim();
}

function getPdfTextSpans(container: HTMLElement) {
  const direct = Array.from(container.children).filter(
    (child): child is HTMLSpanElement => child instanceof HTMLSpanElement && !child.classList.contains('markedContent'),
  );
  if (direct.length > 0) {
    return direct;
  }
  // pdfjs may nest text spans inside .markedContent grouping divs
  return Array.from(container.querySelectorAll<HTMLSpanElement>('.markedContent > span:not(.markedContent)'));
}

function resetPdfTextDecorations(container: HTMLElement) {
  container.querySelectorAll('.pdf-reflection-indicator').forEach((indicator) => indicator.remove());

  for (const span of getPdfTextSpans(container)) {
    if (span.dataset.pdfHighlightOriginalText !== undefined) {
      span.textContent = span.dataset.pdfHighlightOriginalText;
      delete span.dataset.pdfHighlightOriginalText;
    }

    span.classList.remove(
      'pdf-saved-vocab-highlight',
      'pdf-saved-vocab-highlight-jump',
      'pdf-saved-sentence-highlight',
      'pdf-saved-sentence-highlight-jump',
    );
    delete span.dataset.vocabWord;
    delete span.dataset.sentenceText;
  }
}

function buildPdfCollapsedTextIndex(rawText: string): PdfCollapsedTextIndex {
  const normalizedChars: string[] = [];
  const rawStartByIndex: number[] = [];
  const rawEndByIndex: number[] = [];
  let pendingWhitespaceStart: number | null = null;

  for (let index = 0; index < rawText.length; index += 1) {
    const character = normalizeChar(rawText[index]);

    if (/\s/u.test(character)) {
      if (pendingWhitespaceStart === null) {
        pendingWhitespaceStart = index;
      }
      continue;
    }

    if (pendingWhitespaceStart !== null && normalizedChars.length > 0) {
      normalizedChars.push(' ');
      rawStartByIndex.push(pendingWhitespaceStart);
      rawEndByIndex.push(index);
      pendingWhitespaceStart = null;
    }

    normalizedChars.push(character.toLowerCase());
    rawStartByIndex.push(index);
    rawEndByIndex.push(index + 1);
  }

  return {
    text: normalizedChars.join(''),
    rawStartByIndex,
    rawEndByIndex,
  };
}

function findPdfCollapsedTextRanges(index: PdfCollapsedTextIndex, text: string, matchAll = true) {
  const normalizedText = buildSentenceHighlightKey(text);
  if (!normalizedText) {
    return [] as Array<{ start: number; end: number }>;
  }

  const ranges: Array<{ start: number; end: number }> = [];
  let searchFrom = 0;

  while (searchFrom <= index.text.length - normalizedText.length) {
    const matchIndex = index.text.indexOf(normalizedText, searchFrom);
    if (matchIndex === -1) {
      break;
    }

    const rawStart = index.rawStartByIndex[matchIndex];
    const rawEnd = index.rawEndByIndex[matchIndex + normalizedText.length - 1];
    if (rawStart !== undefined && rawEnd !== undefined && rawEnd > rawStart) {
      ranges.push({ start: rawStart, end: rawEnd });
    }

    searchFrom = matchAll ? matchIndex + normalizedText.length : matchIndex + 1;
    if (!matchAll) {
      break;
    }
  }

  return ranges;
}

function buildPdfWordRanges(rawText: string, highlightMap: Map<string, VocabEntry>, highlightRegex: RegExp | null) {
  if (!highlightRegex || !rawText.trim()) {
    return [] as PdfWordRange[];
  }

  highlightRegex.lastIndex = 0;

  return Array.from(rawText.matchAll(highlightRegex)).flatMap<PdfWordRange>((match) => {
    const matchedText = match[0] ?? '';
    const matchIndex = match.index ?? -1;
    if (!matchedText || matchIndex < 0) {
      return [];
    }

    const vocabWord = sanitizeSelectedWord(matchedText).toLowerCase();
    if (!vocabWord || !highlightMap.has(vocabWord)) {
      return [];
    }

    return [{ start: matchIndex, end: matchIndex + matchedText.length, vocabWord }];
  });
}

function buildPdfSentenceRanges(index: PdfCollapsedTextIndex, savedTranslations: TranslatedSentence[]) {
  return savedTranslations.flatMap<PdfSentenceRange>((entry) => {
    const sentenceKey = buildSentenceHighlightKey(entry.text);
    if (!sentenceKey) {
      return [];
    }

    return findPdfCollapsedTextRanges(index, entry.text).map((range) => ({
      ...range,
      sentenceKey,
    }));
  });
}

function buildPdfNoteRanges(index: PdfCollapsedTextIndex, savedNotes: ReadingNote[]) {
  const groupedRanges = new Map<string, PdfNoteRange>();

  for (const note of savedNotes) {
    const quotedText = note.quotedText?.trim();
    if (!quotedText) {
      continue;
    }

    const [range] = findPdfCollapsedTextRanges(index, quotedText, false);
    if (!range) {
      continue;
    }

    const key = `${range.start}:${range.end}`;
    const existingRange = groupedRanges.get(key);
    if (existingRange) {
      existingRange.notes.push(note);
      continue;
    }

    groupedRanges.set(key, {
      ...range,
      notes: [note],
    });
  }

  return [...groupedRanges.values()].sort((left, right) => left.start - right.start || left.end - right.end);
}

function applyPdfTextDecorations(
  container: HTMLElement,
  highlightMap: Map<string, VocabEntry>,
  savedTranslations: TranslatedSentence[],
  savedNotes: ReadingNote[],
  onNoteClick?: (notes: ReadingNote[], element: HTMLElement) => void,
) {
  resetPdfTextDecorations(container);

  const spans = getPdfTextSpans(container);
  if (spans.length === 0) {
    return;
  }

  const highlightRegex = buildHighlightRegex([...highlightMap.keys()]);
  const spanRecords: PdfTextSpanRecord[] = [];
  let offset = 0;

  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    const rawText = span.textContent ?? '';
    if (i > 0 && rawText && !rawText.startsWith(' ') && !spanRecords[i - 1].rawText.endsWith(' ')) {
      // Insert a synthetic separator so cross-span sentences match the selected text
      offset += 1;
    }
    const start = offset;
    offset += rawText.length;
    spanRecords.push({ span, rawText, start, end: offset });
  }

  const parts: string[] = [];
  for (let i = 0; i < spanRecords.length; i += 1) {
    if (i > 0 && spanRecords[i].start > spanRecords[i - 1].end) {
      parts.push(' ');
    }
    parts.push(spanRecords[i].rawText);
  }
  const fullText = parts.join('');
  const searchIndex = buildPdfCollapsedTextIndex(fullText);
  const sentenceRanges = buildPdfSentenceRanges(searchIndex, savedTranslations);
  const noteRanges = buildPdfNoteRanges(searchIndex, savedNotes);

  for (const record of spanRecords) {
    const wordRanges = buildPdfWordRanges(record.rawText, highlightMap, highlightRegex);
    const sentenceRangesInSpan = sentenceRanges
      .filter((range) => range.start < record.end && range.end > record.start)
      .map((range) => ({
        start: Math.max(range.start, record.start) - record.start,
        end: Math.min(range.end, record.end) - record.start,
        sentenceKey: range.sentenceKey,
      }));
    const noteRangesInSpan = noteRanges
      .filter((range) => range.start < record.end && range.end > record.start)
      .map((range) => ({
        start: Math.max(range.start, record.start) - record.start,
        end: Math.min(range.end, record.end) - record.start,
        notes: range.notes,
      }));

    if (wordRanges.length === 0 && sentenceRangesInSpan.length === 0 && noteRangesInSpan.length === 0) {
      continue;
    }

    const boundaries = new Set<number>([0, record.rawText.length]);
    for (const range of wordRanges) {
      boundaries.add(range.start);
      boundaries.add(range.end);
    }
    for (const range of sentenceRangesInSpan) {
      boundaries.add(range.start);
      boundaries.add(range.end);
    }
    for (const range of noteRangesInSpan) {
      boundaries.add(range.start);
      boundaries.add(range.end);
    }

    const sortedBoundaries = [...boundaries].sort((left, right) => left - right);
    const fragment = document.createDocumentFragment();

    for (let boundaryIndex = 0; boundaryIndex < sortedBoundaries.length - 1; boundaryIndex += 1) {
      const segmentStart = sortedBoundaries[boundaryIndex];
      const segmentEnd = sortedBoundaries[boundaryIndex + 1];
      if (segmentEnd <= segmentStart) {
        continue;
      }

      const segmentText = record.rawText.slice(segmentStart, segmentEnd);
      if (!segmentText) {
        continue;
      }

      const activeWordRange = wordRanges.find((range) => segmentStart >= range.start && segmentEnd <= range.end) ?? null;
      const activeSentenceRange = sentenceRangesInSpan.find((range) => segmentStart >= range.start && segmentEnd <= range.end) ?? null;
      const activeNoteRanges = noteRangesInSpan.filter((range) => range.start < segmentEnd && range.end > segmentStart);

      if (!activeWordRange && !activeSentenceRange && activeNoteRanges.length === 0) {
        fragment.appendChild(document.createTextNode(segmentText));
      } else {
        const decoratedSpan = document.createElement('span');
        decoratedSpan.dataset.pdfHighlightFragment = 'true';
        decoratedSpan.textContent = segmentText;

        if (activeWordRange) {
          decoratedSpan.classList.add('pdf-saved-vocab-highlight');
          decoratedSpan.dataset.vocabWord = activeWordRange.vocabWord;
        }

        if (activeSentenceRange) {
          decoratedSpan.classList.add('pdf-saved-sentence-highlight');
          decoratedSpan.dataset.sentenceText = activeSentenceRange.sentenceKey;
        }

        if (activeNoteRanges.length > 0) {
          decoratedSpan.classList.add('pdf-note-underline');
          const allNotes = activeNoteRanges.flatMap((r) => r.notes);
          decoratedSpan.addEventListener('click', (e) => {
            e.stopPropagation();
            onNoteClick(allNotes, decoratedSpan);
          });
        }

        fragment.appendChild(decoratedSpan);
      }
    }

    record.span.dataset.pdfHighlightOriginalText = record.rawText;
    record.span.replaceChildren(fragment);
  }
}

function PdfInteractiveCanvasPage({
  bookId,
  pageNumber,
  highlightMap,
  sentenceHighlightMap,
  savedTranslations = [],
  savedNotes = [],
  jumpToVocab = null,
  onJumpToVocabHandled,
  onHighlightClick,
  onSentenceClick,
  onNoteClick,
  onMouseUp,
}: PdfInteractiveCanvasPageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const pdfDocumentRef = useRef<any>(null);
  const [isRendering, setIsRendering] = useState(true);
  const [renderError, setRenderError] = useState('');
  const [pageSize, setPageSize] = useState({ width: 0, height: 0 });
  const jumpHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedTranslationsRef = useRef(savedTranslations);
  savedTranslationsRef.current = savedTranslations;
  const savedNotesRef = useRef(savedNotes);
  savedNotesRef.current = savedNotes;

  useEffect(() => {
    return () => {
      if (jumpHighlightTimerRef.current) {
        clearTimeout(jumpHighlightTimerRef.current);
      }
      if (pdfDocumentRef.current) {
        void pdfDocumentRef.current.destroy();
        pdfDocumentRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (pdfDocumentRef.current) {
      void pdfDocumentRef.current.destroy();
      pdfDocumentRef.current = null;
    }
  }, [bookId]);

  useEffect(() => {
    const textLayer = textLayerRef.current;
    if (!textLayer) {
      return;
    }

    applyPdfTextDecorations(
      textLayer,
      highlightMap,
      savedTranslations,
      savedNotes,
      onNoteClick,
    );
  }, [highlightMap, onNoteClick, pageNumber, savedNotes, savedTranslations]);

  useEffect(() => {
    const textLayer = textLayerRef.current;
    if (!textLayer || !onHighlightClick) {
      return;
    }

    const handleClick = (event: MouseEvent) => {
      const target = event.target instanceof Element
        ? event.target.closest<HTMLElement>('.pdf-saved-vocab-highlight[data-vocab-word]')
        : null;
      if (!target || !textLayer.contains(target)) {
        return;
      }

      const key = target.dataset.vocabWord?.toLowerCase();
      const entry = key ? highlightMap.get(key) : undefined;
      if (!entry) {
        return;
      }

      event.stopPropagation();
      onHighlightClick(entry, target.getBoundingClientRect());
    };

    textLayer.addEventListener('click', handleClick);

    return () => {
      textLayer.removeEventListener('click', handleClick);
    };
  }, [highlightMap, onHighlightClick, pageNumber]);

  useEffect(() => {
    const textLayer = textLayerRef.current;
    if (!textLayer || !onSentenceClick) {
      return;
    }

    const handleClick = (event: MouseEvent) => {
      const target = event.target instanceof Element
        ? event.target.closest<HTMLElement>('.pdf-saved-sentence-highlight[data-sentence-text]')
        : null;
      if (!target || !textLayer.contains(target)) {
        return;
      }

      const sentenceKey = target.dataset.sentenceText;
      const entry = sentenceKey ? sentenceHighlightMap.get(sentenceKey) : undefined;
      if (!entry) {
        return;
      }

      event.stopPropagation();
      onSentenceClick(entry, target.getBoundingClientRect());
    };

    textLayer.addEventListener('click', handleClick);

    return () => {
      textLayer.removeEventListener('click', handleClick);
    };
  }, [sentenceHighlightMap, onSentenceClick, pageNumber]);

  useEffect(() => {
    if (!jumpToVocab || isRendering || renderError) {
      return;
    }

    const textLayer = textLayerRef.current;
    if (!textLayer) {
      return;
    }

    const targetMatch = findJumpTargetHighlight(textLayer, jumpToVocab);
    if (!targetMatch) {
      onJumpToVocabHandled?.();
      return;
    }

    const { element: targetHighlight, kind } = targetMatch;
    const jumpClassName = kind === 'sentence' ? 'pdf-saved-sentence-highlight-jump' : 'pdf-saved-vocab-highlight-jump';

    targetHighlight.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    targetHighlight.classList.add(jumpClassName);

    if (jumpHighlightTimerRef.current) {
      clearTimeout(jumpHighlightTimerRef.current);
    }

    jumpHighlightTimerRef.current = setTimeout(() => {
      targetHighlight.classList.remove(jumpClassName);
    }, 1600);

    onJumpToVocabHandled?.();
  }, [isRendering, jumpToVocab, onJumpToVocabHandled, renderError]);

  useEffect(() => {
    let cancelled = false;
    let pageRenderTask: { cancel: () => void } | null = null;

    async function renderPage() {
      setIsRendering(true);
      setRenderError('');

      try {
        const [{ GlobalWorkerOptions, getDocument, TextLayer }, workerModule] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ]);

        GlobalWorkerOptions.workerSrc = workerModule.default;

        if (!pdfDocumentRef.current) {
          const loadingTask = getDocument({ url: `/api/books/${bookId}/file` });
          const loadedDocument = await loadingTask.promise;
          if (cancelled) {
            void loadedDocument.destroy();
            return;
          }
          pdfDocumentRef.current = loadedDocument;
        }

        const pdfDocument = pdfDocumentRef.current;
        const page = await pdfDocument.getPage(pageNumber);
        const viewport = page.getViewport({ scale: 1.35 });

        const canvas = canvasRef.current;
        const textLayer = textLayerRef.current;
        if (!canvas || !textLayer || cancelled) {
          return;
        }

        const scaleFactor = viewport.scale;
        const userUnit = page.userUnit || 1;
        textLayer.style.setProperty('--scale-factor', `${scaleFactor}`);
        textLayer.style.setProperty('--user-unit', `${userUnit}`);
        textLayer.style.setProperty('--total-scale-factor', `${scaleFactor * userUnit}`);
        textLayer.style.setProperty('--scale-round-x', '1px');
        textLayer.style.setProperty('--scale-round-y', '1px');

        const devicePixelRatio = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * devicePixelRatio);
        canvas.height = Math.floor(viewport.height * devicePixelRatio);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        setPageSize({ width: viewport.width, height: viewport.height });

        const context = canvas.getContext('2d');
        if (!context) {
          throw new Error('Canvas context unavailable.');
        }
        context.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);

        const renderTask = page.render({
          canvasContext: context,
          viewport,
        });
        pageRenderTask = renderTask;

        await renderTask.promise;
        if (cancelled || !textLayerRef.current) {
          return;
        }

        textLayer.innerHTML = '';

        const pdfTextLayer = new TextLayer({
          textContentSource: page.streamTextContent(),
          container: textLayer,
          viewport,
        });

        await pdfTextLayer.render();
        applyPdfTextDecorations(
          textLayer,
          highlightMap,
          savedTranslationsRef.current,
          savedNotesRef.current,
          onNoteClick,
        );
      } catch (error) {
        if (!cancelled) {
          setRenderError(error instanceof Error ? error.message : 'Failed to render this PDF page.');
        }
      } finally {
        if (!cancelled) {
          setIsRendering(false);
        }
      }
    }

    void renderPage();

    return () => {
      cancelled = true;
      pageRenderTask?.cancel();
    };
  }, [bookId, highlightMap, pageNumber]);

  return (
    <div className="w-full h-full border-b xl:border-b-0 xl:border-r border-bg bg-[var(--color-reader-canvas)] overflow-auto">
      <div className="p-5 md:p-6 flex items-start justify-center">
        <div className="pdf-page-shell" data-page-number={pageNumber} onMouseUp={onMouseUp}>
          <div className="pdf-page-stage" style={{ width: pageSize.width || undefined, height: pageSize.height || undefined }}>
            <canvas ref={canvasRef} className="pdf-page-canvas" />
            <div ref={textLayerRef} className="pdf-text-layer" />
            {isRendering ? (
              <div className="absolute inset-0 flex items-center justify-center bg-[var(--color-surface-overlay)] text-text-muted text-xs font-bold uppercase tracking-[0.18em]">
                Rendering page...
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {renderError ? (
        <div className="px-6 pb-6 text-center">
          <p className="text-xs text-red-500">{renderError}</p>
        </div>
      ) : null}
    </div>
  );
}

export function PdfLayoutReader({
  book,
  savedVocab,
  savedTranslations,
  savedNotes = [],
  onSaveVocab,
  onSaveTranslation,
  onDeleteTranslation,
  onUpdateBook,
  onSaveReflection,
  jumpToVocab = null,
  onJumpToVocabHandled,
}: PdfLayoutReaderProps) {
  const { t } = useLanguage();
  const [content, setContent] = useState<ParsedBookContent | null>(null);
  const [isLoadingContent, setIsLoadingContent] = useState(true);
  const [contentError, setContentError] = useState('');
  const [pageNumber, setPageNumber] = useState(Math.max(book.currentPage || 1, 1));
  const [noteClick, setNoteClick] = useState<{ notes: ReadingNote[]; top: number; left?: number } | null>(null);
  const [sentenceClick, setSentenceClick] = useState<{ entry: TranslatedSentence; top: number; left?: number } | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  const handleNoteClick = useCallback((notes: ReadingNote[], element: HTMLElement) => {
    setSentenceClick(null);
    setVocabClick(null);
    setSentenceSelection(null);
    setSelectionAction(null);
    const panelPosition = getLookupPanelPosition(
      element.getBoundingClientRect(),
      readerShellRef.current?.getBoundingClientRect(),
    );
    setNoteClick((prev) => {
      const sameNotes = prev && prev.notes.length === notes.length && prev.notes.every((n, i) => n.id === notes[i]?.id);
      return sameNotes ? null : { notes, top: panelPosition.top, left: panelPosition.left };
    });
  }, []);
  const [bookmarkSyncError, setBookmarkSyncError] = useState('');

  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [sentenceSelection, setSentenceSelection] = useState<{ text: string; pageNumber: number; panelTop?: number; panelLeft?: number } | null>(null);
  const [selectionAction, setSelectionAction] = useState<'translate' | 'reflect' | null>(null);
  const [vocabClick, setVocabClick] = useState<{ entry: VocabEntry; panelTop: number; panelLeft?: number } | null>(null);
  const readerShellRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadContent() {
      setIsLoadingContent(true);
      setContentError('');

      try {
        const response = await fetch(`/api/books/${book.id}/content`);
        const payload = await response.json();
        if (!response.ok) {
          throw new Error(payload.error || 'Failed to load stored content.');
        }

        if (!cancelled) {
          setContent(normalizeContent(payload as ParsedBookContent));
        }
      } catch (error) {
        if (!cancelled) {
          setContentError(error instanceof Error ? error.message : 'Failed to load stored content.');
        }
      } finally {
        if (!cancelled) {
          setIsLoadingContent(false);
        }
      }
    }

    loadContent();
    return () => {
      cancelled = true;
    };
  }, [book.id]);

  useEffect(() => {
    setPageNumber(Math.max(book.currentPage || 1, 1));
    setIsSidebarOpen(false);
  }, [book.currentPage, book.id]);

  useEffect(() => {
    setVocabClick(null);
    setSentenceClick(null);
    setNoteClick(null);
  }, [pageNumber]);

  useEffect(() => {
    if (selection || sentenceSelection) {
      setVocabClick(null);
      setSentenceClick(null);
      setNoteClick(null);
    }
  }, [selection, sentenceSelection]);

  useEffect(() => {
    return () => {};
  }, []);

  useEffect(() => {
    if (!jumpToVocab || !content || typeof jumpToVocab.pageNumber !== 'number') {
      return;
    }

    const targetPage = content.pages.find((page) => page.pageNumber === jumpToVocab.pageNumber);
    if (!targetPage) {
      onJumpToVocabHandled?.();
      return;
    }

    if (pageNumber !== targetPage.pageNumber) {
      updatePage(targetPage.pageNumber);
    }
  }, [content, jumpToVocab, onJumpToVocabHandled, pageNumber]);

  const totalPages = useMemo(() => {
    const parsedPages = content?.pages.length ?? 0;
    return Math.max(parsedPages, book.totalPages || 1, 1);
  }, [book.totalPages, content?.pages.length]);

  const bookmarks = content?.bookmarks ?? [];
  const activeBookmark = bookmarks.find((bookmark) => bookmark.pageNumber === pageNumber) ?? null;
  const vocabHighlightMap = useMemo(() => buildHighlightMap(savedVocab), [savedVocab]);
  const pdfHighlightMap = useMemo(() => {
    return new Map([...vocabHighlightMap.entries()].filter(([term]) => !/\s/.test(term)));
  }, [vocabHighlightMap]);

  const sentenceHighlightMap = useMemo(() => {
    const map = new Map<string, TranslatedSentence>();
    for (const entry of savedTranslations) {
      const key = buildSentenceHighlightKey(entry.text);
      if (key) map.set(key, entry);
    }
    return map;
  }, [savedTranslations]);

  const handleVocabClick = useCallback((entry: VocabEntry, rect: DOMRect) => {
    const panelPosition = getLookupPanelPosition(rect, readerShellRef.current?.getBoundingClientRect());
    setVocabClick((prev) => prev?.entry.id === entry.id ? null : { entry, panelTop: panelPosition.top, panelLeft: panelPosition.left });
    setSentenceClick(null);
    setNoteClick(null);
  }, []);

  const handleSentenceClick = useCallback((entry: TranslatedSentence, rect: DOMRect) => {
    const panelPosition = getLookupPanelPosition(rect, readerShellRef.current?.getBoundingClientRect());
    setSentenceClick((prev) => prev?.entry.id === entry.id ? null : { entry, top: panelPosition.top, left: panelPosition.left });
    setVocabClick(null);
    setNoteClick(null);
  }, []);

  const toggleBookmarkSidebar = useCallback(() => {
    setIsSidebarOpen((current) => !current);
  }, []);

  const updatePage = useCallback((nextPageNumber: number) => {
    const clampedPageNumber = Math.min(Math.max(nextPageNumber, 1), totalPages);
    setPageNumber(clampedPageNumber);
    setVocabClick(null);
    setSentenceClick(null);
    setNoteClick(null);
    setSelection(null);
    setSentenceSelection(null);
    setSelectionAction(null);

    onUpdateBook({
      ...book,
      totalPages,
      currentPage: clampedPageNumber,
      status: clampedPageNumber >= totalPages ? 'finished' : 'reading',
      updatedAt: new Date().toISOString(),
    });
  }, [book, onUpdateBook, totalPages]);

  const pageNumberRef = useRef(pageNumber);
  pageNumberRef.current = pageNumber;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && (event.target.tagName === 'INPUT' || event.target.tagName === 'TEXTAREA' || event.target.isContentEditable)) {
        return;
      }

      if (event.key === 'ArrowRight') {
        event.preventDefault();
        updatePage(pageNumberRef.current + 1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        updatePage(pageNumberRef.current - 1);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [updatePage]);

  const persistBookmarks = async (nextBookmarks: ReaderBookmark[], previousBookmarks: ReaderBookmark[]) => {
    setBookmarkSyncError('');
    setContent((current) => current ? { ...current, bookmarks: nextBookmarks } : current);

    try {
      const response = await fetch(`/api/books/${book.id}/bookmarks`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bookmarks: nextBookmarks }),
      });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || 'Failed to save bookmarks.');
      }

      const savedBookmarks = Array.isArray((payload as { bookmarks?: unknown }).bookmarks)
        ? ((payload as { bookmarks?: ReaderBookmark[] }).bookmarks ?? nextBookmarks)
        : nextBookmarks;

      setContent((current) => current ? { ...current, bookmarks: savedBookmarks } : current);
    } catch (error) {
      setContent((current) => current ? { ...current, bookmarks: previousBookmarks } : current);
      setBookmarkSyncError(error instanceof Error ? error.message : 'Failed to save bookmarks.');
    }
  };

  const toggleCurrentPageBookmark = () => {
    if (activeBookmark) {
      const nextBookmarks = bookmarks.filter((bookmark) => bookmark.pageNumber !== pageNumber);
      void persistBookmarks(nextBookmarks, bookmarks);
      return;
    }

    const nextBookmark: ReaderBookmark = {
      id: `bm_${book.id}_${pageNumber}`,
      pageNumber,
      label: `Page ${pageNumber}`,
      preview: buildBookmarkPreview(pageNumber),
      createdAt: new Date().toISOString(),
    };

    const nextBookmarks = [...bookmarks.filter((bookmark) => bookmark.pageNumber !== pageNumber), nextBookmark]
      .sort((left, right) => left.pageNumber - right.pageNumber || left.createdAt.localeCompare(right.createdAt));

    void persistBookmarks(nextBookmarks, bookmarks);
  };

  const floatingControls: never[] = [];

  const removeBookmark = (targetPage: number) => {
    const nextBookmarks = bookmarks.filter((bookmark) => bookmark.pageNumber !== targetPage);
    void persistBookmarks(nextBookmarks, bookmarks);
  };

  const handlePdfSelection = () => {
    const domSelection = window.getSelection();
    const rawText = domSelection?.toString() ?? '';
    const trimmedRaw = rawText.trim();

    if (!trimmedRaw) {
      setSelection(null);
      setSentenceSelection(null);
      setSelectionAction(null);
      return;
    }

    const range = domSelection?.rangeCount ? domSelection.getRangeAt(0) : null;
    const ancestor = range?.commonAncestorContainer ?? null;
    const pageElement = ancestor instanceof Element
      ? ancestor.closest<HTMLElement>('[data-page-number]')
      : ancestor?.parentElement?.closest<HTMLElement>('[data-page-number]');
    const selectedPageNumber = Number(pageElement?.dataset.pageNumber || 0);

    if (!selectedPageNumber || !content) {
      return;
    }

    if (/\s/.test(trimmedRaw)) {
      setSelection(null);
      // Extract text directly from PDF text layer spans so it matches the decoration source
      const textLayer = pageElement?.querySelector<HTMLElement>('.pdf-text-layer') ?? undefined;
      const pdfText = domSelection && textLayer ? extractSelectedTextFromPdfSpans(domSelection, textLayer) : trimmedRaw;
      const selectionText = pdfText || trimmedRaw;
      const panelPosition = getLookupPanelPosition(
        range?.getBoundingClientRect(),
        readerShellRef.current?.getBoundingClientRect(),
      );
      setSentenceSelection({ text: selectionText, pageNumber: selectedPageNumber, panelTop: panelPosition.top, panelLeft: panelPosition.left });
      return;
    }

    const word = sanitizeSelectedWord(trimmedRaw);
    if (!word) {
      return;
    }

    setSentenceSelection(null);
    setSelectionAction(null);

    const page = content.pages.find((item) => item.pageNumber === selectedPageNumber);
    if (!page) {
      return;
    }

    const lowerText = page.text.toLowerCase();
    const lowerWord = word.toLowerCase();
    const matchIndex = lowerText.indexOf(lowerWord);
    const contextStart = matchIndex >= 0 ? Math.max(matchIndex - 90, 0) : 0;
    const contextEnd = matchIndex >= 0
      ? Math.min(matchIndex + word.length + 90, page.text.length)
      : Math.min(page.text.length, 180);

    const panelPosition = getLookupPanelPosition(
      range?.getBoundingClientRect(),
      readerShellRef.current?.getBoundingClientRect(),
    );

    setSelection({
      word,
      originalTextWord: word,
      pageNumber: selectedPageNumber,
      context: page.text.slice(contextStart, contextEnd).trim(),
      panelTop: panelPosition.top,
      panelLeft: panelPosition.left,
    });
  };

  const matchedSavedCount = useMemo(() => {
    return savedVocab.filter((entry) => entry.bookId === book.id).length;
  }, [savedVocab, book.id]);

  const savedSentenceCount = useMemo(() => {
    return savedTranslations.filter((entry) => entry.bookId === book.id).length;
  }, [savedTranslations, book.id]);

  if (isLoadingContent) {
    return (
      <div className="bg-surface border border-border rounded-3xl min-h-[520px] shadow-sm flex items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-text-secondary">
          <Loader2 size={24} className="animate-spin text-accent" />
          <p className="text-xs font-bold uppercase tracking-[0.2em]">Loading PDF</p>
        </div>
      </div>
    );
  }

  if (contentError) {
    return (
      <div className="bg-surface border border-border rounded-3xl min-h-[520px] shadow-sm flex items-center justify-center p-8 text-center">
        <div className="space-y-3 max-w-md">
          <p className="text-sm font-bold text-text-primary">Unable to open this PDF</p>
          <p className="text-xs text-text-secondary leading-relaxed">{contentError}</p>
        </div>
      </div>
    );
  }

  return (
    <div ref={readerShellRef} className="relative lg:h-full">
      <div className="bg-surface border-border rounded-3xl overflow-hidden min-h-[620px] flex flex-col shadow-sm border lg:h-full">
        <div className="px-6 py-5 border-b border-bg bg-bg/30 flex flex-col gap-5 md:px-8 lg:px-10">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-text-muted">
                <span>PDF Layout Reader</span>
                <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                <span>Page {pageNumber}</span>
              </div>
              {bookmarkSyncError ? (
                <p className="text-[11px] text-red-500 mt-2">{bookmarkSyncError}</p>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="range"
              min={1}
              max={Math.max(totalPages, 1)}
              step={1}
              value={Math.min(pageNumber, Math.max(totalPages, 1))}
              onChange={(event) => updatePage(Number(event.target.value))}
              className="flex-1 min-w-0 reader-slider"
              aria-label={t('pdf.readingProgress')}
            />
            <button
              onClick={toggleBookmarkSidebar}
              className={`w-8 h-8 rounded-full border border-border flex items-center justify-center transition-colors ${isSidebarOpen ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg'}`}
              aria-label={isSidebarOpen ? t('reader.hideSidebar') : t('reader.showSidebar')}
            >
              {isSidebarOpen ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
            </button>
            <button
              onClick={toggleCurrentPageBookmark}
              className={`w-8 h-8 rounded-full border border-border flex items-center justify-center transition-colors ${activeBookmark ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg'}`}
              aria-label={activeBookmark ? t('reader.removeBookmark') : t('reader.addBookmark')}
            >
              <Bookmark size={13} fill={activeBookmark ? 'currentColor' : 'none'} />
            </button>
            <span className="text-[11px] text-text-muted tabular-nums flex-shrink-0">{pageNumber}/{totalPages}</span>
            <button
              onClick={() => updatePage(pageNumber - 1)}
              disabled={pageNumber <= 1}
              className="px-2.5 py-1.5 rounded-full border border-border text-[11px] font-bold text-text-secondary disabled:opacity-40 disabled:cursor-not-allowed hover:bg-bg transition-colors flex items-center gap-1 flex-shrink-0"
            >
              <ChevronLeft size={12} />
            </button>
            <button
              onClick={() => updatePage(pageNumber + 1)}
              disabled={pageNumber >= totalPages}
              className="px-2.5 py-1.5 rounded-full bg-accent text-white text-[11px] font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-opacity-90 transition-colors flex items-center gap-1 flex-shrink-0"
            >
              <ChevronRight size={12} />
            </button>
          </div>
        </div>

        <div className="flex flex-1 min-h-0 flex-col lg:flex-row">
          {isSidebarOpen ? (
            <aside className="w-full lg:w-[18rem] xl:w-[20rem] flex-shrink-0 border-b lg:border-b-0 lg:border-r border-bg bg-[var(--color-reader-sidebar)]">
              <div className="flex items-center justify-between gap-3 px-4 py-4 border-b border-bg/80">
                <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-text-muted">{t('pdf.bookmarks')}</p>
                <button
                  onClick={() => setIsSidebarOpen(false)}
                  className="hidden lg:flex w-8 h-8 rounded-full border border-border text-text-secondary hover:text-text-primary hover:bg-surface transition-colors items-center justify-center"
                  aria-label={t('pdf.hideBookmarkSidebar')}
                >
                  <ChevronLeft size={14} />
                </button>
              </div>

              <div className="px-2 py-3 max-h-[18rem] overflow-y-auto lg:max-h-none lg:h-full lg:overflow-y-auto">
                {bookmarks.length > 0 ? (
                  <div className="space-y-2">
                    {bookmarks.map((bookmark) => (
                      <div
                        key={bookmark.id}
                        className={`rounded-2xl border px-3 py-3 transition-colors ${pageNumber === bookmark.pageNumber ? 'border-accent/30 bg-accent-light' : 'border-transparent hover:border-border hover:bg-surface'}`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <button
                            onClick={() => updatePage(bookmark.pageNumber)}
                            className="text-left min-w-0 flex-1"
                          >
                            <p className="text-xs font-semibold text-text-primary">{bookmark.label}</p>
                            <p className="text-[10px] uppercase tracking-[0.16em] text-text-muted mt-1">{t('pdf.page')} {bookmark.pageNumber}</p>
                            <p className="text-xs text-text-secondary mt-2 leading-5">{bookmark.preview || t('pdf.jumpBack')}</p>
                          </button>
                          <button
                            onClick={() => removeBookmark(bookmark.pageNumber)}
                            className="w-8 h-8 rounded-full text-text-muted hover:text-red-500 hover:bg-red-500/10 transition-colors flex items-center justify-center"
                            aria-label={t('pdf.removeBookmarkFor', { page: bookmark.pageNumber })}
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="px-4 py-10 text-center">
                    <p className="text-xs font-medium text-text-muted">{t('pdf.useBookmarkHint')}</p>
                  </div>
                )}
              </div>
            </aside>
          ) : null}

          <div className="flex-1 min-h-0 bg-[var(--color-reader-canvas)] grid grid-cols-1">
            <PdfInteractiveCanvasPage
              bookId={book.id}
              pageNumber={pageNumber}
              highlightMap={pdfHighlightMap}
              sentenceHighlightMap={sentenceHighlightMap}
              savedTranslations={savedTranslations.filter(t => t.pageNumber === pageNumber)}
              savedNotes={savedNotes.filter(n => n.pageNumber === pageNumber)}
              jumpToVocab={jumpToVocab && jumpToVocab.pageNumber === pageNumber ? jumpToVocab : null}
              onJumpToVocabHandled={onJumpToVocabHandled}
              onHighlightClick={handleVocabClick}
              onSentenceClick={handleSentenceClick}
              onNoteClick={handleNoteClick}
              onMouseUp={handlePdfSelection}
            />
          </div>
        </div>
      </div>

      {/* PDF Reflection Tooltip */}
      <AnimatePresence>
        {noteClick && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            className="fixed z-[199] w-[min(22rem,calc(100vw-1.5rem))] bg-surface rounded-2xl shadow-2xl border border-accent/20 p-4 space-y-3 max-h-[60vh] overflow-y-auto"
            style={{
              top: `${noteClick.top}px`,
              left: noteClick.left !== undefined ? `${noteClick.left}px` : undefined,
              right: noteClick.left === undefined ? '1.5rem' : undefined,
            }}
          >
            {noteClick.notes.map((note, i) => (
              <div key={note.id} className={i > 0 ? 'pt-3 border-t border-border/60' : ''}>
                <p className="text-xs text-text-primary leading-relaxed">{note.reflection}</p>
              </div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      <ReaderFloatingControls items={floatingControls} anchorRef={readerShellRef} />

      <AnimatePresence>
        {selection && (
          <DictionaryPanel
            word={selection.word}
            originalTextWord={selection.originalTextWord}
            pageNumber={selection.pageNumber}
            context={selection.context}
            language={book.language}
            bookId={book.id}
            bookTitle={book.title}
            savedVocab={savedVocab}
            panelTop={selection.panelTop}
            panelLeft={selection.panelLeft}
            onSaveVocab={onSaveVocab}
            onClose={() => setSelection(null)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {(sentenceSelection || vocabClick || sentenceClick || noteClick) && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[150]"
            onMouseDown={() => {
              window.getSelection()?.removeAllRanges();
              setSelectionAction(null);
              setSentenceSelection(null);
              setVocabClick(null);
              setSentenceClick(null);
              setNoteClick(null);
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {sentenceSelection && !selectionAction && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            className="fixed left-1/2 -translate-x-1/2 bottom-24 z-[200] flex gap-3 bg-surface rounded-2xl shadow-2xl border border-border px-4 py-3"
          >
            <button
              onClick={() => setSelectionAction('translate')}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-bg border border-border text-text-secondary hover:text-text-primary hover:border-accent/30 transition-all text-sm font-medium"
            >
              🌐 Translate
            </button>
            <button
              onClick={() => setSelectionAction('reflect')}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-accent text-white hover:bg-opacity-90 transition-all text-sm font-bold"
            >
              ✎ Reflect
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {sentenceSelection && selectionAction === 'translate' && (
          <TranslationPanel
            text={sentenceSelection.text}
            pageNumber={sentenceSelection.pageNumber}
            language={book.language}
            bookId={book.id}
            panelTop={sentenceSelection.panelTop}
            panelLeft={sentenceSelection.panelLeft}
            onSaveTranslation={onSaveTranslation}
            onClose={() => {
              setSelectionAction(null);
              setSentenceSelection(null);
            }}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {sentenceSelection && selectionAction === 'reflect' && (
          <ReflectionPanel
            text={sentenceSelection.text}
            pageNumber={sentenceSelection.pageNumber}
            bookId={book.id}
            panelTop={sentenceSelection.panelTop}
            panelLeft={sentenceSelection.panelLeft}
            onSave={(note) => {
              onSaveReflection(note);
            }}
            onClose={() => {
              setSelectionAction(null);
              setSentenceSelection(null);
            }}
          />
        )}
      </AnimatePresence>

      {sentenceClick && !selection && !sentenceSelection && (
        <div
          className="fixed z-[199] w-[min(22rem,calc(100vw-1.5rem))]"
          style={{
            top: `${sentenceClick.top}px`,
            left: sentenceClick.left !== undefined ? `${sentenceClick.left}px` : undefined,
            right: sentenceClick.left === undefined ? '1.5rem' : undefined,
          }}
        >
          <div className="bg-surface rounded-2xl shadow-2xl border border-yellow-300/60 overflow-hidden">
            <div className="px-5 py-3 border-b border-bg bg-bg/60">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted">Translation · Page {sentenceClick.entry.pageNumber}</p>
            </div>
            <div className="px-5 py-4">
              <p className="text-sm text-text-primary leading-relaxed">{sentenceClick.entry.translation}</p>
            </div>
          </div>
        </div>
      )}

      {vocabClick && !selection && !sentenceSelection && (
        <SavedVocabLookupPanel
          entry={vocabClick.entry}
          language={book.language}
          position={{ top: vocabClick.panelTop, left: vocabClick.panelLeft }}
          onClose={() => setVocabClick(null)}
        />
      )}
    </div>
  );
}
