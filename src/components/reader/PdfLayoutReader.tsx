import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bookmark, BookmarkPlus, ChevronLeft, ChevronRight, Loader2, RotateCcw, X } from 'lucide-react';
import type {
  Book,
  JumpTarget,
  LookupResult,
  ParsedBookContent,
  ReaderBookmark,
  TranslatedSentence,
  TranslationResult,
  VocabEntry,
} from '../../types';
import { ReaderFloatingControls } from './ReaderFloatingControls';
import { SavedVocabLookupPanel, getLookupPanelPosition } from './SavedVocabLookupPanel';
import { sanitizeHighlightTerm, buildSentenceHighlightKey, normalizeHighlightTerm } from './highlightUtils';

interface PdfLayoutReaderProps {
  book: Book;
  savedVocab: VocabEntry[];
  savedTranslations: TranslatedSentence[];
  onSaveVocab: (entry: VocabEntry) => void;
  onSaveTranslation: (entry: TranslatedSentence) => void;
  onDeleteTranslation: (id: string) => void;
  onUpdateBook: (book: Book) => void;
  jumpToVocab?: JumpTarget | null;
  onJumpToVocabHandled?: () => void;
}

interface SelectionState {
  word: string;
  originalTextWord: string;
  pageNumber: number;
  context: string;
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

function buildHighlightMap(savedVocab: VocabEntry[]): Map<string, VocabEntry> {
  const map = new Map<string, VocabEntry>();

  for (const entry of savedVocab) {
    for (const term of extractContextHighlightTerms(entry)) {
      registerHighlightTerm(map, term, entry);
    }
  }

  for (const entry of savedVocab) {
    if (entry.matchedTerm && entry.matchedTerm.toLowerCase() !== entry.word.toLowerCase()) {
      registerHighlightTerm(map, entry.matchedTerm, entry);
    }
  }

  for (const entry of savedVocab) {
    if (entry.originalWord) {
      registerHighlightTerm(map, entry.originalWord, entry);
    }
  }

  for (const entry of savedVocab) {
    registerHighlightTerm(map, entry.word, entry, true);
  }

  return map;
}

function buildHighlightRegex(terms: string[]): RegExp | null {
  if (terms.length === 0) {
    return null;
  }

  const sorted = [...terms].sort((left, right) => right.length - left.length);
  const escaped = sorted.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

  try {
    return new RegExp(`(?<![\\p{L}\\p{N}])(${escaped.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  } catch {
    return null;
  }
}

function isLikelyWordVariant(candidate: string, base: string) {
  if (!candidate || !base) {
    return false;
  }

  if (candidate === base) {
    return true;
  }

  if (Math.max(candidate.length, base.length) < 4) {
    return false;
  }

  const singularize = (term: string) => term.replace(/[sx]$/u, '');
  return singularize(candidate) === base || candidate === singularize(base);
}

function extractContextHighlightTerms(entry: VocabEntry) {
  if (!entry.context) {
    return [];
  }

  const baseTerms = [entry.originalWord, entry.matchedTerm, entry.word]
    .filter((term): term is string => Boolean(term && term.trim()))
    .map(normalizeHighlightTerm);

  if (baseTerms.length === 0) {
    return [];
  }

  const extractedTerms = new Set<string>();
  const contextTokens = entry.context.match(/[\p{L}\p{N}'’-]+/gu) ?? [];

  for (const token of contextTokens) {
    const normalizedToken = normalizeHighlightTerm(token);
    if (!normalizedToken) {
      continue;
    }

    if (baseTerms.some((base) => isLikelyWordVariant(normalizedToken, base))) {
      extractedTerms.add(sanitizeHighlightTerm(token).toLowerCase());
    }
  }

  return [...extractedTerms];
}

function registerHighlightTerm(map: Map<string, VocabEntry>, term: string | undefined, entry: VocabEntry, overwrite = false) {
  if (!term) {
    return;
  }

  const key = sanitizeHighlightTerm(term).toLowerCase();
  if (!key) {
    return;
  }

  if (overwrite || !map.has(key)) {
    map.set(key, entry);
  }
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

  const sentenceKey = buildSentenceHighlightKey(entry.word ?? '');
  if (!sentenceKey) {
    return null;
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

  const anchorTokens = sentenceKey.match(/[\p{L}\p{N}'’-]+/gu) ?? [];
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

interface PdfInteractiveCanvasPageProps {
  bookId: string;
  pageNumber: number;
  highlightMap: Map<string, VocabEntry>;
  jumpToVocab?: JumpTarget | null;
  onJumpToVocabHandled?: () => void;
  onHighlightHover?: (entry: VocabEntry, rect: DOMRect) => void;
  onHighlightLeave?: () => void;
  onMouseUp: () => void;
}

function applyPdfTextHighlights(container: HTMLElement, highlightMap: Map<string, VocabEntry>) {
  const spans = Array.from(container.querySelectorAll<HTMLElement>('span:not([data-pdf-highlight-fragment="true"])'));
  const highlightTerms = new Set([...highlightMap.keys()]);
  const highlightRegex = buildHighlightRegex([...highlightTerms]);

  spans.forEach((span) => {
    if (span.dataset.pdfHighlightOriginalText) {
      span.textContent = span.dataset.pdfHighlightOriginalText;
      delete span.dataset.pdfHighlightOriginalText;
    }

    span.classList.remove('pdf-saved-vocab-highlight', 'pdf-saved-vocab-highlight-jump');
    delete span.dataset.vocabWord;

    const rawText = span.textContent ?? '';
    const text = sanitizeSelectedWord(rawText).toLowerCase();
    if (text && highlightTerms.has(text)) {
      span.classList.add('pdf-saved-vocab-highlight');
      span.dataset.vocabWord = text;
      return;
    }

    if (!highlightRegex || !rawText.trim()) {
      return;
    }

    const parts = rawText.split(highlightRegex);
    if (parts.length <= 1) {
      return;
    }

    const fragment = document.createDocumentFragment();
    let hasMatch = false;

    for (const part of parts) {
      if (!part) {
        continue;
      }

      const normalizedPart = sanitizeSelectedWord(part).toLowerCase();
      if (normalizedPart && highlightTerms.has(normalizedPart)) {
        const highlight = document.createElement('span');
        highlight.className = 'pdf-saved-vocab-highlight';
        highlight.dataset.pdfHighlightFragment = 'true';
        highlight.dataset.vocabWord = normalizedPart;
        highlight.textContent = part;
        fragment.appendChild(highlight);
        hasMatch = true;
        continue;
      }

      fragment.appendChild(document.createTextNode(part));
    }

    if (!hasMatch) {
      return;
    }

    span.dataset.pdfHighlightOriginalText = rawText;
    span.replaceChildren(fragment);
  });
}

function PdfInteractiveCanvasPage({
  bookId,
  pageNumber,
  highlightMap,
  jumpToVocab = null,
  onJumpToVocabHandled,
  onHighlightHover,
  onHighlightLeave,
  onMouseUp,
}: PdfInteractiveCanvasPageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textLayerRef = useRef<HTMLDivElement>(null);
  const pdfDocumentRef = useRef<any>(null);
  const [isRendering, setIsRendering] = useState(true);
  const [renderError, setRenderError] = useState('');
  const [pageSize, setPageSize] = useState({ width: 0, height: 0 });
  const jumpHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

    applyPdfTextHighlights(textLayer, highlightMap);
  }, [highlightMap, pageNumber]);

  useEffect(() => {
    const textLayer = textLayerRef.current;
    if (!textLayer || !onHighlightHover || !onHighlightLeave) {
      return;
    }

    const handleMouseOver = (event: MouseEvent) => {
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

      onHighlightHover(entry, target.getBoundingClientRect());
    };

    const handleMouseOut = (event: MouseEvent) => {
      const target = event.target instanceof Element
        ? event.target.closest<HTMLElement>('.pdf-saved-vocab-highlight[data-vocab-word]')
        : null;
      if (!target || !textLayer.contains(target)) {
        return;
      }

      const relatedHighlight = event.relatedTarget instanceof Element
        ? event.relatedTarget.closest<HTMLElement>('.pdf-saved-vocab-highlight[data-vocab-word]')
        : null;
      if (relatedHighlight && textLayer.contains(relatedHighlight)) {
        return;
      }

      onHighlightLeave();
    };

    textLayer.addEventListener('mouseover', handleMouseOver);
    textLayer.addEventListener('mouseout', handleMouseOut);

    return () => {
      textLayer.removeEventListener('mouseover', handleMouseOver);
      textLayer.removeEventListener('mouseout', handleMouseOut);
    };
  }, [highlightMap, onHighlightHover, onHighlightLeave, pageNumber]);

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
        applyPdfTextHighlights(textLayer, highlightMap);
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
    <div className="w-full h-full min-h-[56vh] border-b xl:border-b-0 xl:border-r border-bg bg-[var(--color-reader-canvas)] overflow-auto">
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
  onSaveVocab,
  onSaveTranslation,
  onDeleteTranslation,
  onUpdateBook,
  jumpToVocab = null,
  onJumpToVocabHandled,
}: PdfLayoutReaderProps) {
  const [content, setContent] = useState<ParsedBookContent | null>(null);
  const [isLoadingContent, setIsLoadingContent] = useState(true);
  const [contentError, setContentError] = useState('');
  const [pageNumber, setPageNumber] = useState(Math.max(book.currentPage || 1, 1));
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [bookmarkSyncError, setBookmarkSyncError] = useState('');

  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const [isLookupLoading, setIsLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [canUseAiLookup, setCanUseAiLookup] = useState(false);
  const [pendingLookupWord, setPendingLookupWord] = useState('');
  const [editableWord, setEditableWord] = useState('');
  const [userNote, setUserNote] = useState('');

  const [sentenceSelection, setSentenceSelection] = useState<{ text: string; pageNumber: number } | null>(null);
  const [translationResult, setTranslationResult] = useState<TranslationResult | null>(null);
  const [isTranslateLoading, setIsTranslateLoading] = useState(false);
  const [translateError, setTranslateError] = useState('');
  const [vocabHover, setVocabHover] = useState<{ entry: VocabEntry; panelTop: number; panelLeft?: number } | null>(null);
  const editableWordRef = useRef<HTMLInputElement>(null);
  const dictPanelRef = useRef<HTMLDivElement>(null);
  const readerShellRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    const container = dictPanelRef.current;
    if (!container) {
      return;
    }

    return applyConjugationCollapse(container);
  }, [lookupResult?.details]);

  useEffect(() => {
    setVocabHover(null);
  }, [pageNumber]);

  useEffect(() => {
    if (selection || sentenceSelection) {
      setVocabHover(null);
    }
  }, [selection, sentenceSelection]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) {
        clearTimeout(hoverTimerRef.current);
      }
    };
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

  const handleVocabHover = useCallback((entry: VocabEntry, rect: DOMRect) => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
    }

    const panelPosition = getLookupPanelPosition(rect, readerShellRef.current?.getBoundingClientRect());
    setVocabHover({ entry, panelTop: panelPosition.top, panelLeft: panelPosition.left });
  }, []);

  const handleVocabLeave = useCallback(() => {
    hoverTimerRef.current = setTimeout(() => setVocabHover(null), 200);
  }, []);

  const toggleBookmarkSidebar = useCallback(() => {
    setIsSidebarOpen((current) => !current);
  }, []);

  const updatePage = useCallback((nextPageNumber: number) => {
    const clampedPageNumber = Math.min(Math.max(nextPageNumber, 1), totalPages);
    setPageNumber(clampedPageNumber);
    setVocabHover(null);
    setSelection(null);
    setLookupResult(null);
    setLookupError('');
    setSentenceSelection(null);
    setTranslationResult(null);
    setTranslateError('');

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

  const floatingControls = [
    {
      id: 'sidebar',
      label: 'Bookmarks',
      ariaLabel: isSidebarOpen ? 'Hide bookmark sidebar' : 'Show bookmark sidebar',
      isActive: isSidebarOpen,
      onClick: toggleBookmarkSidebar,
      icon: isSidebarOpen ? <ChevronLeft size={15} /> : <ChevronRight size={15} />,
    },
    {
      id: 'bookmark',
      label: activeBookmark ? 'Bookmarked' : 'Bookmark',
      ariaLabel: activeBookmark ? 'Remove bookmark for current page' : 'Add bookmark for current page',
      isActive: Boolean(activeBookmark),
      onClick: toggleCurrentPageBookmark,
      icon: <Bookmark size={15} fill={activeBookmark ? 'currentColor' : 'none'} />,
    },
  ];

  const removeBookmark = (targetPage: number) => {
    const nextBookmarks = bookmarks.filter((bookmark) => bookmark.pageNumber !== targetPage);
    void persistBookmarks(nextBookmarks, bookmarks);
  };

  const performLookup = async (word: string, mode: 'dictionary' | 'ai' = 'dictionary') => {
    setIsLookupLoading(true);
    setLookupError('');
    setLookupResult(null);
    setCanUseAiLookup(false);
    setPendingLookupWord(word);

    try {
      const response = await fetch('/api/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word, language: book.language, mode }),
      });
      const payload = await response.json() as LookupResult & { error?: string; code?: string; canUseAi?: boolean };
      if (!response.ok) {
        if (payload.code === 'DICTIONARY_NOT_FOUND') {
          setLookupError(payload.error || 'No local dictionary result found for this word.');
          setCanUseAiLookup(Boolean(payload.canUseAi));
          return;
        }
        throw new Error(payload.error || 'Lookup failed.');
      }
      setLookupResult(payload as LookupResult);
    } catch (error) {
      setLookupError(error instanceof Error ? error.message : 'Lookup failed.');
    } finally {
      setIsLookupLoading(false);
    }
  };

  const performTranslation = async (text: string) => {
    setIsTranslateLoading(true);
    setTranslateError('');
    setTranslationResult(null);
    try {
      const response = await fetch('/api/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, language: book.language }),
      });
      const data = await response.json() as TranslationResult & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || 'Translation failed.');
      }
      setTranslationResult(data);
    } catch (error) {
      setTranslateError(error instanceof Error ? error.message : 'Translation failed.');
    } finally {
      setIsTranslateLoading(false);
    }
  };

  const handlePdfSelection = () => {
    const domSelection = window.getSelection();
    const rawText = domSelection?.toString() ?? '';
    const trimmedRaw = rawText.trim();

    if (!trimmedRaw) {
      setSelection(null);
      setLookupResult(null);
      setLookupError('');
      setSentenceSelection(null);
      setTranslationResult(null);
      setTranslateError('');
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
      setLookupResult(null);
      setLookupError('');
      setSentenceSelection({ text: trimmedRaw, pageNumber: selectedPageNumber });
      setTranslationResult(null);
      setTranslateError('');
      return;
    }

    const word = sanitizeSelectedWord(trimmedRaw);
    if (!word) {
      return;
    }

    setSentenceSelection(null);
    setTranslationResult(null);
    setTranslateError('');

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

    const nextSelection = {
      word,
      originalTextWord: word,
      pageNumber: selectedPageNumber,
      context: page.text.slice(contextStart, contextEnd).trim(),
    };

    setEditableWord(nextSelection.word);
    setSelection(nextSelection);
    void performLookup(word);
  };

  const saveToLibrary = () => {
    if (!selection || !lookupResult) {
      return;
    }

    onSaveVocab({
      id: `v_${Date.now()}`,
      word: lookupResult.word,
      language: book.language,
      definition: lookupResult.definition,
      example: lookupResult.example,
      exampleTranslation: lookupResult.example_translation,
      userNote,
      bookId: book.id,
      bookTitle: book.title,
      pageNumber: selection.pageNumber,
      context: selection.context,
      lookupSource: lookupResult.source,
      matchedTerm: lookupResult.matchedTerm,
      originalWord: selection.originalTextWord.trim() || undefined,
      savedAt: new Date().toISOString(),
    });

    setSelection(null);
    setLookupResult(null);
    setLookupError('');
    setUserNote('');
  };

  const saveTranslation = () => {
    if (!sentenceSelection || !translationResult) {
      return;
    }

    onSaveTranslation({
      id: `t_${Date.now()}`,
      bookId: book.id,
      pageNumber: sentenceSelection.pageNumber,
      text: sentenceSelection.text,
      translation: translationResult.translation,
      savedAt: new Date().toISOString(),
    });

    setSentenceSelection(null);
    setTranslationResult(null);
    setTranslateError('');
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
    <div ref={readerShellRef} className="relative">
      <div className="bg-surface border-border rounded-3xl overflow-hidden min-h-[620px] flex flex-col shadow-sm border">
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

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
            <div className="space-y-2">
              <input
                type="range"
                min={1}
                max={Math.max(totalPages, 1)}
                step={1}
                value={Math.min(pageNumber, Math.max(totalPages, 1))}
                onChange={(event) => updatePage(Number(event.target.value))}
                className="reader-slider w-full"
                aria-label="PDF reading progress"
              />
            </div>

            <div className="flex items-center gap-2 justify-start lg:justify-end">
              <button
                onClick={() => updatePage(pageNumber - 1)}
                disabled={pageNumber <= 1}
                className="px-4 py-2 rounded-full border border-border text-xs font-bold text-text-secondary disabled:opacity-40 disabled:cursor-not-allowed hover:bg-bg transition-colors flex items-center gap-1"
              >
                <ChevronLeft size={14} />
                Previous
              </button>
              <button
                onClick={() => updatePage(pageNumber + 1)}
                disabled={pageNumber >= totalPages}
                className="px-4 py-2 rounded-full bg-accent text-white text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-opacity-90 transition-colors flex items-center gap-1"
              >
                Next
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-1 min-h-0 flex-col lg:flex-row">
          {isSidebarOpen ? (
            <aside className="w-full lg:w-[18rem] xl:w-[20rem] flex-shrink-0 border-b lg:border-b-0 lg:border-r border-bg bg-[var(--color-reader-sidebar)]">
              <div className="flex items-center justify-between gap-3 px-4 py-4 border-b border-bg/80">
                <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-text-muted">Bookmarks</p>
                <button
                  onClick={() => setIsSidebarOpen(false)}
                  className="hidden lg:flex w-8 h-8 rounded-full border border-border text-text-secondary hover:text-text-primary hover:bg-surface transition-colors items-center justify-center"
                  aria-label="Hide bookmark sidebar"
                >
                  <ChevronLeft size={14} />
                </button>
              </div>

              <div className="px-2 py-3 max-h-[18rem] overflow-y-auto lg:max-h-none lg:h-full">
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
                            <p className="text-[10px] uppercase tracking-[0.16em] text-text-muted mt-1">Page {bookmark.pageNumber}</p>
                            <p className="text-xs text-text-secondary mt-2 leading-5">{bookmark.preview || buildBookmarkPreview(bookmark.pageNumber)}</p>
                          </button>
                          <button
                            onClick={() => removeBookmark(bookmark.pageNumber)}
                            className="w-8 h-8 rounded-full text-text-muted hover:text-red-500 hover:bg-red-500/10 transition-colors flex items-center justify-center"
                            aria-label={`Remove bookmark for page ${bookmark.pageNumber}`}
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="px-4 py-10 text-center">
                    <p className="text-xs font-medium text-text-muted">Use the bookmark icon to pin the current PDF page.</p>
                  </div>
                )}
              </div>
            </aside>
          ) : null}

          <div className="flex-1 min-h-[56vh] bg-[var(--color-reader-canvas)] grid grid-cols-1">
            <PdfInteractiveCanvasPage
              bookId={book.id}
              pageNumber={pageNumber}
              highlightMap={pdfHighlightMap}
              jumpToVocab={jumpToVocab && jumpToVocab.pageNumber === pageNumber ? jumpToVocab : null}
              onJumpToVocabHandled={onJumpToVocabHandled}
              onHighlightHover={handleVocabHover}
              onHighlightLeave={handleVocabLeave}
              onMouseUp={handlePdfSelection}
            />
          </div>
        </div>
      </div>

      <ReaderFloatingControls items={floatingControls} anchorRef={readerShellRef} />

      <AnimatePresence>
        {selection && (
          <motion.div
            drag
            dragMomentum={false}
            initial={{ opacity: 0, x: 28, y: 16 }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            exit={{ opacity: 0, x: 28, y: 16 }}
            className="fixed right-4 top-24 z-[200] w-[min(24rem,calc(100vw-1.5rem))] max-h-[min(38rem,calc(100vh-7rem))] md:right-6 lg:w-[clamp(21rem,26vw,24rem)]"
          >
            <motion.div className="bg-surface rounded-2xl shadow-2xl border border-accent/20 overflow-hidden backdrop-blur cursor-grab active:cursor-grabbing">
              <div className="flex items-center justify-between mb-3 gap-3 border-b border-bg px-5 py-4 bg-bg/60">
                <div className="flex-1 min-w-0 pr-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      ref={editableWordRef}
                      value={editableWord}
                      onChange={(e) => setEditableWord(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          const trimmed = editableWord.trim();
                          if (trimmed && trimmed !== selection.word) {
                            setSelection((prev) => prev ? { ...prev, word: trimmed } : prev);
                          }
                          if (trimmed) {
                            void performLookup(trimmed);
                          }
                        }
                      }}
                      className="flex-1 min-w-0 text-xl font-bold font-serif text-accent bg-transparent border-b border-transparent hover:border-accent/40 focus:border-accent focus:outline-none transition-colors leading-tight pb-0.5"
                      aria-label="Edit word to look up"
                    />
                    <button
                      onClick={() => {
                        const trimmed = editableWord.trim();
                        if (trimmed) {
                          if (trimmed !== selection.word) {
                            setSelection((prev) => prev ? { ...prev, word: trimmed } : prev);
                          }
                          void performLookup(trimmed);
                        }
                      }}
                      disabled={isLookupLoading || !editableWord.trim()}
                      className="flex-shrink-0 w-7 h-7 rounded-full text-text-muted hover:text-accent hover:bg-accent-light disabled:opacity-30 transition-colors flex items-center justify-center"
                      aria-label="Look up edited word"
                      title="Look up this word"
                    >
                      <RotateCcw size={13} />
                    </button>
                  </div>
                  <div className="mt-1 flex items-center gap-2 min-w-0">
                    <p className="min-w-0 text-[10px] font-bold uppercase tracking-[0.16em] text-text-muted">Page {selection.pageNumber} · Drag to reposition</p>
                    <button
                      onClick={saveToLibrary}
                      disabled={!lookupResult || isLookupLoading}
                      className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full text-text-muted transition-colors hover:bg-accent-light hover:text-accent disabled:cursor-not-allowed disabled:opacity-30"
                      aria-label="Save to My Library"
                      title="Save to My Library"
                    >
                      <BookmarkPlus size={13} />
                    </button>
                  </div>
                </div>
                <button
                  onClick={() => {
                    setSelection(null);
                    setLookupResult(null);
                    setLookupError('');
                  }}
                  className="text-text-muted hover:text-text-primary transition-colors"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="px-5 py-5 overflow-y-auto max-h-[min(33rem,calc(100vh-12rem))]">
                {isLookupLoading ? (
                  <div className="py-8 flex flex-col items-center justify-center text-text-muted gap-2">
                    <Loader2 size={24} className="animate-spin text-accent" />
                    <span className="text-[10px] font-bold uppercase tracking-[0.2em]">Looking up</span>
                  </div>
                ) : lookupResult ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3">
                      <span className="px-2.5 py-1 rounded-full bg-bg text-[10px] font-bold uppercase tracking-[0.16em] text-text-secondary">
                        {lookupResult.source === 'dictionary' ? 'Local Dictionary' : 'AI Lookup'}
                      </span>
                      {lookupResult.matchedTerm && lookupResult.matchedTerm !== lookupResult.word ? (
                        <span className="text-[10px] text-text-muted">Matched {lookupResult.matchedTerm}</span>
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

                    <div className="relative">
                      <input
                        type="text"
                        placeholder="Add a personal note..."
                        className="w-full text-xs px-3 py-2 bg-bg border border-border rounded-xl focus:outline-none focus:ring-1 focus:ring-accent/30 transition-all"
                        value={userNote}
                        onChange={(event) => setUserNote(event.target.value)}
                        onKeyDown={(event) => event.key === 'Enter' && saveToLibrary()}
                      />
                    </div>
                  </div>
                ) : (
                  <div className="py-4 text-center">
                    <p className="text-xs text-red-500">{lookupError || 'Lookup failed. Try again.'}</p>
                    {canUseAiLookup ? (
                      <button
                        onClick={() => void performLookup(pendingLookupWord || editableWord || selection.word, 'ai')}
                        className="mt-3 inline-flex items-center justify-center px-3 py-2 rounded-full bg-accent text-white text-[11px] font-bold tracking-wide hover:bg-accent/90 transition-colors"
                      >
                        Use AI Lookup
                      </button>
                    ) : null}
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {sentenceSelection && (
          <motion.div
            drag
            dragMomentum={false}
            initial={{ opacity: 0, x: 28, y: 16 }}
            animate={{ opacity: 1, x: 0, y: 0 }}
            exit={{ opacity: 0, x: 28, y: 16 }}
            className="fixed right-4 top-24 z-[200] w-[min(26rem,calc(100vw-1.5rem))] max-h-[calc(100vh-7rem)] md:right-6"
          >
            <motion.div className="bg-surface rounded-2xl shadow-2xl border border-accent/20 overflow-hidden cursor-grab active:cursor-grabbing">
              <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-bg bg-bg/60">
                <div className="flex-1 min-w-0">
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted mb-1">
                    Page {sentenceSelection.pageNumber} · Drag to reposition
                  </p>
                  <p className="text-sm text-text-primary leading-snug line-clamp-2">
                    "{sentenceSelection.text.length > 120 ? sentenceSelection.text.slice(0, 117) + '...' : sentenceSelection.text}"
                  </p>
                </div>
                <button
                  onClick={() => {
                    setSentenceSelection(null);
                    setTranslationResult(null);
                    setTranslateError('');
                  }}
                  className="text-text-muted hover:text-text-primary transition-colors flex-shrink-0 mt-0.5"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="px-5 py-5 overflow-y-auto max-h-[calc(100vh-14rem)] space-y-4">
                {isTranslateLoading ? (
                  <div className="py-8 flex flex-col items-center justify-center text-text-muted gap-2">
                    <Loader2 size={24} className="animate-spin text-accent" />
                    <span className="text-[10px] font-bold uppercase tracking-[0.2em]">Translating</span>
                  </div>
                ) : translationResult ? (
                  <>
                    <div className="bg-bg p-3 rounded-xl border-l-4 border-accent">
                      <p className="text-sm text-text-primary leading-relaxed">{translationResult.translation}</p>
                    </div>
                    <button
                      onClick={saveTranslation}
                      className="w-full bg-accent text-white py-2.5 rounded-full text-xs font-bold hover:bg-opacity-90 transition-all flex items-center justify-center gap-2"
                    >
                      <BookmarkPlus size={13} />
                      Save &amp; Highlight Sentence
                    </button>
                  </>
                ) : translateError ? (
                  <div className="space-y-3">
                    <div className="py-3 text-center text-xs text-red-500">{translateError}</div>
                    <button
                      onClick={() => void performTranslation(sentenceSelection.text)}
                      className="w-full bg-accent text-white py-2.5 rounded-full text-xs font-bold hover:bg-opacity-90 transition-all"
                    >
                      Retry Translation
                    </button>
                  </div>
                ) : (
                  <div className="py-2">
                    <button
                      onClick={() => void performTranslation(sentenceSelection.text)}
                      className="w-full bg-accent text-white py-3 rounded-full text-sm font-bold hover:bg-opacity-90 transition-all"
                    >
                      Translate &amp; Analyze
                    </button>
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {vocabHover && !selection && !sentenceSelection && (
        <SavedVocabLookupPanel
          entry={vocabHover.entry}
          language={book.language}
          position={{ top: vocabHover.panelTop, left: vocabHover.panelLeft }}
          onClose={() => setVocabHover(null)}
          onMouseEnter={() => {
            if (hoverTimerRef.current) {
              clearTimeout(hoverTimerRef.current);
            }
          }}
          onMouseLeave={handleVocabLeave}
        />
      )}
    </div>
  );
}
