import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bookmark, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Loader2, Play, Pause, Video, X } from 'lucide-react';
import DOMPurify from 'dompurify';
import { Book, JumpTarget, PageSegment, ParsedBookContent, ReaderBookmark, ReaderTocEntry, ReadingNote, TranslatedSentence, VocabEntry, WordTimestamp } from '../../types';
import { useLanguage } from '../../context/LanguageContext';
import { ReaderFloatingControls } from './ReaderFloatingControls';
import { SavedVocabLookupPanel, getLookupPanelPosition } from './SavedVocabLookupPanel';
import { DictionaryPanel } from './DictionaryPanel';
import { TranslationPanel } from './TranslationPanel';
import { ReflectionPanel } from './ReflectionPanel';
import { VideoOverlay } from './VideoOverlay';
import { buildSentenceHighlightKey, buildHighlightMap, buildHighlightRegex } from './highlightUtils';
import { syncSegmentsToText } from '../../utils/segmentUtils';
import { applyHtmlHighlights } from '../../utils/domHighlightUtils';
import { sanitizeSelectedWord, normalizeContent, buildBookmarkPreview, getRenderableParagraphs, escapeHtml, arraysEqual } from '../../utils/readerTokenizers';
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
    const key = buildSentenceHighlightKey(entry.text);
    if (key) {
      map.set(key, entry);
    }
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

  // Search reflection-inline elements for note targets
  const reflectionNodes = Array.from(container.querySelectorAll<HTMLElement>('.reflection-inline'));
  const reflectionTarget = reflectionNodes.find((node) => {
    const nodeText = (node.textContent ?? '').trim().toLowerCase();
    return preferredTerms.some((term) => nodeText.includes(term));
  });
  if (reflectionTarget) {
    return { element: reflectionTarget, kind: 'sentence' as const };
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
  const normalizedText = text.normalize('NFC');
  const sentenceParts = sentenceRegex ? normalizedText.split(sentenceRegex) : [normalizedText];
  return sentenceParts.flatMap<React.ReactNode>((part, i) => {
    if (!part) return [];
    const sentenceEntry = sentenceMap.get(buildSentenceHighlightKey(part));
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


interface RenderHighlightContext {
  highlightMap: Map<string, VocabEntry>;
  regex: RegExp | null;
  sentenceMap: Map<string, TranslatedSentence>;
  sentenceRegex: RegExp | null;
  onWordClick: (entry: VocabEntry, rect: DOMRect) => void;
  onSentenceClick: (entry: TranslatedSentence, rect: DOMRect) => void;
  noteSegments?: { text: string; notes: ReadingNote[] }[];
  onNoteClick?: (target: HTMLElement) => void;
  pageSegments?: PageSegment[];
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

  const normParagraph = paragraph.normalize('NFC');

  const { highlightMap, regex, sentenceMap, sentenceRegex, onWordClick: onVocabClick, onSentenceClick, noteSegments, onNoteClick, pageSegments } = highlightCtx;

  const hasSegments = !!(pageSegments && pageSegments.length > 0);

  function findSegmentIdx(ms: number): number {
    if (!pageSegments) return -1;
    for (let s = 0; s < pageSegments.length; s++) {
      if (ms >= pageSegments[s].startMs && ms < pageSegments[s].endMs) return s;
    }
    return -1;
  }

  // Pre-compute note character ranges
  const noteRanges: { start: number; end: number; notes: ReadingNote[] }[] = [];
  if (noteSegments && noteSegments.length > 0 && onNoteClick) {
    let searchFrom = 0;
    for (const seg of noteSegments) {
      const pos = normParagraph.indexOf(seg.text, searchFrom);
      if (pos >= 0) {
        if (seg.notes.length > 0) {
          noteRanges.push({ start: pos, end: pos + seg.text.length, notes: seg.notes });
        }
        searchFrom = pos + seg.text.length;
      }
    }
  }

  const sentenceParts = sentenceRegex ? normParagraph.split(sentenceRegex) : [normParagraph];
  const groups: { nodes: React.ReactNode[]; notes: ReadingNote[]; segIdx: number }[] = [];
  let cursor = 0;
  let paragraphCharPos = 0;

  for (let si = 0; si < sentenceParts.length; si++) {
    const sentencePart = sentenceParts[si];
    if (!sentencePart) continue;

    // Find sentence part position in normParagraph for note alignment
    const partStart = normParagraph.indexOf(sentencePart, paragraphCharPos);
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
        const activeNotes = noteRanges
          .filter(r => absCharPos >= r.start && absCharPos < r.end)
          .flatMap(r => r.notes);
        const lastGroup = groups.length > 0 ? groups[groups.length - 1] : null;
        if (!lastGroup || !arraysEqual(lastGroup.notes, activeNotes)) {
          const segIdx = hasSegments ? (lastGroup?.segIdx ?? -1) : -1;
          groups.push({ nodes: [], notes: activeNotes, segIdx });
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
          const segIdx = hasSegments ? (lastGroup?.segIdx ?? -1) : -1;
          groups.push({ nodes: [], notes: activeNotes, segIdx });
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
      const segIdx = hasSegments ? findSegmentIdx(timing.startMs) : -1;
      const lastGroup = groups.length > 0 ? groups[groups.length - 1] : null;
      if (!lastGroup || !arraysEqual(lastGroup.notes, activeNotes) || (hasSegments && lastGroup.segIdx !== segIdx)) {
        groups.push({ nodes: [], notes: activeNotes, segIdx });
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

  // Flatten groups into elements, wrapping note groups and segment groups
  const elements: React.ReactNode[] = [];
  if (hasSegments && pageSegments) {
    // Build segment-grouped output
    let segBuf: React.ReactNode[] = [];
    let segBufIdx = -1;
    let segBufHasNotes = false;

    const flushSegBuf = () => {
      if (segBuf.length === 0) return;
      if (segBufIdx >= 0 && segBufIdx < pageSegments.length) {
        const seg = pageSegments[segBufIdx];
        const segActive = currentTimeMs >= seg.startMs && currentTimeMs < seg.endMs;
        elements.push(
          <span
            key={`seg_${seg.startMs}`}
            data-segment-start={seg.startMs}
            data-segment-end={seg.endMs}
            className={`sentence-timed${segActive ? ' sentence-active' : ''}${segBufHasNotes ? ' reflection-inline cursor-pointer' : ''}`}
            onClick={segBufHasNotes ? ((e) => {
              e.stopPropagation();
              onNoteClick?.(e.currentTarget as HTMLElement);
            }) : undefined}
          >
            {segBuf}
          </span>,
        );
      } else {
        elements.push(...segBuf);
      }
      segBuf = [];
      segBufIdx = -1;
      segBufHasNotes = false;
    };

    for (const group of groups) {
      if (group.segIdx !== segBufIdx && segBuf.length > 0) {
        flushSegBuf();
      }
      segBufIdx = group.segIdx;

      if (group.notes.length > 0 && onNoteClick) {
        segBufHasNotes = true;
        segBuf.push(
          <span
            key={`note_${group.notes.map(n => n.id).join('_')}_${elements.length}_${segBuf.length}`}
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
          segBuf.push(node);
        }
      }
    }
    flushSegBuf();
  } else {
    // No segments — original flatten logic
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
  }

  return { elements, consumed: cursor };
}

interface TocTreeItemProps {
  entry: ReaderTocEntry;
  depth: number;
  isActive: boolean;
  isExpanded: boolean;
  hasChildren: boolean;
  isAudioBook: boolean;
  expandedIds: Set<string>;
  onToggle: (id: string) => void;
  onSelect: (entry: ReaderTocEntry) => void;
}

function TocTreeItem({ entry, depth, isActive, isExpanded, hasChildren, isAudioBook, expandedIds, onToggle, onSelect }: TocTreeItemProps) {
  const { t } = useLanguage();
  const indentPx = depth * 16;

  return (
    <div>
      <button
        onClick={() => onSelect(entry)}
        className={`w-full text-left rounded-2xl px-3 py-2.5 transition-colors flex items-start gap-1.5 ${
          isActive
            ? 'bg-accent text-white shadow-sm'
            : 'text-text-secondary hover:bg-surface hover:text-text-primary'
        }`}
        style={{ paddingLeft: `${indentPx + 12}px` }}
      >
        {hasChildren && (
          <span
            className="flex-shrink-0 mt-0.5"
            onClick={(e) => {
              e.stopPropagation();
              onToggle(entry.id);
            }}
          >
            {isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold leading-relaxed truncate">{entry.label}</p>
          {isAudioBook && entry.startMs != null ? (
            <p className={`text-[10px] mt-1 ${isActive ? 'text-white/75' : 'text-text-muted'}`}>
              {formatTime(entry.startMs)}
            </p>
          ) : (
            <p className={`text-[10px] mt-1 ${isActive ? 'text-white/75' : 'text-text-muted'}`}>
              {t('translib.page')} {entry.pageNumber}
            </p>
          )}
        </div>
      </button>
      {entry.summary && (
        <p
          className="text-[10px] text-text-muted leading-relaxed mt-0.5 mx-3 truncate"
          style={{ paddingLeft: `${indentPx + (hasChildren ? 36 : 24)}px` }}
          title={entry.summary}
        >
          {entry.summary}
        </p>
      )}
      {hasChildren && isExpanded && entry.children && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="overflow-hidden"
        >
          <TocTree
            entries={entry.children}
            depth={depth + 1}
            expandedIds={expandedIds}
            activeEntryId={isActive ? entry.id : ''}
            onToggle={onToggle}
            onSelect={onSelect}
            isAudioBook={isAudioBook}
          />
        </motion.div>
      )}
    </div>
  );
}

interface TocTreeProps {
  entries: ReaderTocEntry[];
  depth: number;
  expandedIds: Set<string>;
  activeEntryId: string;
  onToggle: (id: string) => void;
  onSelect: (entry: ReaderTocEntry) => void;
  isAudioBook: boolean;
}

function TocTree({ entries, depth, activeEntryId, expandedIds, onToggle, onSelect, isAudioBook }: TocTreeProps) {
  return (
    <div className="space-y-1">
      {entries.map((entry) => (
        <TocTreeItem
          key={entry.id}
          entry={entry}
          depth={depth}
          isActive={entry.id === activeEntryId}
          isExpanded={expandedIds.has(entry.id)}
          hasChildren={(entry.children?.length ?? 0) > 0}
          isAudioBook={isAudioBook}
          expandedIds={expandedIds}
          onToggle={onToggle}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

export function DocumentReader({ book, savedVocab, savedTranslations, savedNotes = [], onSaveVocab, onSaveTranslation, onUpdateBook, onSaveReflection, jumpToVocab = null, onJumpToVocabHandled }: DocumentReaderProps) {
  const { t } = useLanguage();
  const [content, setContent] = useState<ParsedBookContent | null>(null);
  const [isLoadingContent, setIsLoadingContent] = useState(true);
  const [contentError, setContentError] = useState('');
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [pageIndex, setPageIndex] = useState(Math.max((book.currentPage || 1) - 1, 0));
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'toc' | 'bookmarks'>('toc');
  const [fontSizeLevel, setFontSizeLevel] = useState(0);
  const [bookmarkSyncError, setBookmarkSyncError] = useState('');
  const [vocabClick, setVocabClick] = useState<{ entry: VocabEntry; panelTop: number; panelLeft?: number } | null>(null);
  const [sentenceClick, setSentenceClick] = useState<{ entry: TranslatedSentence; top: number; left?: number } | null>(null);
  const [noteClick, setNoteClick] = useState<{ notes: ReadingNote[]; top: number; left?: number } | null>(null);
  const [sentenceSelection, setSentenceSelection] = useState<{ text: string; pageNumber: number; panelTop?: number; panelLeft?: number } | null>(null);
  const [selectionAction, setSelectionAction] = useState<'translate' | 'reflect' | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editSession, setEditSession] = useState(0);
  const [isSaving, setIsSaving] = useState(false);
  const editArticleRef = useRef<HTMLElement>(null);
  const editInitialTextRef = useRef('');
  const editInitialHtmlRef = useRef('');
  const [saveError, setSaveError] = useState('');
  const [isImportingSrt, setIsImportingSrt] = useState(false);
  const [showRetranscribeConfirm, setShowRetranscribeConfirm] = useState(false);
  const [showChapterAnalyzeConfirm, setShowChapterAnalyzeConfirm] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  const [videoTimeMs, setVideoTimeMs] = useState(0);
  const [videoIsPlaying, setVideoIsPlaying] = useState(false);
  const videoElementRef = useRef<HTMLVideoElement | null>(null);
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
  const readerCardRef = useRef<HTMLDivElement>(null);
  const jumpHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isAnalyzingChapters, setIsAnalyzingChapters] = useState(false);
  const [chapterAnalysisError, setChapterAnalysisError] = useState('');
  const [expandedChapterIds, setExpandedChapterIds] = useState<Set<string>>(new Set());

  const isAudioBook = book.contentType === 'AUDIO' || book.contentType === 'VIDEO';
  const audioUrl = content?.audioUrl ?? null;
  const videoUrl = content?.videoUrl ?? null;

  const readerFontSize = 1.45 + fontSizeLevel * 0.15;
  const readerLineHeight = 2.05 + fontSizeLevel * 0.1;

  const audioSync = useAudioSync(isAudioBook && audioUrl ? audioUrl : '');

  // Prevent audio element from playing while video overlay is open
  useEffect(() => {
    if (!showVideo) return;
    const a = audioSync.audioRef.current;
    if (!a) return;
    const blockPlay = () => { if (!a.paused) a.pause(); };
    a.addEventListener('play', blockPlay);
    if (!a.paused) a.pause();
    return () => a.removeEventListener('play', blockPlay);
  }, [showVideo, audioSync.audioRef]);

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

            // processing / processing_subs status: keep waiting while the import is still working
            if (importStatus === 'processing' || importStatus === 'processing_subs') {
              // For processing_subs, subtitle/parsing is fast — just keep polling
              if (importStatus === 'processing_subs') {
                setContent(normalized);
                setIsLoadingContent(false);
                pollCount = 0;
                pollTimer = setTimeout(loadContent, 2000);
                return;
              }

              // processing status: check if there's a running transcription on the server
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
  const renderedParagraphs = useMemo(
    () => activePage ? getRenderableParagraphs(activePage.text) : [],
    [activePage],
  );
  const activeBookmark = activePage
    ? bookmarks.find((bookmark) => bookmark.pageNumber === activePage.pageNumber) ?? null
    : null;
  const pageNotes = activePage ? savedNotes.filter(n => n.pageNumber === activePage.pageNumber) : [];

  const paragraphNoteSegments = useMemo(() => {
    if (pageNotes.length === 0) return null;
    const map = new Map<number, { text: string; notes: ReadingNote[] }[]>();
    for (let idx = 0; idx < renderedParagraphs.length; idx++) {
      const paragraph = renderedParagraphs[idx];
      const normParagraph = paragraph.normalize('NFC');
      const paraNotes = pageNotes.filter(n => n.quotedText && normParagraph.includes(n.quotedText.normalize('NFC')));
      if (paraNotes.length === 0) continue;
      const boundaries = new Set<number>([0, paragraph.length]);
      const noteSpans: { start: number; end: number; notes: ReadingNote[] }[] = [];
      for (const n of paraNotes) {
        const qt = n.quotedText!.normalize('NFC');
        let searchFrom = 0;
        while (true) {
          const found = normParagraph.indexOf(qt, searchFrom);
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

  const editInitialHtml = useMemo(() => {
    if (editInitialHtmlRef.current) return editInitialHtmlRef.current;
    if (!editInitialTextRef.current) return '';
    return getRenderableParagraphs(editInitialTextRef.current)
      .map((p) => `<p class="mb-8 last:mb-0">${escapeHtml(p)}</p>`)
      .join('\n');
  }, [editSession]);

  const canToggleSidebar = tocEntries.length > 0 || bookmarks.length > 0 || sidebarTab === 'bookmarks';
  const shouldShowSidebar = isSidebarOpen && (tocEntries.length > 0 || bookmarks.length > 0 || sidebarTab === 'bookmarks');

  const tocHasTimeData = tocEntries.some(e => e.startMs != null);

  // Time-based TOC entry (audio books only — depends on audioSync.currentTimeMs)
  const currentTocEntryTime = useMemo<ReaderTocEntry | null>(() => {
    if (!activePage || tocEntries.length === 0 || !isAudioBook || !tocHasTimeData) return null;

    const findInTree = (entries: ReaderTocEntry[]): ReaderTocEntry | null => {
      for (const entry of entries) {
        if (entry.children && entry.children.length > 0) {
          const childMatch = findInTree(entry.children);
          if (childMatch) return childMatch;
        }
        if (entry.startMs != null && entry.endMs != null &&
            audioSync.currentTimeMs >= entry.startMs && audioSync.currentTimeMs < entry.endMs) {
          return entry;
        }
      }
      return null;
    };
    const timeMatch = findInTree(tocEntries);
    if (timeMatch) return timeMatch;

    const findLastBefore = (entries: ReaderTocEntry[]): ReaderTocEntry | null => {
      let best: ReaderTocEntry | null = null;
      for (const entry of entries) {
        if (entry.children && entry.children.length > 0) {
          const childBest = findLastBefore(entry.children);
          if (childBest && (!best || (childBest.startMs ?? 0) > (best.startMs ?? 0))) {
            best = childBest;
          }
        }
        if (entry.startMs != null && entry.startMs <= audioSync.currentTimeMs) {
          if (!best || (entry.startMs ?? 0) > (best.startMs ?? 0)) {
            best = entry;
          }
        }
      }
      return best;
    };
    return findLastBefore(tocEntries);
  }, [activePage, tocEntries, isAudioBook, tocHasTimeData, audioSync.currentTimeMs]);

  // Page-based TOC entry (EPUB/PDF — does NOT depend on audio time)
  const currentTocEntryPage = useMemo<ReaderTocEntry | null>(() => {
    if (!activePage || tocEntries.length === 0 || (isAudioBook && tocHasTimeData)) return null;

    let currentEntry = tocEntries[0];
    const findInFlatTree = (entries: ReaderTocEntry[]) => {
      for (const entry of entries) {
        if (entry.pageNumber <= activePage.pageNumber) {
          currentEntry = entry;
        }
        if (entry.children) findInFlatTree(entry.children);
      }
    };
    findInFlatTree(tocEntries);
    return currentEntry;
  }, [activePage, tocEntries, isAudioBook, tocHasTimeData]);

  const currentTocEntry = currentTocEntryTime ?? currentTocEntryPage;

  // Clear click popup on page change
  useEffect(() => { setVocabClick(null); setSentenceClick(null); setNoteClick(null); }, [pageIndex]);
  // Clear click popup when selection popup opens
  useEffect(() => { if (selection) { setVocabClick(null); setSentenceClick(null); setNoteClick(null); } }, [selection]);

  useEffect(() => {
    return () => {
      if (jumpHighlightTimerRef.current) clearTimeout(jumpHighlightTimerRef.current);
    };
  }, []);

  // Auto-expand the chapter containing current playback position
  useEffect(() => {
    if (!isAudioBook || !tocHasTimeData || tocEntries.length === 0) return;
    const findAncestors = (entries: ReaderTocEntry[], path: string[]): string[] | null => {
      for (const entry of entries) {
        if (entry.startMs != null && entry.endMs != null &&
            audioSync.currentTimeMs >= entry.startMs && audioSync.currentTimeMs < entry.endMs) {
          return path;
        }
        if (entry.children && entry.children.length > 0) {
          const result = findAncestors(entry.children, [...path, entry.id]);
          if (result) return result;
        }
      }
      return null;
    };
    const ancestors = findAncestors(tocEntries, []);
    if (ancestors) {
      setExpandedChapterIds((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const id of ancestors) {
          if (!next.has(id)) { next.add(id); changed = true; }
        }
        return changed ? next : prev;
      });
    }
  }, [audioSync.currentTimeMs, isAudioBook, tocHasTimeData, tocEntries]);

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

  const togglePlayback = useCallback(() => {
    if (showVideo && videoElementRef.current) {
      const v = videoElementRef.current;
      if (v.paused) v.play().catch(() => {}); else v.pause();
    } else {
      audioSync.togglePlayPause();
    }
  }, [showVideo, audioSync]);

  const updateProgress = useCallback((nextIndex: number) => {
    if (!content) {
      return;
    }

    const clampedIndex = Math.min(Math.max(nextIndex, 0), content.pages.length - 1);

    // Prevent auto-advance from fighting manual backward navigation in audio books.
    // When the user navigates to a page whose audio content has already passed,
    // mark it so the auto-advance effect won't immediately jump forward again.
    if (clampedIndex < pageIndexRef.current && clampedIndex < content.pages.length - 1) {
      autoAdvanceRef.current = clampedIndex + 1;
    }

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
      else if (e.key === ' ' && isAudioBook) {
        e.preventDefault();
        togglePlayback();
      }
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

  // Apply DOM-based highlights for rich HTML pages (page / vocab / sentence data changes).
  // Does NOT rebuild on sentenceSelection changes — that is handled by a separate
  // lightweight effect so text selection survives.
  const handleHtmlWordClick = useCallback((entry: VocabEntry, rect: DOMRect) => {
    setVocabClick({ entry, panelTop: rect.bottom + 4, panelLeft: rect.left });
    setSentenceClick(null);
    setNoteClick(null);
  }, []);

  const handleHtmlSentenceClick = useCallback((entry: TranslatedSentence, rect: DOMRect) => {
    setSentenceClick({ entry, top: rect.bottom + 4, left: rect.left });
    setVocabClick(null);
    setNoteClick(null);
  }, []);

  const handleHtmlNoteClick = useCallback((notes: ReadingNote[], element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    setNoteClick({ notes, top: rect.bottom + 4, left: rect.left });
    setVocabClick(null);
    setSentenceClick(null);
  }, []);

  useEffect(() => {
    const article = articleRef.current;
    if (!article || !activePage?.html) return;

    // innerHTML is set by React via dangerouslySetInnerHTML — only need highlights.
    const raf = requestAnimationFrame(() => {
      applyHtmlHighlights(
        article,
        vocabHighlightMap,
        highlightRegex,
        sentenceHighlightMap,
        savedNotes,
        null, // pending-sentence is handled by the lightweight effect below
        handleHtmlWordClick,
        handleHtmlSentenceClick,
        handleHtmlNoteClick,
      );
    });

    return () => cancelAnimationFrame(raf);
  }, [activePage, vocabHighlightMap, highlightRegex, sentenceHighlightMap, savedNotes, handleHtmlWordClick, handleHtmlSentenceClick, handleHtmlNoteClick]);

  // Lightweight: only toggles pending-sentence highlight without rebuilding DOM.
  // Uses a ref so the effect body can read the latest sentenceSelection synchronously
  // without including it in the dependency array.
  const sentenceSelectionRef = useRef(sentenceSelection);
  sentenceSelectionRef.current = sentenceSelection;

  const prevPendingRef = useRef<string | null>(null);

  useEffect(() => {
    const article = articleRef.current;
    if (!article || !activePage?.html) return;

    const pending = sentenceSelectionRef.current;
    const pendingKey = pending?.pageNumber === activePage.pageNumber ? (pending.text || null) : null;

    const cleanPendingAndApply = (el: HTMLElement) => {
      el.querySelectorAll('.sentence-selection-pending').forEach((span) => {
        const p = span.parentNode;
        if (p) p.replaceChild(document.createTextNode(span.textContent || ''), span);
      });
      el.normalize();

      if (pendingKey) {
        applyHtmlHighlights(
          el,
          new Map(), null, new Map(), [],
          pendingKey,
          undefined, undefined, undefined,
        );
      }
    };

    // If the user has an active text selection, do NOT modify the DOM —
    // splitting / replacing text nodes would invalidate browser selection
    // ranges and make Ctrl+C a no-op.  Defer the pending-sentence highlight
    // until the selection is cleared.
    const domSelection = window.getSelection();
    if (domSelection && !domSelection.isCollapsed) {
      if (pendingKey === prevPendingRef.current) return;
      prevPendingRef.current = pendingKey;
      let applied = false;
      const onSelectionChange = () => {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        document.removeEventListener('selectionchange', onSelectionChange);
        if (applied) return;
        applied = true;

        const el = articleRef.current;
        if (el) cleanPendingAndApply(el);
      };
      document.addEventListener('selectionchange', onSelectionChange);
      return () => document.removeEventListener('selectionchange', onSelectionChange);
    }

    // No active selection — apply immediately.
    if (pendingKey !== prevPendingRef.current) {
      prevPendingRef.current = pendingKey;
      cleanPendingAndApply(article);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sentenceSelection, activePage]);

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

  const toggleEditing = () => {
    if (isEditing) {
      setIsEditing(false);
      return;
    }

    setEditSession((s) => s + 1);
    editInitialTextRef.current = activePage?.text ?? '';
    editInitialHtmlRef.current = activePage?.html ?? '';
    setIsEditing(true);
  };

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
    const normTargetText = (target.textContent ?? '').normalize('NFC');
    const notes = pageNotes.filter(n => {
      if (!n.quotedText) return false;
      const normQuoted = n.quotedText.normalize('NFC');
      return normTargetText.includes(normQuoted) || normQuoted.includes(normTargetText);
    });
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

  // Constrain right-side panels so they never exceed the reader card height.
  const constrainToReader = (panelTop: number): number | undefined => {
    const cardBottom = readerCardRef.current?.getBoundingClientRect().bottom;
    if (!cardBottom) return undefined;
    return Math.max(cardBottom - panelTop - 16, 200);
  };

  if (isLoadingContent) {
    return (
      <div className="bg-surface border border-border rounded-3xl min-h-[420px] shadow-sm flex items-center justify-center">
        <div className="flex flex-col items-center gap-3 text-text-secondary">
          <Loader2 size={24} className="animate-spin text-accent" />
          <p className="text-xs font-bold uppercase tracking-[0.2em]">{t('reader.loadingBook')}</p>
        </div>
      </div>
    );
  }

  if (contentError || (!content && !isLoadingContent)) {
    const isAudioError = isAudioBook && (contentError || bookImportStatus === 'failed');

    return (
      <div className="bg-surface border border-border rounded-3xl min-h-[420px] shadow-sm flex items-center justify-center p-8 text-center">
        <div className="space-y-3 max-w-md">
          <p className="text-sm font-bold text-text-primary">{t('reader.unableToOpen')}</p>
          <p className="text-xs text-text-secondary leading-relaxed">
            {contentError || book.importError || t('reader.noReadableContent')}
          </p>
          {isAudioError && (
            <button
              onClick={() => { setTranscribeAction('retry'); setShowRetranscribeConfirm(true); }}
              className="mt-2 px-4 py-2 bg-accent text-white rounded-full text-xs font-bold hover:bg-opacity-90 transition-all"
            >
              {t('reader.retryTranscription')}
            </button>
          )}
        </div>
      </div>
    );
  }

  const isAudioProcessing = isAudioBook && content && content.pages.length === 0 && !contentError && isTranscribing;
  const isAudioDownloading = isAudioBook && content && content.pages.length === 0 && !contentError && !isTranscribing && bookImportStatus === 'processing';
  const isAudioProcessingSubs = isAudioBook && content && content.pages.length === 0 && !contentError && !isTranscribing && bookImportStatus === 'processing_subs';
  const isAudioWaiting = isAudioBook && content && content.pages.length === 0 && !contentError && !isTranscribing && bookImportStatus === 'ready';

  return (
    <div ref={readerShellRef} className="relative lg:h-full">
      <div ref={readerCardRef} className="bg-surface border-border rounded-3xl overflow-hidden min-h-[520px] flex flex-col shadow-sm border lg:h-full">
        <div className="px-6 py-5 border-b border-bg bg-bg/30 flex flex-col gap-5 md:px-8 lg:px-10">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.2em] text-text-muted">
                <span>{book.contentType === 'PDF' ? t('reader.pdfReader') : `${book.contentType} Reader`}</span>
                {activePage && (
                  <>
                    <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                    <span>{activePage.label}</span>
                  </>
                )}
                {content?.sourceUrl && (
                  <>
                    <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                    <a
                      href={content.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-accent hover:underline normal-case tracking-normal"
                      title={content.sourceUrl}
                    >
                      <ExternalLink size={12} />
                      <span>{t('reader.viewOriginal')}</span>
                    </a>
                  </>
                )}
              </div>
              {bookmarkSyncError ? (
                <p className="text-[11px] text-red-500 mt-2">{bookmarkSyncError}</p>
              ) : null}
              {chapterAnalysisError ? (
                <p className="text-[11px] text-red-500 mt-2">{chapterAnalysisError}</p>
              ) : null}
            </div>
            <div className="flex items-center gap-0.5 flex-shrink-0">
              <button
                onClick={() => setFontSizeLevel((l) => Math.max(l - 1, -2))}
                disabled={fontSizeLevel <= -2}
                className="w-6 h-6 rounded-full border border-border flex items-center justify-center text-text-secondary hover:bg-bg transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                aria-label="Decrease font size"
              >
                <span className="text-xs font-medium leading-none">−</span>
              </button>
              <button
                onClick={() => setFontSizeLevel((l) => Math.min(l + 1, 4))}
                disabled={fontSizeLevel >= 4}
                className="w-6 h-6 rounded-full border border-border flex items-center justify-center text-text-secondary hover:bg-bg transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                aria-label="Increase font size"
              >
                <span className="text-xs font-medium leading-none">+</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isAudioBook ? (
              <>
                {audioSync.isLoaded && (
                  <>
                    <button
                      onClick={togglePlayback}
                      className="w-7 h-7 flex items-center justify-center rounded-full bg-accent text-white hover:bg-opacity-90 active:scale-95 transition-all flex-shrink-0"
                      title={(showVideo ? videoIsPlaying : audioSync.isPlaying) ? t('reader.pause') : t('reader.play')}
                    >
                      {(showVideo ? videoIsPlaying : audioSync.isPlaying) ? <Pause size={12} /> : <Play size={12} className="ml-0.5" />}
                    </button>
                    <span className="text-[10px] text-text-secondary font-mono tabular-nums flex-shrink-0 whitespace-nowrap">
                      {formatTime(showVideo ? videoTimeMs : audioSync.currentTimeMs)}/{formatTime(audioSync.durationMs)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={audioSync.durationMs || 1}
                      value={showVideo ? videoTimeMs : audioSync.currentTimeMs}
                      onChange={(e) => {
                        const ms = Number(e.target.value);
                        if (showVideo && videoElementRef.current) {
                          videoElementRef.current.currentTime = ms / 1000;
                          setVideoTimeMs(ms);
                        }
                        audioSync.seek(ms);
                      }}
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
                    {videoUrl && (
                      <button
                        onClick={() => setShowVideo(!showVideo)}
                        className={`w-7 h-7 rounded-full border flex items-center justify-center transition-colors flex-shrink-0 ${showVideo ? 'bg-accent text-white border-accent' : 'border-border text-text-secondary hover:bg-bg'}`}
                        aria-label={showVideo ? 'Hide video' : 'Show video'}
                        title={showVideo ? 'Hide video' : 'Show video'}
                      >
                        <Video size={12} />
                      </button>
                    )}
                    {canToggleSidebar && (
                      <button
                        onClick={togglePrimarySidebar}
                        className={`w-7 h-7 rounded-full border border-border flex items-center justify-center transition-colors flex-shrink-0 ${isSidebarOpen ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg'}`}
                        aria-label={isSidebarOpen ? t('reader.hideSidebar') : t('reader.showSidebar')}
                      >
                        {isSidebarOpen ? <ChevronLeft size={12} /> : <ChevronRight size={12} />}
                      </button>
                    )}
                    <button
                      onClick={toggleCurrentPageBookmark}
                      className={`w-7 h-7 rounded-full border border-border flex items-center justify-center transition-colors flex-shrink-0 ${activeBookmark ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg'}`}
                      aria-label={activeBookmark ? t('reader.removeBookmark') : t('reader.addBookmark')}
                    >
                      <Bookmark size={12} fill={activeBookmark ? 'currentColor' : 'none'} />
                    </button>
                    <button
                      onClick={toggleEditing}
                      className={`w-6 h-6 rounded-full border border-border flex items-center justify-center text-[9px] font-bold flex-shrink-0 ${isEditing ? 'bg-amber-500 text-white border-amber-500' : 'text-text-secondary hover:bg-bg'}`}
                      aria-label={isEditing ? t('reader.exitEdit') : t('reader.editPage')}
                      title={isEditing ? t('reader.exitEdit') : t('reader.edit')}
                    >
                      {isEditing ? '✕' : '✎'}
                    </button>
                    <button
                      onClick={() => srtInputRef.current?.click()}
                      disabled={isImportingSrt}
                      className="w-6 h-6 rounded-full border border-border flex items-center justify-center text-text-secondary hover:bg-bg transition-colors disabled:opacity-50 flex-shrink-0"
                      aria-label={t('reader.importSrt')}
                      title={t('reader.importSrtShort')}
                    >
                      <span className="text-[7px] font-bold">SRT</span>
                    </button>
                    <button
                      onClick={() => { setRetranscribeLang(book.language); setTranscribeAction('retry'); setShowRetranscribeConfirm(true); }}
                      className="w-6 h-6 rounded-full border border-border flex items-center justify-center text-text-secondary hover:bg-bg transition-colors flex-shrink-0"
                      aria-label={t('reader.retranscribe')}
                      title={t('reader.retranscribeShort')}
                    >
                      <span className="text-[7px] font-bold">T</span>
                    </button>
                    {totalPages > 0 && (
                      <button
                        onClick={() => setShowChapterAnalyzeConfirm(true)}
                        disabled={isAnalyzingChapters}
                        className={`w-6 h-6 rounded-full border flex items-center justify-center transition-colors disabled:opacity-50 flex-shrink-0 ${(tocEntries.length > 0 && tocEntries.some(e => e.startMs != null)) ? 'bg-accent text-white border-accent' : 'border-border text-text-secondary hover:bg-bg'}`}
                        aria-label={tocEntries.length > 0 && tocEntries.some(e => e.startMs != null) ? t('reader.reanalyzeChapters') : t('reader.generateChapters')}
                        title={tocEntries.length > 0 && tocEntries.some(e => e.startMs != null) ? t('reader.reanalyzeChapters') : t('reader.generateChapters')}
                      >
                        {isAnalyzingChapters ? (
                          <Loader2 size={10} className="animate-spin" />
                        ) : (
                          <span className="text-[7px] font-bold">Ch</span>
                        )}
                      </button>
                    )}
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
                  aria-label={t('reader.readingProgress')}
                />
                {canToggleSidebar && (
                  <button
                    onClick={togglePrimarySidebar}
                    className={`w-8 h-8 rounded-full border border-border flex items-center justify-center transition-colors ${isSidebarOpen ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg'}`}
                    aria-label={isSidebarOpen ? t('reader.hideSidebar') : t('reader.showSidebar')}
                  >
                    {isSidebarOpen ? <ChevronLeft size={13} /> : <ChevronRight size={13} />}
                  </button>
                )}
                <button
                  onClick={toggleCurrentPageBookmark}
                  className={`w-8 h-8 rounded-full border border-border flex items-center justify-center transition-colors ${activeBookmark ? 'bg-accent text-white' : 'text-text-secondary hover:bg-bg'}`}
                  aria-label={activeBookmark ? t('reader.removeBookmark') : t('reader.addBookmark')}
                >
                  <Bookmark size={13} fill={activeBookmark ? 'currentColor' : 'none'} />
                </button>
                <button
                  onClick={toggleEditing}
                  className={`w-8 h-8 rounded-full border border-border flex items-center justify-center text-[11px] font-bold transition-colors ${isEditing ? 'bg-amber-500 text-white border-amber-500' : 'text-text-secondary hover:bg-bg'}`}
                  aria-label={isEditing ? t('reader.exitEdit') : t('reader.editPage')}
                  title={isEditing ? t('reader.exitEdit') : t('reader.edit')}
                >
                  {isEditing ? '✕' : '✎'}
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
          {shouldShowSidebar && (
            <div
              className="hidden lg:block absolute inset-0 z-10"
              onClick={() => setIsSidebarOpen(false)}
            />
          )}
          {shouldShowSidebar ? (
            <aside className="w-full border-b border-bg bg-[var(--color-reader-sidebar)] lg:absolute lg:inset-y-0 lg:left-0 lg:z-20 lg:w-[18rem] xl:w-[20rem] lg:border-b-0 lg:border-r lg:backdrop-blur-sm lg:shadow-xl">
              <div className="flex items-center justify-between gap-3 px-4 py-4 border-b border-bg/80">
                <div className="inline-flex rounded-full bg-surface p-1 border border-border shadow-sm">
                  <button
                    onClick={() => tocEntries.length > 0 && setSidebarTab('toc')}
                    disabled={tocEntries.length === 0}
                    className={`px-3 py-1.5 rounded-full text-[11px] font-bold transition-colors ${sidebarTab === 'toc' ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary'} ${tocEntries.length === 0 ? 'opacity-40 cursor-not-allowed' : ''}`}
                  >
                    {t('reader.outline')}
                  </button>
                  <button
                    onClick={() => setSidebarTab('bookmarks')}
                    className={`px-3 py-1.5 rounded-full text-[11px] font-bold transition-colors ${sidebarTab === 'bookmarks' ? 'bg-accent text-white' : 'text-text-secondary hover:text-text-primary'}`}
                  >
                    {t('reader.bookmarks')}
                  </button>
                </div>

                <button
                  onClick={() => setIsSidebarOpen(false)}
                  className="hidden lg:flex w-8 h-8 rounded-full border border-border text-text-secondary hover:text-text-primary hover:bg-surface transition-colors items-center justify-center"
                  aria-label={t('reader.hideReaderSidebar')}
                >
                  <ChevronLeft size={14} />
                </button>
              </div>

              <div className="px-2 py-3 max-h-[18rem] overflow-y-auto lg:max-h-none lg:h-full lg:overflow-y-auto">
                {sidebarTab === 'toc' ? (
                  tocEntries.length > 0 ? (
                    <TocTree
                      entries={tocEntries}
                      depth={0}
                      activeEntryId={currentTocEntry?.id ?? ''}
                      expandedIds={expandedChapterIds}
                      onToggle={(id) => {
                        setExpandedChapterIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(id)) next.delete(id); else next.add(id);
                          return next;
                        });
                      }}
                      onSelect={(entry) => {
                        if (isAudioBook && entry.startMs != null) {
                          audioSync.seek(entry.startMs);
                        } else {
                          updateProgress(entry.pageNumber - 1);
                        }
                      }}
                      isAudioBook={isAudioBook && tocHasTimeData}
                    />
                  ) : isAudioBook && totalPages > 0 ? (
                    <div className="px-4 py-10 text-center space-y-3">
                      <p className="text-xs font-medium text-text-muted">{t('reader.noChaptersYet')}</p>
                    </div>
                  ) : (
                    <div className="px-4 py-10 text-center">
                      <p className="text-xs font-medium text-text-muted">{t('reader.noToc')}</p>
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
                            <p className="text-[10px] uppercase tracking-[0.16em] text-text-muted mt-1">{t('translib.page')} {bookmark.pageNumber}</p>
                            <p className="text-xs text-text-secondary mt-2 leading-5">{bookmark.preview || t('reader.jumpBack')}</p>
                          </button>
                          <button
                            onClick={() => removeBookmark(bookmark.pageNumber)}
                            className="w-8 h-8 rounded-full text-text-muted hover:text-red-500 hover:bg-red-500/10 transition-colors flex items-center justify-center"
                            aria-label={t('reader.removeBookmarkFor', {page: bookmark.pageNumber})}
                            title={t('reader.removeBookmarkFor', {page: bookmark.pageNumber})}
                          >
                            <X size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="px-4 py-10 text-center">
                    <p className="text-xs font-medium text-text-muted">{t('reader.useBookmarkHint')}</p>
                  </div>
                )}
              </div>
            </aside>
          ) : null}

          <div className="flex-1 overflow-y-auto px-6 py-8 md:px-10 md:py-10 lg:px-14 lg:py-12">
            {isAudioProcessing ? (
              <div className="flex items-center justify-center min-h-[320px]">
                <div className="flex flex-col items-center gap-4 w-72">
                  <Loader2 size={24} className="animate-spin text-accent" />
                  <p className="text-xs font-bold uppercase tracking-[0.2em] text-text-secondary">{t('reader.transcribing')}</p>
                  {transcriptionProgress ? (
                    <>
                      <div className="w-full bg-border rounded-full h-2 overflow-hidden">
                        <div
                          className="h-full bg-accent rounded-full transition-all duration-500 ease-out"
                          style={{ width: `${Math.max(Math.round(transcriptionProgress.estimatedProgress * 100), 2)}%` }}
                        />
                      </div>
                      <p className="text-[11px] text-text-muted">
                        {transcriptionProgress.wordCount.toLocaleString()} {t('reader.wordsRecognized')}{transcriptionProgress.estimatedProgress > 0 ? ` · ${Math.round(transcriptionProgress.estimatedProgress * 100)}%` : ''}
                      </p>
                    </>
                  ) : (
                    <p className="text-[11px] text-text-muted">{t('reader.mayTakeMinutes')}</p>
                  )}
                </div>
              </div>
            ) : isAudioDownloading ? (
              <div className="flex items-center justify-center min-h-[320px]">
                <div className="flex flex-col items-center gap-5 max-w-sm text-center">
                  <Loader2 size={32} className="text-accent animate-spin" />
                  <p className="text-sm font-bold text-text-primary">{t('reader.downloading')}</p>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    {t('reader.downloadingDesc')}
                  </p>
                </div>
              </div>
            ) : isAudioProcessingSubs ? (
              <div className="flex items-center justify-center min-h-[320px]">
                <div className="flex flex-col items-center gap-5 max-w-sm text-center">
                  <Loader2 size={32} className="text-accent animate-spin" />
                  <p className="text-sm font-bold text-text-primary">{t('reader.processingSubs')}</p>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    {t('reader.processingSubsDesc')}
                  </p>
                </div>
              </div>
            ) : isAudioWaiting ? (
              <div className="flex items-center justify-center min-h-[320px]">
                <div className="flex flex-col items-center gap-5 max-w-sm text-center">
                  <p className="text-sm font-bold text-text-primary">{t('reader.audioReady')}</p>
                  <p className="text-xs text-text-secondary leading-relaxed">
                    {t('reader.audioReadyDesc')}
                  </p>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => { setTranscribeAction('start'); setShowRetranscribeConfirm(true); }}
                      className="px-5 py-2.5 bg-accent text-white rounded-full text-xs font-bold hover:bg-opacity-90 transition-all"
                    >
                      {t('reader.startTranscription')}
                    </button>
                    <button
                      onClick={() => srtInputRef.current?.click()}
                      disabled={isImportingSrt}
                      className="px-5 py-2.5 border border-border text-text-secondary rounded-full text-xs font-bold hover:bg-bg transition-all disabled:opacity-50"
                    >
                      {isImportingSrt ? t('reader.importing') : t('reader.importSrtShort')}
                    </button>
                  </div>
                </div>
              </div>
            ) : activePage ? (
              <>{isEditing ? (
              <div className="max-w-4xl mx-auto space-y-4">
                <article
                  key={`edit-${editSession}`}
                  ref={editArticleRef}
                  contentEditable
                  suppressContentEditableWarning
                  data-page-number={activePage.pageNumber}
                  className="reader-body font-serif text-text-primary outline-none rounded-xl p-2 ring-2 ring-accent/30 focus:ring-accent/50 transition-shadow"
                  style={{ fontSize: `${readerFontSize}rem`, lineHeight: readerLineHeight }}
                  dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(editInitialHtml).normalize('NFC') }}
                />
                {saveError && (
                  <p className="text-xs text-red-500 font-medium px-1">{saveError}</p>
                )}
                <div className="flex items-center gap-3 justify-end">
                  <button
                    onClick={() => { setIsEditing(false); setSaveError(''); }}
                    className="px-5 py-2 rounded-full border border-border text-xs font-bold text-text-secondary hover:bg-bg transition-colors"
                  >
                    {t('reader.cancel')}
                  </button>
                  <button
                    disabled={isSaving}
                    onClick={async () => {
                      setIsSaving(true);
                      setSaveError('');
                      try {
                        const editEl = editArticleRef.current;
                        const newText = editEl?.innerText ?? '';
                        const body: Record<string, unknown> = { text: newText };
                        if (activePage.html) {
                          body.html = editEl?.innerHTML ?? '';
                        }
                        const r = await fetch(`/api/books/${book.id}/pages/${pageIndex}`, {
                          method: 'PUT',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify(body),
                        });
                        if (!r.ok) {
                          const err = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
                          throw new Error(err.error || `Failed to save (${r.status})`);
                        }
                        if (!content) return;
                        const oldPage = content.pages[pageIndex];
                        const syncedPage = { ...oldPage, text: newText };
                        if (typeof body.html === 'string') {
                          syncedPage.html = body.html;
                        }
                        if (oldPage.segments && oldPage.segments.length > 0) {
                          syncedPage.segments = syncSegmentsToText(oldPage.segments, newText);
                        }
                        const newPages = content.pages.map((p, i) =>
                          i === pageIndex ? syncedPage : p,
                        );
                        setContent({ ...content, pages: newPages });
                        setIsEditing(false);
                      } catch (err) {
                        setSaveError(err instanceof Error ? err.message : 'Save failed');
                      } finally { setIsSaving(false); }
                    }}
                    className="px-5 py-2 rounded-full bg-accent text-white text-xs font-bold hover:bg-opacity-90 transition-colors disabled:opacity-50"
                  >
                    {isSaving ? t('reader.saving') : t('reader.save')}
                  </button>
                </div>
              </div>
            ) : activePage?.html ? (
              <article
                ref={articleRef}
                data-page-number={activePage.pageNumber}
                onMouseUp={handleSelection}
                className="reader-body max-w-4xl mx-auto font-serif text-text-primary selection:bg-accent selection:text-white"
                style={{ fontSize: `${readerFontSize}rem`, lineHeight: readerLineHeight }}
                dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(activePage.html).normalize('NFC') }}
              />
            ) : (
              <article
                ref={articleRef}
                data-page-number={activePage.pageNumber}
                onMouseUp={handleSelection}
                className="reader-body max-w-4xl mx-auto font-serif text-text-primary selection:bg-accent selection:text-white"
                style={{ fontSize: `${readerFontSize}rem`, lineHeight: readerLineHeight }}
              >
                {isAudioBook && activePage.words
                  ? renderedParagraphs.reduce((acc, paragraph, index) => {
                      const { elements, consumed } = renderAudioParagraph(
                        paragraph,
                        activePage.words,
                        acc.offset,
                        audioSync.currentTimeMs,
                        (ms: number) => audioSync.seek(ms),
                        { highlightMap: vocabHighlightMap, regex: highlightRegex, sentenceMap: sentenceHighlightMap, sentenceRegex: sentenceHighlightRegex, onWordClick: handleVocabClick, onSentenceClick: handleSentenceClick, noteSegments: paragraphNoteSegments?.get(index), onNoteClick: handleNoteClick, pageSegments: activePage.segments },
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
                                onClickCapture={(e) => {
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
        {noteClick && (() => {
          const noteMaxH = constrainToReader(noteClick.top);
          return (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            className="fixed z-[199] w-[min(22rem,calc(100vw-1.5rem))] bg-surface rounded-2xl shadow-2xl border border-accent/20 p-4 space-y-3 overflow-y-auto"
            style={{
              top: `${noteClick.top}px`,
              left: noteClick.left !== undefined ? `${noteClick.left}px` : undefined,
              right: noteClick.left === undefined ? '1.5rem' : undefined,
              maxHeight: noteMaxH !== undefined ? `${noteMaxH}px` : undefined,
            }}
          >
            {noteClick.notes.map((note, i) => (
              <div key={note.id} className={i > 0 ? 'pt-3 border-t border-border/60' : ''}>
                <p className="text-xs text-text-primary leading-relaxed">{note.reflection}</p>
              </div>
            ))}
          </motion.div>
          );
        })()}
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
            maxPanelHeight={constrainToReader(selection.panelTop)}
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
              🌐 {t('sentence.translate')}
            </button>
            <button
              onClick={() => setSelectionAction('reflect')}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-accent text-white hover:bg-opacity-90 transition-all text-sm font-bold"
            >
              ✎ {t('sentence.reflect')}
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
            maxPanelHeight={sentenceSelection.panelTop !== undefined ? constrainToReader(sentenceSelection.panelTop) : undefined}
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
            maxPanelHeight={sentenceSelection.panelTop !== undefined ? constrainToReader(sentenceSelection.panelTop) : undefined}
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
          maxPanelHeight={constrainToReader(vocabClick.panelTop)}
          onClose={() => setVocabClick(null)}
        />
      )}

      {sentenceClick && !selection && !sentenceSelection && (() => {
        const sentMaxH = constrainToReader(sentenceClick.top);
        return (
        <div
          className="fixed z-[199] w-[min(22rem,calc(100vw-1.5rem))]"
          style={{
            top: `${sentenceClick.top}px`,
            left: sentenceClick.left !== undefined ? `${sentenceClick.left}px` : undefined,
            right: sentenceClick.left === undefined ? '1.5rem' : undefined,
            maxHeight: sentMaxH !== undefined ? `${sentMaxH}px` : undefined,
            overflow: sentMaxH !== undefined ? 'auto' : undefined,
          }}
        >
          <div className="bg-surface rounded-2xl shadow-2xl border border-yellow-300/60 overflow-hidden">
            <div className="px-5 py-3 border-b border-bg bg-bg/60">
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-text-muted">{t('vocab.translationFor', {page: sentenceClick.entry.pageNumber})}</p>
            </div>
            <div className="px-5 py-4">
              <p className="text-sm text-text-primary leading-relaxed">{sentenceClick.entry.translation}</p>
            </div>
          </div>
        </div>
        );
      })()}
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
                    {transcribeAction === 'start' ? t('retranscribe.startTitle') : t('retranscribe.retryTitle')}
                  </p>
                  <p className="text-xs text-text-secondary mt-1 leading-relaxed">
                    {transcribeAction === 'start'
                      ? t('retranscribe.startDesc')
                      : t('retranscribe.retryDesc')}
                  </p>
                  <div className="mt-3 space-y-3">
                    <div>
                      <label className="block text-[10px] font-bold text-text-secondary uppercase tracking-wider mb-1">{t('retranscribe.language')}</label>
                      <select
                        className="w-full px-3 py-2 bg-bg border border-border rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-accent/20"
                        value={retranscribeLang}
                        onChange={(e) => setRetranscribeLang(e.target.value as 'EN' | 'FR' | 'ZH' | 'auto')}
                      >
                        <option value="auto">Auto-detect</option>
                        <option value="EN">{t('lang.en')}</option>
                        <option value="FR">{t('lang.fr')}</option>
                        <option value="ZH">{t('lang.zh')}</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10px] font-bold text-text-secondary uppercase tracking-wider mb-1">{t('retranscribe.engine')}</label>
                      <select
                        className="w-full px-3 py-2 bg-bg border border-border rounded-lg text-xs font-medium focus:outline-none focus:ring-2 focus:ring-accent/20"
                        value={retranscribeBackend}
                        onChange={(e) => setRetranscribeBackend(e.target.value as 'auto' | 'local' | 'azure')}
                      >
                        <option value="auto">{t('retranscribe.auto')}</option>
                        <option value="local">{t('retranscribe.local')}</option>
                        <option value="azure">{t('retranscribe.azure')}</option>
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
                  {t('retranscribe.cancel')}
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
                  {t('retranscribe.transcribe')}
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <AnimatePresence>
        {showChapterAnalyzeConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[200] flex items-center justify-center bg-black/40 backdrop-blur-sm"
            onMouseDown={(e) => { if (e.target === e.currentTarget) setShowChapterAnalyzeConfirm(false); }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 8 }}
              className="bg-surface rounded-2xl shadow-2xl border border-border w-[min(22rem,calc(100vw-2rem))] p-6 space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-text-primary">
                    {tocEntries.length > 0 && tocEntries.some(e => e.startMs != null)
                      ? t('chapter.reanalyze')
                      : t('chapter.generate')}
                  </p>
                  <p className="text-xs text-text-secondary mt-1 leading-relaxed">
                    {tocEntries.length > 0 && tocEntries.some(e => e.startMs != null)
                      ? t('chapter.reanalyzeDesc')
                      : t('chapter.generateDesc')}
                  </p>
                </div>
                <button
                  onClick={() => setShowChapterAnalyzeConfirm(false)}
                  className="w-7 h-7 rounded-full border border-border flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-bg transition-colors flex-shrink-0"
                >
                  <X size={13} />
                </button>
              </div>
              <div className="flex items-center gap-3 justify-end">
                <button
                  onClick={() => setShowChapterAnalyzeConfirm(false)}
                  className="px-4 py-2 rounded-full border border-border text-xs font-bold text-text-secondary hover:bg-bg transition-colors"
                >
                  {t('chapter.cancel')}
                </button>
                <button
                  onClick={async () => {
                    setShowChapterAnalyzeConfirm(false);
                    setIsAnalyzingChapters(true);
                    setChapterAnalysisError('');
                    try {
                      const r = await fetch(`/api/books/${book.id}/analyze-chapters`, { method: 'POST' });
                      if (r.ok) {
                        const data = await r.json() as { chapters: unknown; truncated?: boolean };
                        if (data.truncated) {
                          setChapterAnalysisError('Content was too long and was truncated. Chapter analysis only covers the first portion.');
                        } else {
                          setChapterAnalysisError('');
                        }
                        setRetryCount((c) => c + 1);
                      } else {
                        const err = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
                        setChapterAnalysisError(err.error || 'Chapter analysis failed.');
                      }
                    } catch {
                      setChapterAnalysisError('Network error during chapter analysis.');
                    } finally {
                      setIsAnalyzingChapters(false);
                    }
                  }}
                  className="px-4 py-2 rounded-full bg-accent text-white text-xs font-bold hover:bg-opacity-90 transition-colors"
                >
                  {t('chapter.analyze')}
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
      {showVideo && videoUrl && (
        <VideoOverlay
          videoUrl={videoUrl}
          audioRef={audioSync.audioRef}
          subtitles={activePage?.segments}
          currentTimeMs={showVideo ? videoTimeMs : audioSync.currentTimeMs}
          isPlaying={showVideo ? videoIsPlaying : audioSync.isPlaying}
          onTimeUpdate={(ms) => {
            setVideoTimeMs(ms);
            const a = audioSync.audioRef.current;
            if (a && Math.abs(a.currentTime * 1000 - ms) > 300) {
              a.currentTime = ms / 1000;
            }
          }}
          onPlayStateChange={(playing) => {
            setVideoIsPlaying(playing);
          }}
          onVideoReady={(v) => { videoElementRef.current = v; }}
          onSeek={(ms) => {
            const v = videoElementRef.current;
            if (v) v.currentTime = ms / 1000;
            setVideoTimeMs(ms);
            const a = audioSync.audioRef.current;
            if (a) a.currentTime = ms / 1000;
          }}
          onPlayPause={() => {
            const v = videoElementRef.current;
            if (!v) return;
            if (v.paused) {
              v.play().catch(() => {});
            } else {
              v.pause();
            }
          }}
          onClose={() => {
            setShowVideo(false);
            setVideoIsPlaying(false);
            videoElementRef.current = null;
          }}
        />
      )}
    </div>
  );
}
