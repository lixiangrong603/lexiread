import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bookmark, ChevronLeft, ChevronRight, Loader2, Play, Pause, X } from 'lucide-react';
import { Book, JumpTarget, ParsedBookContent, ReaderBookmark, ReaderTocEntry, ReadingNote, TranslatedSentence, VocabEntry, WordTimestamp } from '../../types';
import { ReaderFloatingControls } from './ReaderFloatingControls';
import { SavedVocabLookupPanel, getLookupPanelPosition } from './SavedVocabLookupPanel';
import { DictionaryPanel } from './DictionaryPanel';
import { TranslationPanel } from './TranslationPanel';
import { ReflectionPanel } from './ReflectionPanel';
import { buildSentenceHighlightKey, buildHighlightMap, buildHighlightRegex } from './highlightUtils';
import { useAudioSync } from '../../hooks/useAudioSync';
import { formatTime } from './AudioPlayerBar';


interface DocumentReaderProps {
  book: Book;
  savedVocab: VocabEntry[];
  savedTranslations: TranslatedSentence[];
  savedNotes?: ReadingNote[];
  onSaveVocab: (entry: VocabEntry) => void;
  onSaveTranslation: (entry: TranslatedSentence) => void;
  onDeleteTranslation?: (id: string) => void;
  onUpdateBook: (book: Book) => void;
  onSaveReflection: (note: ReadingNote) => void;
  jumpToVocab?: JumpTarget | null;
  onJumpToVocabHandled?: () => void;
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

function tokenizeParagraph(
  text: string,
  highlightMap: Map<string, VocabEntry>,
  regex: RegExp,
  onClick: (entry: VocabEntry, rect: DOMRect) => void,
): React.ReactNode[] {
  const parts = text.split(regex);
  return parts.flatMap<React.ReactNode>((part, i) => {
    if (!part) return [];
    const entry = highlightMap.get(part.toLowerCase());
    if (entry) {
      return [(
        <mark
          key={i}
          className="vocab-highlight cursor-pointer"
          data-vocab-word={part.toLowerCase()}
          onClick={(e) => {
            e.stopPropagation();
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            onClick(entry, rect);
          }}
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
  onWordClick: (entry: VocabEntry, rect: DOMRect) => void,
  onSentenceClick: (entry: TranslatedSentence, rect: DOMRect) => void,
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
        className="sentence-highlight cursor-pointer"
        {...getSentenceDataProps()}
        onClick={(e) => {
          e.stopPropagation();
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          onSentenceClick(sentenceEntry, rect);
        }}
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
          className="vocab-highlight sentence-highlight-inline cursor-pointer"
          data-vocab-word={part.toLowerCase()}
          {...getSentenceDataProps()}
          onClick={(e) => {
            e.stopPropagation();
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            onWordClick(wordEntry, rect);
          }}
        >
          {part}
        </mark>
      )];
    }

    return [(
      <span
        key={`${keyPrefix}_text_${index}`}
        className="sentence-highlight cursor-pointer"
        {...getSentenceDataProps()}
        onClick={(e) => {
          e.stopPropagation();
          const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
          onSentenceClick(sentenceEntry, rect);
        }}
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
  onWordClick: (entry: VocabEntry, rect: DOMRect) => void,
  onSentenceClick: (entry: TranslatedSentence, rect: DOMRect) => void,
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
        onWordClick,
        onSentenceClick,
        `sent_${i}`,
      );
    }
    if (wordRegex) {
      return tokenizeParagraph(part, wordMap, wordRegex, onWordClick);
    }
    return [part];
  });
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
    .split(/\n+/)
    .map((paragraph) => paragraph.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);
}

interface RenderHighlightContext {
  highlightMap: Map<string, VocabEntry>;
  regex: RegExp | null;
  sentenceMap: Map<string, TranslatedSentence>;
  sentenceRegex: RegExp | null;
  onWordClick: (entry: VocabEntry, rect: DOMRect) => void;
  onSentenceClick: (entry: TranslatedSentence, rect: DOMRect) => void;
  noteSegments?: { text: string; notes: ReadingNote[] }[];
  onNoteClick?: (target: HTMLElement) => void;
}

function arraysEqual(a: ReadingNote[], b: ReadingNote[]) {
  return a.length === b.length && a.every((n, i) => n.id === b[i]?.id);
}

function renderAudioParagraph(
  paragraph: string,
  pageWords: WordTimestamp[] | undefined,
  wordOffset: number,
  currentTimeMs: number,
  onWordClick: (startMs: number) => void,
  highlightCtx: RenderHighlightContext,
): { elements: React.ReactNode[]; consumed: number } {
  if (!pageWords || pageWords.length === 0) return { elements: [paragraph], consumed: 0 };

  const { highlightMap, regex, sentenceMap, sentenceRegex, onWordClick: onVocabClick, onSentenceClick, noteSegments, onNoteClick } = highlightCtx;

  // Pre-compute note character ranges
  const noteRanges: { start: number; end: number; notes: ReadingNote[] }[] = [];
  if (noteSegments && noteSegments.length > 0 && onNoteClick) {
    let searchFrom = 0;
    for (const seg of noteSegments) {
      const pos = paragraph.indexOf(seg.text, searchFrom);
      if (pos >= 0) {
        if (seg.notes.length > 0) {
          noteRanges.push({ start: pos, end: pos + seg.text.length, notes: seg.notes });
        }
        searchFrom = pos + seg.text.length;
      }
    }
  }

  const sentenceParts = sentenceRegex ? paragraph.split(sentenceRegex) : [paragraph];
  const groups: { nodes: React.ReactNode[]; notes: ReadingNote[] }[] = [];
  let cursor = 0;
  let paragraphCharPos = 0;

  for (let si = 0; si < sentenceParts.length; si++) {
    const sentencePart = sentenceParts[si];
    if (!sentencePart) continue;

    // Find sentence part position in paragraph for note alignment
    const partStart = paragraph.indexOf(sentencePart, paragraphCharPos);
    const partBasePos = partStart >= 0 ? partStart : paragraphCharPos;

    const sentenceEntry = sentenceMap.get(sentencePart.toLowerCase()) ?? undefined;
    const sentenceKey = sentenceEntry ? buildSentenceHighlightKey(sentenceEntry.text) : undefined;
    let hasAnchor = false;

    const segments = sentencePart.split(/(\s+|[^\p{L}\p{N}'-]+)/u);
    let charPos = 0;

    for (let i = 0; i < segments.length; i++) {
      const token = segments[i];
      if (!token) continue;

      const absCharPos = partBasePos + charPos;

      if (!/[\p{L}\p{N}'-]+/u.test(token)) {
        // Determine note state at this position
        const activeNotes = noteRanges
          .filter(r => absCharPos >= r.start && absCharPos < r.end)
          .flatMap(r => r.notes);
        const lastGroup = groups.length > 0 ? groups[groups.length - 1] : null;
        if (!lastGroup || !arraysEqual(lastGroup.notes, activeNotes)) {
          groups.push({ nodes: [], notes: activeNotes });
        }
        groups[groups.length - 1].nodes.push(token);
        charPos += token.length;
        continue;
      }

      const timing = pageWords[wordOffset + cursor];
      cursor++;

      if (!timing) {
        const activeNotes = noteRanges
          .filter(r => absCharPos >= r.start && absCharPos < r.end)
          .flatMap(r => r.notes);
        const lastGroup = groups.length > 0 ? groups[groups.length - 1] : null;
        if (!lastGroup || !arraysEqual(lastGroup.notes, activeNotes)) {
          groups.push({ nodes: [], notes: activeNotes });
        }
        groups[groups.length - 1].nodes.push(token);
        charPos += token.length;
        continue;
      }

      const isActive = currentTimeMs >= timing.startMs && currentTimeMs < timing.endMs;
      const entry = regex ? highlightMap.get(token.toLowerCase()) : undefined;

      const highlightClasses = ['word-timed'];
      if (isActive) highlightClasses.push('word-active');
      if (entry && sentenceEntry) {
        highlightClasses.push('vocab-highlight', 'sentence-highlight-inline');
      } else if (entry) {
        highlightClasses.push('vocab-highlight');
      } else if (sentenceEntry) {
        highlightClasses.push('sentence-highlight');
      }

      const dataAttrs: Record<string, string> = {};
      if (sentenceKey) {
        dataAttrs['data-sentence-text'] = sentenceKey;
        if (!hasAnchor) {
          dataAttrs['data-sentence-anchor'] = 'true';
          hasAnchor = true;
        }
      }

      const activeNotes = noteRanges
        .filter(r => absCharPos >= r.start && absCharPos < r.end)
        .flatMap(r => r.notes);
      const lastGroup = groups.length > 0 ? groups[groups.length - 1] : null;
      if (!lastGroup || !arraysEqual(lastGroup.notes, activeNotes)) {
        groups.push({ nodes: [], notes: activeNotes });
      }
      groups[groups.length - 1].nodes.push(
        <span
          key={`w_${wordOffset + cursor}_${timing.startMs}`}
          data-start-ms={timing.startMs}
          data-end-ms={timing.endMs}
          {...dataAttrs}
          className={`${highlightClasses.join(' ')}${(entry || sentenceEntry) ? ' cursor-pointer' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            onWordClick(timing.startMs);
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            if (entry) onVocabClick(entry, rect);
            if (sentenceEntry) onSentenceClick(sentenceEntry, rect);
          }}
        >
          {token}
        </span>,
      );
      charPos += token.length;
    }

    paragraphCharPos = partBasePos + sentencePart.length;
  }

  // Flatten groups into elements, wrapping note groups
  const elements: React.ReactNode[] = [];
  for (const group of groups) {
    if (group.notes.length > 0 && onNoteClick) {
      elements.push(
        <span
          key={`note_${group.notes.map(n => n.id).join('_')}_${elements.length}`}
          className="reflection-inline cursor-pointer"
          onClickCapture={(e) => {
            e.stopPropagation();
            onNoteClick(e.currentTarget as HTMLElement);
          }}
        >
          {group.nodes}
        </span>,
      );
    } else {
      for (const node of group.nodes) {
        elements.push(node);
      }
    }
  }

  return { elements, consumed: cursor };
}

export function DocumentReader({ book, savedVocab, savedTranslations, savedNotes = [], onSaveVocab, onSaveTranslation, onUpdateBook, onSaveReflection, jumpToVocab = null, onJumpToVocabHandled }: DocumentReaderProps) {
  const [content, setContent] = useState<ParsedBookContent | null>(null);
  const [isLoadingContent, setIsLoadingContent] = useState(true);
  const [contentError, setContentError] = useState('');
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [pageIndex, setPageIndex] = useState(Math.max((book.currentPage || 1) - 1, 0));
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'toc' | 'bookmarks'>('toc');
  const [bookmarkSyncError, setBookmarkSyncError] = useState('');
  const [vocabClick, setVocabClick] = useState<{ entry: VocabEntry; panelTop: number; panelLeft?: number } | null>(null);
  const [sentenceClick, setSentenceClick] = useState<{ entry: TranslatedSentence; top: number; left?: number } | null>(null);
  const [noteClick, setNoteClick] = useState<{ notes: ReadingNote[]; top: number; left?: number } | null>(null);
  const [sentenceSelection, setSentenceSelection] = useState<{ text: string; pageNumber: number; panelTop?: number; panelLeft?: number } | null>(null);
  const [selectionAction, setSelectionAction] = useState<'translate' | 'reflect' | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editTexts, setEditTexts] = useState<Record<number, string>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [isImportingSrt, setIsImportingSrt] = useState(false);
  const [showRetranscribeConfirm, setShowRetranscribeConfirm] = useState(false);
  const [transcribeAction, setTranscribeAction] = useState<'start' | 'retry'>('start');
  const [retranscribeLang, setRetranscribeLang] = useState<'EN' | 'FR' | 'ZH' | 'auto'>(
    book.language === 'EN' || book.language === 'FR' || book.language === 'ZH' || book.language === 'auto' ? book.language : 'auto',
  );
  const [retranscribeBackend, setRetranscribeBackend] = useState<'auto' | 'local' | 'azure'>('auto');
  const srtInputRef = useRef<HTMLInputElement>(null);
  const [transcriptionProgress, setTranscriptionProgress] = useState<{ wordCount: number; estimatedProgress: number } | null>(null);
  const bookImportStatus = book.importStatus;
  const articleRef = useRef<HTMLElement>(null);
  const readerShellRef = useRef<HTMLDivElement>(null);
  const jumpHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isAudioBook = book.contentType === 'AUDIO' || book.contentType === 'VIDEO';
  const audioUrl = content?.audioUrl ?? null;

  const audioSync = useAudioSync(isAudioBook && audioUrl ? audioUrl : '');

  useEffect(() => {
    if (!isAudioBook) return;
    const target = articleRef.current?.querySelector('.sentence-active, .word-active');
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [audioSync.currentTimeMs, isAudioBook]);

  useEffect(() => {
    let cancelled = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let pollCount = 0;
    const MAX_POLLS = 40; // ~2 minutes at 3s intervals

    async function loadContent() {
      try {
        const response = await fetch(`/api/books/${book.id}/content`);
        const payload = await response.json() as ParsedBookContent & { importStatus?: string; importError?: string; error?: string };
        if (!response.ok) {
          throw new Error(payload.error || 'Failed to load stored content.');
        }

        if (!cancelled) {
          const normalized = normalizeContent(payload);

          if (isAudioBook && normalized.pages.length === 0) {
            const importStatus = payload.importStatus;

            if (importStatus && importStatus !== bookImportStatus) {
              onUpdateBook({ ...book, importStatus: importStatus as Book['importStatus'], updatedAt: new Date().toISOString() });
            }

            // Check if transcription failed
            if (importStatus === 'failed') {
              setContent(normalized);
              setIsLoadingContent(false);
              setIsTranscribing(false);
              setContentError(payload.importError || 'Audio transcription failed.');
              return;
            }

            if (importStatus === 'ready') {
              setContent(normalized);
              setIsLoadingContent(false);
              setIsTranscribing(false);
              // Audio/video book with no transcription yet — show audio player + Start Transcription button
              return;
            }

            // processing status: check if there's a running transcription on the server
            if (importStatus === 'processing') {
              try {
                const tsRes = await fetch(`/api/books/${book.id}/transcription-status`);
                const tsData = await tsRes.json() as { active: boolean; progress: { wordCount: number; estimatedProgress: number } | null; done: boolean };
                if (tsData.active) {
                  // Still transcribing — keep polling indefinitely (reset counter so MAX_POLLS
                  // only applies when the server has lost track of the transcription)
                  if (!isTranscribing) {
                    setIsTranscribing(true);
                  }
                  if (tsData.progress) {
                    setTranscriptionProgress(tsData.progress);
                  }
                  setContent(normalized);
                  setIsLoadingContent(false);
                  pollCount = 0;
                  pollTimer = setTimeout(loadContent, 3000);
                  return;
                }
                if (tsData.done) {
                  // Server finished but pages haven't appeared yet — keep polling briefly
                  pollCount++;
                  if (pollCount >= 10) {
                    setContent(normalized);
                    setIsLoadingContent(false);
                    setIsTranscribing(false);
                    setContentError('Transcription completed, but no readable text was returned. Try Retry after checking the selected language and audio quality.');
                    return;
                  }
                  setContent(normalized);
                  setIsLoadingContent(false);
                  pollTimer = setTimeout(loadContent, 3000);
                  return;
                }
              } catch { /* keep polling */ }
            }

            // Handle timeout — only reachable when the server doesn't know about this transcription
            pollCount++;
            if (pollCount >= MAX_POLLS) {
              setContent(normalized);
              setIsLoadingContent(false);
              setIsTranscribing(false);
              setContentError('Transcription is taking too long. It may have failed — try the Retry button below.');
              return;
            }

            setContent(normalized);
            setIsLoadingContent(false);
            pollTimer = setTimeout(loadContent, 3000);
            return;
          }

          setIsTranscribing(false);
          setContent(normalized);
          setIsLoadingContent(false);

          if (bookImportStatus === 'processing' && normalized.pages.length > 0) {
            onUpdateBook({
              ...book,
              totalPages: normalized.pages.length,
              currentPage: 1,
              importStatus: 'ready' as const,
              importError: undefined,
              updatedAt: new Date().toISOString(),
            });
          }
        }
      } catch (error) {
        if (!cancelled) {
          setContentError(error instanceof Error ? error.message : 'Failed to load stored content.');
          setIsLoadingContent(false);
        }
      }
    }

    setIsLoadingContent(true);
    setContentError('');
    loadContent();

    return () => {
      cancelled = true;
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [book.id, retryCount]);

  useEffect(() => {
    if (!isAudioBook || !isTranscribing || !content || content.pages.length > 0 || contentError) return;

    setTranscriptionProgress(null);
    const eventSource = new EventSource(`/api/books/${book.id}/transcription-progress`);

    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data) as { wordCount: number; estimatedProgress: number; done: boolean };
        setTranscriptionProgress({ wordCount: data.wordCount, estimatedProgress: data.estimatedProgress });
        if (data.done) {
          eventSource.close();
        }
      } catch { /* ignore parse errors */ }
    };

    eventSource.onerror = () => {
      eventSource.close();
      setIsTranscribing(false);
    };

    return () => {
      eventSource.close();
    };
  }, [book.id, isAudioBook, isTranscribing, content?.pages.length, contentError]);

  useEffect(() => {
    setIsEditing(false);
    setEditTexts({});
  }, [pageIndex]);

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

  const vocabHighlightMap = useMemo(() => buildHighlightMap(savedVocab), [savedVocab]);
  const highlightRegex = useMemo(() => buildHighlightRegex([...vocabHighlightMap.keys()]), [vocabHighlightMap]);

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
  const pageNotes = activePage ? savedNotes.filter(n => n.pageNumber === activePage.pageNumber) : [];

  const paragraphNoteSegments = useMemo(() => {
    if (pageNotes.length === 0) return null;
    const map = new Map<number, { text: string; notes: ReadingNote[] }[]>();
    for (let idx = 0; idx < renderedParagraphs.length; idx++) {
      const paragraph = renderedParagraphs[idx];
      const paraNotes = pageNotes.filter(n => n.quotedText && paragraph.includes(n.quotedText));
      if (paraNotes.length === 0) continue;
      const boundaries = new Set<number>([0, paragraph.length]);
      const noteSpans: { start: number; end: number; notes: ReadingNote[] }[] = [];
      for (const n of paraNotes) {
        const qt = n.quotedText!;
        let searchFrom = 0;
        while (true) {
          const found = paragraph.indexOf(qt, searchFrom);
          if (found === -1) break;
          boundaries.add(found);
          boundaries.add(found + qt.length);
          noteSpans.push({ start: found, end: found + qt.length, notes: [n] });
          searchFrom = found + 1;
        }
      }
      const sorted = [...boundaries].sort((a, b) => a - b);
      const segments: { text: string; notes: ReadingNote[] }[] = [];
      for (let i = 0; i < sorted.length - 1; i++) {
        const s = sorted[i];
        const e = sorted[i + 1];
        if (e <= s) continue;
        const segText = paragraph.slice(s, e);
        if (!segText) continue;
        const covering = noteSpans.filter(ns => s >= ns.start && e <= ns.end).flatMap(ns => ns.notes);
        segments.push({ text: segText, notes: covering });
      }
      map.set(idx, segments);
    }
    return map;
  }, [pageNotes, renderedParagraphs]);

  const canToggleSidebar = tocEntries.length > 0 || bookmarks.length > 0 || sidebarTab === 'bookmarks';
  const shouldShowSidebar = isSidebarOpen && (tocEntries.length > 0 || bookmarks.length > 0 || sidebarTab === 'bookmarks');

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

  // Clear click popup on page change
  useEffect(() => { setVocabClick(null); setSentenceClick(null); setNoteClick(null); }, [pageIndex]);
  // Clear click popup when selection popup opens
  useEffect(() => { if (selection) { setVocabClick(null); setSentenceClick(null); setNoteClick(null); } }, [selection]);

  useEffect(() => {
    return () => {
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

  // Auto-advance page when audio plays past current page's range
  const autoAdvanceRef = useRef(0);
  useEffect(() => {
    if (!isAudioBook || !content || totalPages === 0) return;
    const segs = activePage?.segments;
    const words = activePage?.words;
    const lastEndMs = segs && segs.length > 0
      ? segs[segs.length - 1].endMs
      : words && words.length > 0
        ? words[words.length - 1].endMs
        : null;
    if (lastEndMs == null) return;

    if (audioSync.currentTimeMs >= lastEndMs && pageIndex < totalPages - 1) {
      if (autoAdvanceRef.current !== pageIndex + 1) {
        autoAdvanceRef.current = pageIndex + 1;
        updateProgress(pageIndex + 1);
      }
    } else {
      autoAdvanceRef.current = 0;
    }
  }, [audioSync.currentTimeMs, isAudioBook, activePage, pageIndex, totalPages, updateProgress]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable)) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); updateProgress(pageIndexRef.current + 1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); updateProgress(pageIndexRef.current - 1); }
      else if (e.key === ' ' && isAudioBook) { e.preventDefault(); audioSync.togglePlayPause(); }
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

  const floatingControls: never[] = [];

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

  const handleSelection = () => {
    const domSelection = window.getSelection();
    const rawText = domSelection?.toString() ?? '';
    const trimmedRaw = rawText.trim();

    if (!trimmedRaw) {
      setSelection(null);
      setSentenceSelection(null);
      setSelectionAction(null);
      return;
    }

    if (/\s/.test(trimmedRaw)) {
      const range = domSelection?.rangeCount ? domSelection.getRangeAt(0) : null;
      const ancestor = range?.commonAncestorContainer ?? null;
      const pageElement = ancestor instanceof Element
        ? ancestor.closest<HTMLElement>('[data-page-number]')
        : ancestor?.parentElement?.closest<HTMLElement>('[data-page-number]');
      const pageNumber = Number(pageElement?.dataset.pageNumber || 0);
      if (!pageNumber || !content) return;

      const panelPosition = getLookupPanelPosition(
        range?.getBoundingClientRect(),
        readerShellRef.current?.getBoundingClientRect(),
      );

      setSelection(null);
      setSentenceSelection({ text: trimmedRaw, pageNumber, panelTop: panelPosition.top, panelLeft: panelPosition.left });
      return;
    }

    const word = sanitizeSelectedWord(trimmedRaw);
    if (!word) return;

    setSentenceSelection(null);
    setSelectionAction(null);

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

    setSelection({
      word,
      originalTextWord: word,
      pageNumber,
      context: page.text.slice(contextStart, contextEnd).trim(),
      panelTop: panelPosition.top,
      panelLeft: panelPosition.left,
    });
  };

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

  const handleNoteClick = useCallback((target: HTMLElement) => {
    const notes = pageNotes.filter(n => n.quotedText && (target.textContent ?? '').includes(n.quotedText));
    if (notes.length === 0) return;
    setVocabClick(null);
    setSentenceClick(null);
    setSentenceSelection(null);
    setSelectionAction(null);
    const rect = target.getBoundingClientRect();
    const panelPosition = getLookupPanelPosition(rect, readerShellRef.current?.getBoundingClientRect());
    setNoteClick((prev) => {
      const sameNotes = prev && prev.notes.length === notes.length && prev.notes.every((n, i) => n.id === notes[i]?.id);
      return sameNotes ? null : { notes, top: panelPosition.top, left: panelPosition.left };
    });
  }, [pageNotes]);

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

  if (contentError || (!content && !isLoadingContent)) {
    const isAudioError = isAudioBook && (contentError || bookImportStatus === 'failed');

    return (
      <div className="bg-surface border border-border rounded-3xl min-h-[420px] shadow-sm flex items-center justify-center p-8 text-center">
        <div className="space-y-3 max-w-md">
          <p className="text-sm font-bold text-text-primary">Unable to open this imported book</p>
          <p className="text-xs text-text-secondary leading-relaxed">
            {contentError || book.importError || 'No readable content was found for this file.'}
          </p>
          {isAudioError && (
            <button
              onClick={() => { setTranscribeAction('retry'); setShowRetranscribeConfirm(true); }}
              className="mt-2 px-4 py-2 bg-accent text-white rounded-full text-xs font-bold hover:bg-opacity-90 transition-all"
            >
              Retry Transcription
            </button>
          )}
        </div>
      </div>
    );
  }

  const isAudioProcessing = isAudioBook && content && content.pages.length === 0 && !contentError && isTranscribing;
  const isAudioDownloading = isAudioBook && content && content.pages.length === 0 && !contentError && !isTranscribing && bookImportStatus === 'processing';
  const isAudioWaiting = isAudioBook && content && content.pages.length === 0 && !contentError && !isTranscribing && bookImportStatus === 'ready';

  return (
    <div ref={readerShellRef} className="relative">
      <div className="bg-surface border-border rounded-3xl overflow-hidden min-h-[520px] flex flex-col shadow-sm border">
        <div className="px-6 py-5 border-b border-bg bg-bg/30 flex flex-col gap-5 md:px-8 lg:px-10">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-text-muted">
                <span>{book.contentType} Reader</span>
                {activePage && (
                  <>
                    <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                    <span>{activePage.label}</span>
                  </>
                )}
              </div>
              {bookmarkSyncError ? (
                <p className="text-[11px] text-red-500 mt-2">{bookmarkSyncError}</p>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isAudioBook ? (
              <>
                {audioSync.isLoaded && (
                  <>
                    <button
                      onClick={audioSync.togglePlayPause}
                      className="w-7 h-7 flex items-center justify-center rounded-full bg-accent text-white hover:bg-opacity-90 active:scale-95 transition-all flex-shrink-0"
                      title={audioSync.isPlaying ? 'Pause' : 'Play'}
                    >
                      {audioSync.isPlaying ? <Pause size={12} /> : <Play size={12} className="ml-0.5" />}
                    </button>
                    <span className="text-[10px] text-text-secondary font-mono tabular-nums flex-shrink-0 whitespace-nowrap">
                      {formatTime(audioSync.currentTimeMs)}/{formatTime(audioSync.durationMs)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={audioSync.durationMs || 1}
                      value={audioSync.currentTimeMs}
                      onChange={(e) => audioSync.seek(Number(e.target.value))}
                      className="flex-1 min-w-0 reader-slider"
                    />
                    <select
                      value={audioSync.playbackRate}
                      onChange={(e) => audioSync.setPlaybackRate(Number(e.target.value))}
                      className="bg-bg border border-border rounded-md px-1.5 py-1 text-[10px] text-text-secondary focus:outline-none focus:ring-2 focus:ring-accent/20 flex-shrink-0"
                    >
                      {[0.5, 0.75, 1, 1.25, 1.5].map((s) => (
                        <option key={s} value={s}>{s}x</option>
                      ))}
                    </select>
                    <button
                      onClick={() => { if (isEditing) { setIsEditing(false); setEditTexts({}); } else { setIsEditing(true); } }}
                      className={`w-6 h-6 rounded-full border border-border flex items-center justify-center text-[9px] font-bold flex-shrink-0 ${isEditing ? 'bg-amber-500 text-white border-amber-500' : 'text-text-secondary hover:bg-bg'}`}
                      aria-label={isEditing ? 'Exit edit mode' : 'Edit page text'}
                      title={isEditing ? 'Exit edit mode' : 'Edit'}
                    >
                      {isEditing ? '✕' : '✎'}
                    </button>
                    <button
                      onClick={() => srtInputRef.current?.click()}
                      disabled={isImportingSrt}
                      className="w-6 h-6 rounded-full border border-border flex items-center justify-center text-text-secondary hover:bg-bg transition-colors disabled:opacity-50 flex-shrink-0"
                      aria-label="Import SRT subtitles"
                      title="Import SRT"
                    >
                      <span className="text-[7px] font-bold">SRT</span>
                    </button>
                    <button
                      onClick={() => { setRetranscribeLang(book.language); setTranscribeAction('retry'); setShowRetranscribeConfirm(true); }}
                      className="w-6 h-6 rounded-full border border-border flex items-center justify-center text-text-secondary hover:bg-bg transition-colors flex-shrink-0"
                      aria-label="Re-transcribe audio"
                      title="Re-transcribe"
                    >
                      <span className="text-[7px] font-bold">T</span>
                    </button>
                  </>
                )}
              </>
            ) : (
              <>
                <input
                  type="range"
                  min={1}
                  max={Math.max(totalPages, 1)}
                  step={1}
                  value={pageIndex + 1}
                  onChange={(e) => updateProgress(Number(e.target.value) - 1)}
                  className="flex-1 min-w-0 reader-slider"
                  aria-label="Reading progress"
                />
                {canToggleSidebar && (
                  <button
                    onClick={togglePrimarySidebar}
                    className={`w-8 h-8 rounded-full border border-border flex items-center justify-center transition-colors ${isSidebarOpen ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg'}`}
                    aria-label={isSidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
                  >
                    {isSidebarOpen ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
                  </button>
                )}
                <button
                  onClick={toggleCurrentPageBookmark}
                  className={`w-8 h-8 rounded-full border border-border flex items-center justify-center transition-colors ${activeBookmark ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg'}`}
                  aria-label={activeBookmark ? 'Remove bookmark' : 'Add bookmark'}
                >
                  <Bookmark size={13} fill={activeBookmark ? 'currentColor' : 'none'} />
                </button>
              </>
            )}
            <span className="text-[11px] text-text-muted tabular-nums flex-shrink-0">{pageIndex + 1}/{totalPages}</span>
            <button
              onClick={() => updateProgress(pageIndex - 1)}
              disabled={pageIndex === 0}
              className="px-2.5 py-1.5 rounded-full border border-border text-[11px] font-bold text-text-secondary disabled:opacity-40 disabled:cursor-not-allowed hover:bg-bg transition-colors flex items-center gap-1 flex-shrink-0"
            >
              <ChevronLeft size={12} />
            </button>
            <button
              onClick={() => updateProgress(pageIndex + 1)}
              disabled={pageIndex >= totalPages - 1}
              className="px-2.5 py-1.5 rounded-full bg-accent text-white text-[11px] font-bold disabled:opacity-40 disabled:cursor-not-allowed hover:bg-opacity-90 transition-colors flex items-center gap-1 flex-shrink-0"
            >
              <ChevronRight size={12} />
            </button>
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
            {isAudioProcessing ? (
              <div className="flex items-center justify-center min-h-[320px]">
                <div className="flex flex-col items-center gap-4 w-72">
                  <Loader2 size={24} className="animate-spin text-accent" />
                  <p className="text-xs font-bold uppercase tracking-[0.2em] text-text-secondary">Transcribing audio...</p>
                  {transcriptionProgress ? (
                    <>
                      <div className="w-full bg-border rounded-full h-2 overflow-hidden">
                        <div
                          className="h-full bg-accent rounded-full transition-all duration-500 ease-out"
                          style={{ width: `${Math.max(Math.round(transcriptionProgress.estimatedProgress * 100), 2)}%` }}
                        />
                      </div>
                      <p className="text-[11px] text-text-muted">
                        {transcriptionProgress.wordCount.toLocaleString()} words recognized{transcriptionProgress.estimatedProgress > 0 ? ` · ${Math.round(transcriptionProgress.estimatedProgress * 100)}%` : ''}
                      </p>
                    </>
                  ) : (
                    <p className="text-[11px] text-text-muted">This may take a few minutes depending on file size.</p>
                  )}
                </div>
              </div>
            ) : isAudioDownloading ? (
              <div className="flex items-center justify-center min-h-[320px]">
                <div className="flex flex-col items-center gap-5 max-w-sm text-center">
                  <Loader2 size={32} className="text-accent animate-spin" />
                  <p className="text-sm font-bold text-text-primary">Downloading audio…</p>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    The audio is still being downloaded. This may take a minute or two depending on the file size.
                  </p>
                </div>
              </div>
            ) : isAudioWaiting ? (
              <div className="flex items-center justify-center min-h-[320px]">
                <div className="flex flex-col items-center gap-5 max-w-sm text-center">
                  <p className="text-sm font-bold text-text-primary">Audio book ready</p>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    This book hasn't been transcribed yet. You can play the audio now, or start transcription to enable word-synced reading.
                  </p>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => { setTranscribeAction('start'); setShowRetranscribeConfirm(true); }}
                      className="px-5 py-2.5 bg-accent text-white rounded-full text-xs font-bold hover:bg-opacity-90 transition-all"
                    >
                      Start Transcription
                    </button>
                    <button
                      onClick={() => srtInputRef.current?.click()}
                      disabled={isImportingSrt}
                      className="px-5 py-2.5 border border-border text-text-secondary rounded-full text-xs font-bold hover:bg-bg transition-all disabled:opacity-50"
                    >
                      {isImportingSrt ? 'Importing...' : 'Import SRT'}
                    </button>
                  </div>
                </div>
              </div>
            ) : activePage ? (
              <>{isEditing ? (
              <div className="max-w-4xl mx-auto space-y-5">
                <textarea
                  value={editTexts[pageIndex] ?? activePage.text}
                  onChange={(e) => setEditTexts((prev) => ({ ...prev, [pageIndex]: e.target.value }))}
                  className="w-full min-h-[50vh] bg-surface border border-border rounded-2xl p-6 font-serif text-[1.2rem] leading-[2] text-text-primary resize-y focus:outline-none focus:border-accent/50"
                />
                <div className="flex items-center gap-3 justify-end">
                  <button
                    onClick={() => { setIsEditing(false); setEditTexts({}); }}
                    className="px-5 py-2 rounded-full border border-border text-xs font-bold text-text-secondary hover:bg-bg transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    disabled={isSaving}
                    onClick={async () => {
                      setIsSaving(true);
                      try {
                        const newText = editTexts[pageIndex] ?? activePage.text;
                        const r = await fetch(`/api/books/${book.id}/pages/${pageIndex}`, {
                          method: 'PUT',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ text: newText }),
                        });
                        if (!r.ok) throw new Error('Failed to save');
                        if (!content) return;
                        const newPages = content.pages.map((p, i) =>
                          i === pageIndex ? { ...p, text: newText } : p,
                        );
                        setContent({ ...content, pages: newPages });
                        setIsEditing(false);
                        setEditTexts({});
                      } catch { /* ignore save errors */ }
                      finally { setIsSaving(false); }
                    }}
                    className="px-5 py-2 rounded-full bg-accent text-white text-xs font-bold hover:bg-opacity-90 transition-colors disabled:opacity-50"
                  >
                    {isSaving ? 'Saving...' : 'Save'}
                  </button>
                </div>
              </div>
            ) : (
              <article
                ref={articleRef}
                data-page-number={activePage.pageNumber}
                onMouseUp={handleSelection}
                className="reader-body max-w-4xl mx-auto font-serif text-[1.45rem] leading-[2.05] text-text-primary selection:bg-accent selection:text-white"
              >
                {isAudioBook && activePage.segments && activePage.segments.length > 0
                  ? (() => {
                      const SENTENCE_END = /[.!?。！？]$/;
                      const result: React.ReactNode[] = [];
                      for (let i = 0; i < activePage.segments.length; i++) {
                        const seg = activePage.segments[i];
                        const isActive = audioSync.currentTimeMs >= seg.startMs && audioSync.currentTimeMs < seg.endMs;
                        const prevEndMs = i > 0 ? activePage.segments[i - 1].endMs : 0;
                        if (i > 0 && seg.startMs - prevEndMs > 2000) {
                          result.push(<div key={`pb_${i}`} className="h-6" />);
                        }
                        const segContent = (highlightRegex || sentenceHighlightRegex)
                          ? tokenizeParagraphCombined(seg.text, sentenceHighlightMap, sentenceHighlightRegex, vocabHighlightMap, highlightRegex, handleVocabClick, handleSentenceClick)
                          : seg.text;
                        const endsWithPunct = SENTENCE_END.test(seg.text.trim());
                        result.push(
                          <span
                            key={`seg_${activePage.pageNumber}_${i}`}
                            data-segment-start={seg.startMs}
                            data-segment-end={seg.endMs}
                            className={`sentence-timed${isActive ? ' sentence-active' : ''}`}
                            onClick={() => audioSync.seek(seg.startMs)}
                          >
                            {segContent}
                          </span>,
                        );
                        result.push(endsWithPunct ? <br key={`br_${i}`} /> : <span key={`segsp_${i}`}> </span>);
                      }
                      return result;
                    })()
                  : isAudioBook && activePage.words
                    ? renderedParagraphs.reduce((acc, paragraph, index) => {
                      const { elements, consumed } = renderAudioParagraph(
                        paragraph,
                        activePage.words,
                        acc.offset,
                        audioSync.currentTimeMs,
                        (ms: number) => audioSync.seek(ms),
                        { highlightMap: vocabHighlightMap, regex: highlightRegex, sentenceMap: sentenceHighlightMap, sentenceRegex: sentenceHighlightRegex, onWordClick: handleVocabClick, onSentenceClick: handleSentenceClick, noteSegments: paragraphNoteSegments?.get(index), onNoteClick: handleNoteClick },
                      );
                      acc.elements.push(
                        <p key={`${activePage.pageNumber}_${index}`} className="mb-8 last:mb-0">
                          {elements}
                        </p>,
                      );
                      acc.offset += consumed;
                      return acc;
                    }, { elements: [] as React.ReactNode[], offset: 0 }).elements
                  : renderedParagraphs.map((paragraph, index) => {
                      const segments = paragraphNoteSegments?.get(index);
                      if (!segments) {
                        return (
                          <p key={`${activePage.pageNumber}_${index}`} className="mb-8 last:mb-0">
                            {sentenceHighlightRegex || highlightRegex
                              ? tokenizeParagraphCombined(paragraph, sentenceHighlightMap, sentenceHighlightRegex, vocabHighlightMap, highlightRegex, handleVocabClick, handleSentenceClick)
                              : paragraph}
                          </p>
                        );
                      }
                      const renderText = (t: string) =>
                        (sentenceHighlightRegex || highlightRegex)
                          ? tokenizeParagraphCombined(t, sentenceHighlightMap, sentenceHighlightRegex, vocabHighlightMap, highlightRegex, handleVocabClick, handleSentenceClick)
                          : t;
                      return (
                        <p key={`${activePage.pageNumber}_${index}`} className="mb-8 last:mb-0">
                          {segments.map((seg, segIdx) =>
                            seg.notes.length > 0 ? (
                              <span
                                key={segIdx}
                                className="reflection-inline cursor-pointer"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleNoteClick(e.currentTarget as HTMLElement);
                                }}
                              >
                                {renderText(seg.text)}
                              </span>
                            ) : (
                              <span key={segIdx}>{renderText(seg.text)}</span>
                            )
                          )}
                        </p>
                      );
                    })}
              </article>
            )}</>) : null}
          </div>
        </div>
      </div>

      {/* Reflection tooltip */}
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
              right: noteClick.left === undefined ? '1.5rem' : undefined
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

      {vocabClick && !selection && !sentenceSelection && (
        <SavedVocabLookupPanel
          entry={vocabClick.entry}
          language={book.language}
          position={{ top: vocabClick.panelTop, left: vocabClick.panelLeft }}
          onClose={() => setVocabClick(null)}
        />
      )}

      {sentenceClick && !selection && !sentenceSelection && (
        <div
          className="fixed z-[199] w-[min(22rem,calc(100vw-1.5rem))]"
          style={{
            top: `${sentenceClick.top}px`,
            left: sentenceClick.left !== undefined ? `${sentenceClick.left}px` : undefined,
            right: sentenceClick.left === undefined ? '1.5rem' : undefined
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
      <AnimatePresence>
        {showRetranscribeConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm"
            onMouseDown={(e) => { if (e.target === e.currentTarget) setShowRetranscribeConfirm(false); }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 8 }}
              className="bg-surface rounded-2xl shadow-2xl border border-border w-[min(24rem,calc(100vw-2rem))] p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-text-primary">
                    {transcribeAction === 'start' ? 'Start Transcription' : 'Re-transcribe Audio'}
                  </p>
                  <p className="text-xs text-text-secondary mt-1 leading-relaxed">
                    {transcribeAction === 'start'
                      ? 'Generate word-synced transcript for this book. This may take a few minutes.'
                      : 'This will discard the current transcription and re-run speech recognition. This may take a few minutes.'}
                  </p>
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="block text-[10px] font-bold text-text-secondary uppercase tracking-wider mb-1">Language</label>
                      <select
                        className="w-full px-3 py-2 bg-bg border border-border rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-accent/20"
                        value={retranscribeLang}
                        onChange={(e) => setRetranscribeLang(e.target.value as 'EN' | 'FR' | 'ZH' | 'auto')}
                      >
                        <option value="auto">Auto-detect</option>
                        <option value="EN">English</option>
                        <option value="FR">French</option>
                        <option value="ZH">Chinese</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-text-secondary uppercase tracking-wider mb-1">Engine</label>
                      <select
                        className="w-full px-3 py-2 bg-bg border border-border rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-accent/20"
                        value={retranscribeBackend}
                        onChange={(e) => setRetranscribeBackend(e.target.value as 'auto' | 'local' | 'azure')}
                      >
                        <option value="auto">Auto (local first, then Azure)</option>
                        <option value="local">Local (faster-whisper / whisper.cpp)</option>
                        <option value="azure">Azure Speech</option>
                      </select>
                    </div>
                  </div>
                </div>
                <button
                  onClick={() => setShowRetranscribeConfirm(false)}
                  className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg transition-colors flex-shrink-0"
                >
                  <X size={13} />
                </button>
              </div>
              <div className="flex items-center gap-3 justify-end">
                <button
                  onClick={() => setShowRetranscribeConfirm(false)}
                  className="px-4 py-2 rounded-full border border-border text-xs font-bold text-text-secondary hover:bg-bg transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={async () => {
                    setShowRetranscribeConfirm(false);
                    try {
                      const r = await fetch(`/api/books/${book.id}/transcribe`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ language: retranscribeLang, backend: retranscribeBackend }),
                      });
                      if (r.ok) {
                        setIsTranscribing(true);
                        setContentError('');
                        setRetryCount((c) => c + 1);
                      }
                    } catch { /* ignore */ }
                  }}
                  className="px-4 py-2 rounded-full bg-accent text-white text-xs font-bold hover:bg-opacity-90 transition-colors"
                >
                  Transcribe
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <input
        ref={srtInputRef}
        type="file"
        accept=".srt"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setIsImportingSrt(true);
          try {
            const formData = new FormData();
            formData.append('srt', file);
            const r = await fetch(`/api/books/${book.id}/srt`, { method: 'POST', body: formData });
            if (r.ok) {
              setRetryCount((c) => c + 1);
            }
          } catch { /* ignore */ }
          finally { setIsImportingSrt(false); }
        }}
      />
    </div>
  );
}
