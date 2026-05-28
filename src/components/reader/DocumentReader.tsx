import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bookmark, BookmarkPlus, ChevronLeft, ChevronRight, Loader2, RotateCcw, X } from 'lucide-react';
import { Book, JumpTarget, LookupResult, ParsedBookContent, ReaderBookmark, ReaderTocEntry, TranslatedSentence, TranslationResult, VocabEntry } from '../../types';
import { ReaderFloatingControls } from './ReaderFloatingControls';
import { SavedVocabLookupPanel, getLookupPanelPosition } from './SavedVocabLookupPanel';
import { sanitizeHighlightTerm, buildSentenceHighlightKey, normalizeHighlightTerm } from './highlightUtils';

interface DocumentReaderProps {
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

function buildHighlightMap(savedVocab: VocabEntry[]): Map<string, VocabEntry> {
  const map = new Map<string, VocabEntry>();
  // Fallback to context-derived surface forms for older entries that predate originalWord.
  for (const entry of savedVocab) {
    for (const term of extractContextHighlightTerms(entry)) {
      registerHighlightTerm(map, term, entry);
    }
  }
  // matchedTerm entries (lowest priority)
  for (const entry of savedVocab) {
    if (entry.matchedTerm && entry.matchedTerm.toLowerCase() !== entry.word.toLowerCase()) {
      registerHighlightTerm(map, entry.matchedTerm, entry);
    }
  }
  // originalWord = the surface form as it appeared in the text (medium priority)
  for (const entry of savedVocab) {
    if (entry.originalWord) {
      registerHighlightTerm(map, entry.originalWord, entry);
    }
  }
  // exact saved words (highest priority)
  for (const entry of savedVocab) {
    registerHighlightTerm(map, entry.word, entry, true);
  }
  return map;
}

function buildHighlightRegex(terms: string[]): RegExp | null {
  if (terms.length === 0) return null;
  const sorted = [...terms].sort((a, b) => b.length - a.length);
  const escaped = sorted.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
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

function buildSentenceHighlightMap(savedTranslations: TranslatedSentence[]): Map<string, TranslatedSentence> {
  const map = new Map<string, TranslatedSentence>();
  for (const entry of savedTranslations) {
    map.set(entry.text.toLowerCase(), entry);
  }
  return map;
}

function buildSentenceHighlightRegex(sentences: string[]): RegExp | null {
  if (sentences.length === 0) return null;
  const sorted = [...sentences].sort((a, b) => b.length - a.length);
  const escaped = sorted.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  try {
    return new RegExp(`(${escaped.join('|')})`, 'gi');
  } catch {
    return null;
  }
}

interface LookupPanelBodyProps {
  lookupResult: LookupResult | null;
  isLoading?: boolean;
  lookupError?: string;
  canUseAiLookup?: boolean;
  onUseAiLookup?: () => void;
  dictPanelRef?: React.RefObject<HTMLDivElement | null>;
  footer?: React.ReactNode;
}

function LookupPanelBody({
  lookupResult,
  isLoading = false,
  lookupError = '',
  canUseAiLookup = false,
  onUseAiLookup,
  dictPanelRef,
  footer = null,
}: LookupPanelBodyProps) {
  if (isLoading) {
    return (
      <div className="py-8 flex flex-col items-center justify-center text-text-muted gap-2">
        <Loader2 size={24} className="animate-spin text-accent" />
        <span className="text-[10px] font-bold uppercase tracking-[0.2em]">Looking up</span>
      </div>
    );
  }

  if (lookupResult) {
    return (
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

        {footer}
      </div>
    );
  }

  return (
    <div className="py-4 text-center">
      <p className="text-xs text-red-500">{lookupError || 'Lookup failed. Try again.'}</p>
      {canUseAiLookup && onUseAiLookup ? (
        <button
          onClick={onUseAiLookup}
          className="mt-3 inline-flex items-center justify-center px-3 py-2 rounded-full bg-accent text-white text-[11px] font-bold tracking-wide hover:bg-accent/90 transition-colors"
        >
          Use AI Lookup
        </button>
      ) : null}
    </div>
  );
}

function tokenizeParagraph(
  text: string,
  highlightMap: Map<string, VocabEntry>,
  regex: RegExp,
  onHover: (entry: VocabEntry, rect: DOMRect) => void,
  onLeave: () => void,
): React.ReactNode[] {
  const parts = text.split(regex);
  return parts.flatMap<React.ReactNode>((part, i) => {
    if (!part) return [];
    const entry = highlightMap.get(part.toLowerCase());
    if (entry) {
      return [(
        <mark
          key={i}
          className="vocab-highlight"
          data-vocab-word={part.toLowerCase()}
          onMouseEnter={(e) => {
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            onHover(entry, rect);
          }}
          onMouseLeave={onLeave}
        >
          {part}
        </mark>
      )];
    }
    return [part];
  });
}

function tokenizeSentenceParagraph(
  text: string,
  sentenceEntry: TranslatedSentence,
  wordMap: Map<string, VocabEntry>,
  wordRegex: RegExp | null,
  onWordHover: (entry: VocabEntry, rect: DOMRect) => void,
  onWordLeave: () => void,
  onSentenceHover: (entry: TranslatedSentence, top: number) => void,
  onSentenceLeave: () => void,
  keyPrefix: string,
): React.ReactNode[] {
  const sentenceKey = buildSentenceHighlightKey(sentenceEntry.text);
  let hasAnchor = false;

  const getSentenceDataProps = () => {
    const dataProps: Record<string, string> = {
      'data-sentence-text': sentenceKey,
    };

    if (!hasAnchor) {
      dataProps['data-sentence-anchor'] = 'true';
      hasAnchor = true;
    }

    return dataProps;
  };

  if (!wordRegex) {
    return [(
      <span
        key={`${keyPrefix}_sentence`}
        className="sentence-highlight"
        {...getSentenceDataProps()}
        onMouseEnter={(e) => {
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          onSentenceHover(sentenceEntry, rect.top);
        }}
        onMouseLeave={onSentenceLeave}
      >
        {text}
      </span>
    )];
  }

  const wordParts = text.split(wordRegex);
  return wordParts.flatMap<React.ReactNode>((part, index) => {
    if (!part) {
      return [];
    }

    const wordEntry = wordMap.get(part.toLowerCase());
    if (wordEntry) {
      return [(
        <mark
          key={`${keyPrefix}_word_${index}`}
          className="vocab-highlight sentence-highlight-inline"
          data-vocab-word={part.toLowerCase()}
          {...getSentenceDataProps()}
          onMouseEnter={(e) => {
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            onWordHover(wordEntry, rect);
          }}
          onMouseLeave={onWordLeave}
        >
          {part}
        </mark>
      )];
    }

    return [(
      <span
        key={`${keyPrefix}_text_${index}`}
        className="sentence-highlight"
        {...getSentenceDataProps()}
        onMouseEnter={(e) => {
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          onSentenceHover(sentenceEntry, rect.top);
        }}
        onMouseLeave={onSentenceLeave}
      >
        {part}
      </span>
    )];
  });
}

function findJumpTargetHighlight(container: HTMLElement, entry: JumpTarget) {
  const preferredTerms = [entry.originalWord, entry.matchedTerm, entry.word]
    .filter((term): term is string => Boolean(term && term.trim()))
    .map((term) => term.trim().toLowerCase());

  const marks = Array.from(container.querySelectorAll<HTMLElement>('.vocab-highlight'));
  const vocabTarget = marks.find((mark) => {
    const markText = (mark.textContent ?? '').trim().toLowerCase();
    return preferredTerms.includes(markText);
  });

  if (vocabTarget) {
    return { element: vocabTarget, kind: 'vocab' as const };
  }

  const sentenceKey = buildSentenceHighlightKey(entry.word ?? '');
  if (!sentenceKey) {
    return null;
  }

  const sentenceNodes = Array.from(container.querySelectorAll<HTMLElement>('[data-sentence-text]'));
  const sentenceTarget = sentenceNodes.find((node) => node.dataset.sentenceAnchor === 'true' && node.dataset.sentenceText === sentenceKey)
    ?? sentenceNodes.find((node) => node.dataset.sentenceText === sentenceKey);

  return sentenceTarget ? { element: sentenceTarget, kind: 'sentence' as const } : null;
}

function tokenizeParagraphCombined(
  text: string,
  sentenceMap: Map<string, TranslatedSentence>,
  sentenceRegex: RegExp | null,
  wordMap: Map<string, VocabEntry>,
  wordRegex: RegExp | null,
  onWordHover: (entry: VocabEntry, rect: DOMRect) => void,
  onWordLeave: () => void,
  onSentenceHover: (entry: TranslatedSentence, top: number) => void,
  onSentenceLeave: () => void,
): React.ReactNode[] {
  const sentenceParts = sentenceRegex ? text.split(sentenceRegex) : [text];
  return sentenceParts.flatMap<React.ReactNode>((part, i) => {
    if (!part) return [];
    const sentenceEntry = sentenceMap.get(part.toLowerCase());
    if (sentenceEntry) {
      return tokenizeSentenceParagraph(
        part,
        sentenceEntry,
        wordMap,
        wordRegex,
        onWordHover,
        onWordLeave,
        onSentenceHover,
        onSentenceLeave,
        `sent_${i}`,
      );
    }
    if (wordRegex) {
      return tokenizeParagraph(part, wordMap, wordRegex, onWordHover, onWordLeave);
    }
    return [part];
  });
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

interface SelectionState {
  word: string;
  originalTextWord: string;
  pageNumber: number;
  context: string;
  panelTop: number;
  panelLeft?: number;
}

function sanitizeSelectedWord(selectedText: string) {
  return selectedText
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

function normalizeContent(parsed: ParsedBookContent): ParsedBookContent {
  return {
    ...parsed,
    toc: parsed.toc ?? [],
    bookmarks: parsed.bookmarks ?? [],
  };
}

function buildBookmarkPreview(text: string) {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= 120) {
    return compact;
  }
  return `${compact.slice(0, 117).trim()}...`;
}

function getRenderableParagraphs(text: string) {
  return text
    .split(/\n\n+/)
    .map((paragraph) => paragraph.replace(/\n+/g, ' ').replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);
}

export function DocumentReader({ book, savedVocab, savedTranslations, onSaveVocab, onSaveTranslation, onDeleteTranslation, onUpdateBook, jumpToVocab = null, onJumpToVocabHandled }: DocumentReaderProps) {
  const [content, setContent] = useState<ParsedBookContent | null>(null);
  const [isLoadingContent, setIsLoadingContent] = useState(true);
  const [contentError, setContentError] = useState('');
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const [isLookupLoading, setIsLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState('');
  const [canUseAiLookup, setCanUseAiLookup] = useState(false);
  const [pendingLookupWord, setPendingLookupWord] = useState('');
  const [userNote, setUserNote] = useState('');
  const [pageIndex, setPageIndex] = useState(Math.max((book.currentPage || 1) - 1, 0));
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'toc' | 'bookmarks'>('toc');
  const [bookmarkSyncError, setBookmarkSyncError] = useState('');
  const [editableWord, setEditableWord] = useState('');
  const [vocabHover, setVocabHover] = useState<{ entry: VocabEntry; panelTop: number; panelLeft?: number } | null>(null);
  const [sentenceHover, setSentenceHover] = useState<{ entry: TranslatedSentence; top: number } | null>(null);
  const [sentenceSelection, setSentenceSelection] = useState<{ text: string; pageNumber: number } | null>(null);
  const [translationResult, setTranslationResult] = useState<TranslationResult | null>(null);
  const [isTranslateLoading, setIsTranslateLoading] = useState(false);
  const [translateError, setTranslateError] = useState('');
  const editableWordRef = useRef<HTMLInputElement>(null);
  const dictPanelRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const readerShellRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sentenceHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const jumpHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    if (!content) {
      return;
    }

    const hasToc = (content.toc?.length ?? 0) > 0;
    setIsSidebarOpen(false);
    setSidebarTab(hasToc ? 'toc' : 'bookmarks');
    setBookmarkSyncError('');
  }, [content?.id]);

  useEffect(() => {
    if (!content) {
      return;
    }
    const nextIndex = Math.min(Math.max((book.currentPage || 1) - 1, 0), Math.max(content.pages.length - 1, 0));
    setPageIndex(nextIndex);
  }, [book.currentPage, content]);

  // Vocab highlight map & regex (memoized)
  const vocabHighlightMap = useMemo(() => buildHighlightMap(savedVocab), [savedVocab]);
  const highlightRegex = useMemo(() => buildHighlightRegex([...vocabHighlightMap.keys()]), [vocabHighlightMap]);

  // Sentence translation highlight map & regex (memoized)
  const sentenceHighlightMap = useMemo(() => buildSentenceHighlightMap(savedTranslations), [savedTranslations]);
  const sentenceHighlightRegex = useMemo(() => buildSentenceHighlightRegex([...sentenceHighlightMap.keys()]), [sentenceHighlightMap]);

  const activePage = content?.pages[pageIndex] ?? null;
  const totalPages = content?.pages.length ?? 0;
  const tocEntries = content?.toc ?? [];
  const bookmarks = content?.bookmarks ?? [];
  const renderedParagraphs = activePage ? getRenderableParagraphs(activePage.text) : [];
  const activeBookmark = activePage
    ? bookmarks.find((bookmark) => bookmark.pageNumber === activePage.pageNumber) ?? null
    : null;
  const canToggleSidebar = tocEntries.length > 0 || bookmarks.length > 0 || sidebarTab === 'bookmarks';
  const shouldShowSidebar = isSidebarOpen && (tocEntries.length > 0 || bookmarks.length > 0 || sidebarTab === 'bookmarks');
  const selectionPanelStyle = selection
    ? {
        top: `${selection.panelTop}px`,
        ...(typeof selection.panelLeft === 'number' ? { left: `${selection.panelLeft}px` } : {}),
      }
    : undefined;

  const currentTocEntry = useMemo<ReaderTocEntry | null>(() => {
    if (!activePage || tocEntries.length === 0) {
      return null;
    }

    let currentEntry = tocEntries[0];
    for (const entry of tocEntries) {
      if (entry.pageNumber <= activePage.pageNumber) {
        currentEntry = entry;
        continue;
      }
      break;
    }

    return currentEntry;
  }, [activePage, tocEntries]);

  // Clear hover popup on page change
  useEffect(() => { setVocabHover(null); }, [pageIndex]);
  // Clear hover popup when selection popup opens
  useEffect(() => { if (selection) setVocabHover(null); }, [selection]);

  // Collapse conjugation blocks after lookup result renders
  useEffect(() => {
    const container = dictPanelRef.current;
    if (!container) return;
    return applyConjugationCollapse(container);
  }, [lookupResult?.details]);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
      if (sentenceHoverTimerRef.current) clearTimeout(sentenceHoverTimerRef.current);
      if (jumpHighlightTimerRef.current) clearTimeout(jumpHighlightTimerRef.current);
    };
  }, []);

  const progress = useMemo(() => {
    if (!totalPages) {
      return 0;
    }
    return Math.round(((pageIndex + 1) / totalPages) * 100);
  }, [pageIndex, totalPages]);

  const togglePrimarySidebar = useCallback(() => {
    const preferredTab = tocEntries.length > 0 ? 'toc' : 'bookmarks';
    setSidebarTab(preferredTab);
    setIsSidebarOpen((current) => !(current && sidebarTab === preferredTab));
  }, [sidebarTab, tocEntries.length]);

  const updateProgress = useCallback((nextIndex: number) => {
    if (!content) {
      return;
    }

    const clampedIndex = Math.min(Math.max(nextIndex, 0), content.pages.length - 1);
    setPageIndex(clampedIndex);
    onUpdateBook({
      ...book,
      totalPages: content.pages.length,
      currentPage: clampedIndex + 1,
      status: clampedIndex + 1 >= content.pages.length ? 'finished' : 'reading',
      updatedAt: new Date().toISOString(),
    });
  }, [book, content, onUpdateBook]);

  const pageIndexRef = useRef(pageIndex);
  pageIndexRef.current = pageIndex;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable)) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); updateProgress(pageIndexRef.current + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); updateProgress(pageIndexRef.current - 1); }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [updateProgress]);

  useEffect(() => {
    if (!jumpToVocab || !content || typeof jumpToVocab.pageNumber !== 'number') {
      return;
    }

    const targetPageIndex = content.pages.findIndex((page) => page.pageNumber === jumpToVocab.pageNumber);
    if (targetPageIndex < 0) {
      onJumpToVocabHandled?.();
      return;
    }

    if (pageIndex !== targetPageIndex) {
      updateProgress(targetPageIndex);
      return;
    }

    const article = articleRef.current;
    if (!article) {
      return;
    }

    const targetMatch = findJumpTargetHighlight(article, jumpToVocab);
    if (!targetMatch) {
      onJumpToVocabHandled?.();
      return;
    }

    const { element: targetMark, kind } = targetMatch;
    const jumpClassName = kind === 'sentence' ? 'sentence-highlight-jump' : 'vocab-highlight-jump';

    targetMark.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    targetMark.classList.add(jumpClassName);

    if (jumpHighlightTimerRef.current) {
      clearTimeout(jumpHighlightTimerRef.current);
    }

    jumpHighlightTimerRef.current = setTimeout(() => {
      targetMark.classList.remove(jumpClassName);
    }, 1600);

    onJumpToVocabHandled?.();
  }, [content, jumpToVocab, onJumpToVocabHandled, pageIndex, updateProgress]);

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
    if (!activePage) {
      return;
    }

    if (activeBookmark) {
      const nextBookmarks = bookmarks.filter((bookmark) => bookmark.pageNumber !== activePage.pageNumber);
      if (nextBookmarks.length === 0) {
        if (tocEntries.length > 0) {
          setSidebarTab('toc');
        } else {
          setIsSidebarOpen(false);
        }
      }
      void persistBookmarks(nextBookmarks, bookmarks);
      return;
    }

    const nextBookmark: ReaderBookmark = {
      id: `bm_${book.id}_${activePage.pageNumber}`,
      pageNumber: activePage.pageNumber,
      label: activePage.label,
      preview: buildBookmarkPreview(activePage.text),
      createdAt: new Date().toISOString(),
    };

    setIsSidebarOpen(true);
    setSidebarTab('bookmarks');

    const nextBookmarks = [...bookmarks.filter((bookmark) => bookmark.pageNumber !== activePage.pageNumber), nextBookmark]
      .sort((left, right) => left.pageNumber - right.pageNumber || left.createdAt.localeCompare(right.createdAt));

    void persistBookmarks(nextBookmarks, bookmarks);
  };

  const floatingControls = [
    ...(canToggleSidebar ? [{
      id: 'sidebar',
      label: tocEntries.length > 0 ? 'Outline' : 'Bookmarks',
      ariaLabel: isSidebarOpen
        ? (tocEntries.length > 0 ? 'Hide outline sidebar' : 'Hide bookmark sidebar')
        : (tocEntries.length > 0 ? 'Show outline sidebar' : 'Show bookmark sidebar'),
      isActive: isSidebarOpen,
      onClick: togglePrimarySidebar,
      icon: isSidebarOpen ? <ChevronLeft size={15} /> : <ChevronRight size={15} />,
    }] : []),
    {
      id: 'bookmark',
      label: activeBookmark ? 'Bookmarked' : 'Bookmark',
      ariaLabel: activeBookmark ? 'Remove bookmark for current page' : 'Add bookmark for current page',
      isActive: Boolean(activeBookmark),
      onClick: toggleCurrentPageBookmark,
      icon: <Bookmark size={15} fill={activeBookmark ? 'currentColor' : 'none'} />,
    },
  ];

  const removeBookmark = (pageNumber: number) => {
    const nextBookmarks = bookmarks.filter((bookmark) => bookmark.pageNumber !== pageNumber);
    if (nextBookmarks.length === 0) {
      if (tocEntries.length > 0) {
        setSidebarTab('toc');
      } else {
        setIsSidebarOpen(false);
      }
    }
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
      if (!response.ok) throw new Error(data.error || 'Translation failed.');
      setTranslationResult(data);
    } catch (error) {
      setTranslateError(error instanceof Error ? error.message : 'Translation failed.');
    } finally {
      setIsTranslateLoading(false);
    }
  };

  const handleSelection = () => {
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

    if (/\s/.test(trimmedRaw)) {
      // Multi-word → sentence translation
      const range = domSelection?.rangeCount ? domSelection.getRangeAt(0) : null;
      const ancestor = range?.commonAncestorContainer ?? null;
      const pageElement = ancestor instanceof Element
        ? ancestor.closest<HTMLElement>('[data-page-number]')
        : ancestor?.parentElement?.closest<HTMLElement>('[data-page-number]');
      const pageNumber = Number(pageElement?.dataset.pageNumber || 0);
      if (!pageNumber || !content) return;

      setSelection(null);
      setLookupResult(null);
      setLookupError('');
      setSentenceSelection({ text: trimmedRaw, pageNumber });
      setTranslationResult(null);
      setTranslateError('');
      return;
    }

    const word = sanitizeSelectedWord(trimmedRaw);
    if (!word) return;

    setSentenceSelection(null);
    setTranslationResult(null);
    setTranslateError('');

    const range = domSelection?.rangeCount ? domSelection.getRangeAt(0) : null;
    const ancestor = range?.commonAncestorContainer ?? null;
    const pageElement = ancestor instanceof Element
      ? ancestor.closest<HTMLElement>('[data-page-number]')
      : ancestor?.parentElement?.closest<HTMLElement>('[data-page-number]');
    const pageNumber = Number(pageElement?.dataset.pageNumber || 0);

    if (!pageNumber || !content) {
      return;
    }

    const page = content.pages.find((item) => item.pageNumber === pageNumber);
    if (!page) {
      return;
    }

    const panelPosition = getLookupPanelPosition(
      range?.getBoundingClientRect(),
      readerShellRef.current?.getBoundingClientRect(),
    );

    const lowerText = page.text.toLowerCase();
    const lowerWord = word.toLowerCase();
    const matchIndex = lowerText.indexOf(lowerWord);
    const contextStart = matchIndex >= 0 ? Math.max(matchIndex - 90, 0) : 0;
    const contextEnd = matchIndex >= 0 ? Math.min(matchIndex + word.length + 90, page.text.length) : Math.min(page.text.length, 180);

    const nextSelection = {
      word,
      originalTextWord: word,
      pageNumber,
      context: page.text.slice(contextStart, contextEnd).trim(),
      panelTop: panelPosition.top,
      panelLeft: panelPosition.left,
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

  const handleVocabHover = useCallback((entry: VocabEntry, rect: DOMRect) => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    const panelPosition = getLookupPanelPosition(rect, readerShellRef.current?.getBoundingClientRect());
    setVocabHover({ entry, panelTop: panelPosition.top, panelLeft: panelPosition.left });
  }, []);

  const handleVocabLeave = useCallback(() => {
    hoverTimerRef.current = setTimeout(() => setVocabHover(null), 200);
  }, []);

  const handleSentenceHover = useCallback((entry: TranslatedSentence, top: number) => {
    if (sentenceHoverTimerRef.current) clearTimeout(sentenceHoverTimerRef.current);
    setSentenceHover({ entry, top });
  }, []);

  const handleSentenceLeave = useCallback(() => {
    sentenceHoverTimerRef.current = setTimeout(() => setSentenceHover(null), 200);
  }, []);

  const saveTranslation = () => {
    if (!sentenceSelection || !translationResult) return;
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

  if (isLoadingContent) {
    return (
      <div className="bg-surface border border-border rounded-3xl min-h-[420px] shadow-sm flex items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-text-secondary">
          <Loader2 size={24} className="animate-spin text-accent" />
          <p className="text-xs font-bold uppercase tracking-[0.2em]">Loading book</p>
        </div>
      </div>
    );
  }

  if (contentError || !content || !activePage) {
    return (
      <div className="bg-surface border border-border rounded-3xl min-h-[420px] shadow-sm flex items-center justify-center p-8 text-center">
        <div className="space-y-3 max-w-md">
          <p className="text-sm font-bold text-text-primary">Unable to open this imported book</p>
          <p className="text-xs text-text-secondary leading-relaxed">{contentError || 'No readable content was found for this file.'}</p>
        </div>
      </div>
    );
  }

  return (
    <div ref={readerShellRef} className="relative">
      <div className="bg-surface border-border rounded-3xl overflow-hidden min-h-[520px] flex flex-col shadow-sm border">
        <div className="px-6 py-5 border-b border-bg bg-bg/30 flex flex-col gap-5 md:px-8 lg:px-10">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-text-muted">
                <span>{book.contentType} Reader</span>
                <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                <span>{activePage.label}</span>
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
                value={Math.min(pageIndex + 1, Math.max(totalPages, 1))}
                onChange={(event) => updateProgress(Number(event.target.value) - 1)}
                className="reader-slider w-full"
                aria-label="Reading progress"
              />
            </div>

            <div className="flex items-center gap-2 justify-start lg:justify-end">
              <button
                onClick={() => updateProgress(pageIndex - 1)}
                disabled={pageIndex === 0}
                className="px-4 py-2 rounded-full border border-border text-xs font-bold text-text-secondary disabled:opacity-40 disabled:cursor-not-allowed hover:bg-bg transition-colors flex items-center gap-1"
              >
                <ChevronLeft size={14} />
                Previous
              </button>
              <button
                onClick={() => updateProgress(pageIndex + 1)}
                disabled={pageIndex >= totalPages - 1}
                className="px-4 py-2 rounded-full bg-accent text-white text-xs font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-opacity-90 transition-colors flex items-center gap-1"
              >
                Next
                <ChevronRight size={14} />
              </button>
            </div>
          </div>
        </div>

        <div className="relative flex flex-1 min-h-0 flex-col">
          {shouldShowSidebar ? (
            <aside className="w-full border-b border-bg bg-[var(--color-reader-sidebar)] lg:absolute lg:inset-y-0 lg:left-0 lg:z-20 lg:w-[18rem] xl:w-[20rem] lg:border-b-0 lg:border-r lg:backdrop-blur-sm lg:shadow-xl">
              <div className="flex items-center justify-between gap-3 px-4 py-4 border-b border-bg/80">
                <div className="inline-flex rounded-full bg-surface p-1 border border-border shadow-sm">
                  <button
                    onClick={() => tocEntries.length > 0 && setSidebarTab('toc')}
                    disabled={tocEntries.length === 0}
                    className={`px-3 py-1.5 rounded-full text-[11px] font-bold transition-colors ${sidebarTab === 'toc' ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary'} ${tocEntries.length === 0 ? 'opacity-40 cursor-not-allowed' : ''}`}
                  >
                    Outline
                  </button>
                  <button
                    onClick={() => setSidebarTab('bookmarks')}
                    className={`px-3 py-1.5 rounded-full text-[11px] font-bold transition-colors ${sidebarTab === 'bookmarks' ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary'}`}
                  >
                    Bookmarks
                  </button>
                </div>

                <button
                  onClick={() => setIsSidebarOpen(false)}
                  className="hidden lg:flex w-8 h-8 rounded-full border border-border text-text-secondary hover:text-text-primary hover:bg-surface transition-colors items-center justify-center"
                  aria-label="Hide reader sidebar"
                >
                  <ChevronLeft size={14} />
                </button>
              </div>

              <div className="px-2 py-3 max-h-[18rem] overflow-y-auto lg:max-h-none lg:h-full">
                {sidebarTab === 'toc' ? (
                  tocEntries.length > 0 ? (
                    <div className="space-y-1">
                      {tocEntries.map((entry) => (
                        <button
                          key={`${entry.id}_${entry.pageNumber}`}
                          onClick={() => updateProgress(entry.pageNumber - 1)}
                          className={`w-full text-left rounded-2xl px-3 py-2.5 transition-colors ${currentTocEntry?.id === entry.id && currentTocEntry?.pageNumber === entry.pageNumber ? 'bg-accent text-white shadow-sm' : 'text-text-secondary hover:bg-surface hover:text-text-primary'}`}
                          style={{ paddingLeft: `${Math.max(entry.level - 1, 0) * 14 + 12}px` }}
                        >
                          <p className="text-xs font-semibold leading-relaxed">{entry.label}</p>
                          <p className={`text-[10px] mt-1 ${currentTocEntry?.id === entry.id && currentTocEntry?.pageNumber === entry.pageNumber ? 'text-white/75' : 'text-text-muted'}`}>Page {entry.pageNumber}</p>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="px-4 py-10 text-center">
                      <p className="text-xs font-medium text-text-muted">This file does not include a table of contents.</p>
                    </div>
                  )
                ) : bookmarks.length > 0 ? (
                  <div className="space-y-2">
                    {bookmarks.map((bookmark) => (
                      <div
                        key={bookmark.id}
                        className={`rounded-2xl border px-3 py-3 transition-colors ${activePage?.pageNumber === bookmark.pageNumber ? 'border-accent/30 bg-accent-light' : 'border-transparent hover:border-border hover:bg-surface'}`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <button
                            onClick={() => updateProgress(bookmark.pageNumber - 1)}
                            className="text-left min-w-0 flex-1"
                          >
                            <p className="text-xs font-semibold text-text-primary">{bookmark.label}</p>
                            <p className="text-[10px] uppercase tracking-[0.16em] text-text-muted mt-1">Page {bookmark.pageNumber}</p>
                            <p className="text-xs text-text-secondary mt-2 leading-5">{bookmark.preview || 'Jump back to this saved page.'}</p>
                          </button>
                          <button
                            onClick={() => removeBookmark(bookmark.pageNumber)}
                            className="w-8 h-8 rounded-full text-text-muted hover:text-red-500 hover:bg-red-500/10 transition-colors flex items-center justify-center"
                            aria-label={`Remove bookmark for page ${bookmark.pageNumber}`}
                            title={`Remove bookmark for page ${bookmark.pageNumber}`}
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="px-4 py-10 text-center">
                    <p className="text-xs font-medium text-text-muted">Use the bookmark icon on the top right to pin the current page.</p>
                  </div>
                )}
              </div>
            </aside>
          ) : null}

          <div className="flex-1 overflow-y-auto px-6 py-8 md:px-10 md:py-10 lg:px-14 lg:py-12 lg:min-h-[72vh]">
            <article
              ref={articleRef}
              data-page-number={activePage.pageNumber}
              onMouseUp={handleSelection}
              className="reader-body max-w-4xl mx-auto font-serif text-[1.45rem] leading-[2.05] text-text-primary selection:bg-accent selection:text-white"
            >
              {renderedParagraphs.map((paragraph, index) => (
                <p key={`${activePage.pageNumber}_${index}`} className="mb-8 last:mb-0">
                  {sentenceHighlightRegex || highlightRegex
                    ? tokenizeParagraphCombined(paragraph, sentenceHighlightMap, sentenceHighlightRegex, vocabHighlightMap, highlightRegex, handleVocabHover, handleVocabLeave, handleSentenceHover, handleSentenceLeave)
                    : paragraph}
                </p>
              ))}
            </article>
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
            style={selectionPanelStyle}
            className="fixed right-4 z-[200] w-[min(24rem,calc(100vw-1.5rem))] max-h-[min(38rem,calc(100vh-7rem))] md:right-6 lg:right-auto lg:w-[22rem] lg:h-[min(40rem,calc(100vh-8rem))] lg:max-h-none"
          >
            <motion.div
              className="bg-surface rounded-2xl shadow-2xl border border-accent/20 overflow-hidden backdrop-blur cursor-grab active:cursor-grabbing lg:flex lg:h-full lg:flex-col"
            >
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

              <div className="px-5 py-5 overflow-y-auto max-h-[min(33rem,calc(100vh-12rem))] lg:min-h-0 lg:flex-1 lg:max-h-none">
                <LookupPanelBody
                  lookupResult={lookupResult}
                  isLoading={isLookupLoading}
                  lookupError={lookupError}
                  canUseAiLookup={canUseAiLookup}
                  onUseAiLookup={() => void performLookup(pendingLookupWord || editableWord || selection.word, 'ai')}
                  dictPanelRef={dictPanelRef}
                  footer={lookupResult ? (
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
                  ) : null}
                />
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
                    "{sentenceSelection.text.length > 120 ? sentenceSelection.text.slice(0, 117) + '…' : sentenceSelection.text}"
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

      {vocabHover && !selection && !sentenceSelection && !sentenceHover && (
        <SavedVocabLookupPanel
          entry={vocabHover.entry}
          language={book.language}
          position={{ top: vocabHover.panelTop, left: vocabHover.panelLeft }}
          onClose={() => setVocabHover(null)}
          onMouseEnter={() => { if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current); }}
          onMouseLeave={handleVocabLeave}
        />
      )}

      {sentenceHover && !selection && !sentenceSelection && (
        <div
          className="fixed right-4 md:right-6 z-[199] w-[min(22rem,calc(100vw-1.5rem))]"
          style={{ top: `${Math.min(Math.max(sentenceHover.top - 20, 80), (typeof window !== 'undefined' ? window.innerHeight : 600) - 280)}px` }}
          onMouseEnter={() => { if (sentenceHoverTimerRef.current) clearTimeout(sentenceHoverTimerRef.current); }}
          onMouseLeave={() => setSentenceHover(null)}
        >
          <div className="bg-surface rounded-2xl shadow-2xl border border-yellow-300/60 overflow-hidden">
            <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-bg bg-bg/60">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted">Translation · Page {sentenceHover.entry.pageNumber}</p>
              <button
                onClick={() => {
                  onDeleteTranslation(sentenceHover.entry.id);
                  setSentenceHover(null);
                }}
                className="text-text-muted hover:text-red-500 transition-colors flex-shrink-0"
                title="Remove highlight"
              >
                <X size={14} />
              </button>
            </div>
            <div className="px-5 py-4">
              <p className="text-sm text-text-primary leading-relaxed">{sentenceHover.entry.translation}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
