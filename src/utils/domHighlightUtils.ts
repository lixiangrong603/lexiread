import type { ReadingNote, TranslatedSentence, VocabEntry } from '../types';
import { buildSentenceHighlightKey, normalizeSmartChars } from '../components/reader/highlightUtils';

interface TextNodeRef {
  node: Text;
  start: number;
  end: number;
}

interface VocabRange {
  start: number;
  end: number;
  vocabWord: string;
}

interface SentenceRange {
  start: number;
  end: number;
  sentenceKey: string;
}

interface NoteRange {
  start: number;
  end: number;
  notes: ReadingNote[];
}

interface PendingSentenceRange {
  start: number;
  end: number;
}

function escapeRegex(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildFlexibleWhitespaceRegex(key: string): RegExp | null {
  if (!key) return null;
  const escaped = escapeRegex(key).replace(/\s+/g, '\\s+');
  try {
    return new RegExp(escaped, 'giu');
  } catch {
    return null;
  }
}

function findFlexibleRanges(sourceText: string, key: string): Array<{ start: number; end: number }> {
  const regex = buildFlexibleWhitespaceRegex(key);
  if (!regex) return [];

  const normalizedSource = normalizeSmartChars(sourceText).normalize('NFC').toLowerCase();
  const ranges: Array<{ start: number; end: number }> = [];
  regex.lastIndex = 0;
  for (const match of normalizedSource.matchAll(regex)) {
    if (match.index === undefined) continue;
    ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  return ranges;
}

function buildTextNodeIndex(root: HTMLElement): { refs: TextNodeRef[]; text: string } {
  const refs: TextNodeRef[] = [];
  const parts: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node: Text | null;
  let offset = 0;
  while ((node = walker.nextNode() as Text | null)) {
    const content = node.textContent ?? '';
    if (content.length > 0) {
      refs.push({ node, start: offset, end: offset + content.length });
      parts.push(content);
      offset += content.length;
    }
  }
  return { refs, text: parts.join('') };
}

function findGlobalRanges(
  collapsedText: string,
  sentenceMap: Map<string, TranslatedSentence>,
  notes: ReadingNote[],
  pendingSentenceText: string | null,
): { sentenceRanges: SentenceRange[]; noteRanges: NoteRange[]; pendingSentenceRanges: PendingSentenceRange[] } {
  const sentenceRanges: SentenceRange[] = [];
  for (const sentenceKey of sentenceMap.keys()) {
    for (const range of findFlexibleRanges(collapsedText, sentenceKey)) {
      sentenceRanges.push({
        start: range.start,
        end: range.end,
        sentenceKey,
      });
    }
  }
  sentenceRanges.sort((a, b) => a.start - b.start || b.end - a.end);

  const pendingSentenceRanges: PendingSentenceRange[] = [];
  const pendingSentenceKey = pendingSentenceText ? buildSentenceHighlightKey(pendingSentenceText) : '';
  if (pendingSentenceKey) {
    pendingSentenceRanges.push(...findFlexibleRanges(collapsedText, pendingSentenceKey));
    pendingSentenceRanges.sort((a, b) => a.start - b.start || b.end - a.end);
  }

  const noteRanges: NoteRange[] = [];
  const noteGroupMap = new Map<string, NoteRange>();
  for (const note of notes) {
    const quotedText = note.quotedText?.trim();
    if (!quotedText) continue;
    const key = buildSentenceHighlightKey(quotedText);
    if (!key) continue;
    for (const range of findFlexibleRanges(collapsedText, key)) {
      const rangeKey = `${range.start}:${range.end}`;
      const existing = noteGroupMap.get(rangeKey);
      if (existing) {
        if (!existing.notes.some((n) => n.id === note.id)) {
          existing.notes.push(note);
        }
      } else {
        noteGroupMap.set(rangeKey, { start: range.start, end: range.end, notes: [note] });
      }
    }
  }
  for (const range of noteGroupMap.values()) {
    noteRanges.push(range);
  }
  noteRanges.sort((a, b) => a.start - b.start || b.end - a.end);

  return { sentenceRanges, noteRanges, pendingSentenceRanges };
}

function findVocabRanges(text: string, vocabRegex: RegExp | null, vocabMap: Map<string, VocabEntry>): VocabRange[] {
  if (!vocabRegex) return [];
  vocabRegex.lastIndex = 0;
  // Normalize smart chars so vocab regex (built from sanitised terms) can
  // match DOM text that may contain curly quotes / non-breaking spaces etc.
  const normText = normalizeSmartChars(text).normalize('NFC');
  const ranges: VocabRange[] = [];
  for (const match of normText.matchAll(vocabRegex)) {
    const word = match[0].toLowerCase().normalize('NFC');
    if (vocabMap.has(word)) {
      ranges.push({ start: match.index!, end: match.index! + match[0].length, vocabWord: word });
    }
  }
  return ranges;
}

export function applyHtmlHighlights(
  root: HTMLElement,
  vocabMap: Map<string, VocabEntry>,
  vocabRegex: RegExp | null,
  sentenceMap: Map<string, TranslatedSentence>,
  notes: ReadingNote[],
  pendingSentenceText: string | null,
  onWordClick?: (entry: VocabEntry, rect: DOMRect) => void,
  onSentenceClick?: (entry: TranslatedSentence, rect: DOMRect) => void,
  onNoteClick?: (notes: ReadingNote[], element: HTMLElement) => void,
) {
  const { refs, text: collapsedText } = buildTextNodeIndex(root);
  if (refs.length === 0) return;

  const { sentenceRanges, noteRanges, pendingSentenceRanges } = findGlobalRanges(
    collapsedText,
    sentenceMap,
    notes,
    pendingSentenceText,
  );

  for (const ref of refs) {
    const nodeText = ref.node.textContent ?? '';
    if (!nodeText) continue;

    const vocabRanges = findVocabRanges(nodeText, vocabRegex, vocabMap);

    // Map global sentence/note ranges to local text node positions
    const localSentenceRanges = sentenceRanges
      .filter((r) => r.start < ref.end && r.end > ref.start)
      .map((r) => ({
        start: Math.max(r.start, ref.start) - ref.start,
        end: Math.min(r.end, ref.end) - ref.start,
        sentenceKey: r.sentenceKey,
      }));

    const localNoteRanges = noteRanges
      .filter((r) => r.start < ref.end && r.end > ref.start)
      .map((r) => ({
        start: Math.max(r.start, ref.start) - ref.start,
        end: Math.min(r.end, ref.end) - ref.start,
        notes: r.notes,
      }));

    const localPendingSentenceRanges = pendingSentenceRanges
      .filter((r) => r.start < ref.end && r.end > ref.start)
      .map((r) => ({
        start: Math.max(r.start, ref.start) - ref.start,
        end: Math.min(r.end, ref.end) - ref.start,
      }));

    if (vocabRanges.length === 0 && localSentenceRanges.length === 0 && localNoteRanges.length === 0 && localPendingSentenceRanges.length === 0) continue;

    // Collect all non-zero boundaries
    const boundaries = new Set<number>([0, nodeText.length]);
    for (const r of vocabRanges) { boundaries.add(r.start); boundaries.add(r.end); }
    for (const r of localSentenceRanges) { boundaries.add(r.start); boundaries.add(r.end); }
    for (const r of localNoteRanges) { boundaries.add(r.start); boundaries.add(r.end); }
    for (const r of localPendingSentenceRanges) { boundaries.add(r.start); boundaries.add(r.end); }

    const sorted = [...boundaries].sort((a, b) => a - b);
    const fragment = document.createDocumentFragment();

    for (let i = 0; i < sorted.length - 1; i++) {
      const segStart = sorted[i];
      const segEnd = sorted[i + 1];
      if (segEnd <= segStart) continue;

      const segText = nodeText.slice(segStart, segEnd);
      if (!segText) continue;

      const activeVocab = vocabRanges.find((r) => segStart >= r.start && segEnd <= r.end) ?? null;
      const activeSentence = localSentenceRanges.find((r) => segStart >= r.start && segEnd <= r.end) ?? null;
      const activeNotes = localNoteRanges.filter((r) => r.start < segEnd && r.end > segStart);
      const activePendingSentence = localPendingSentenceRanges.some((r) => r.start < segEnd && r.end > segStart);

      if (!activeVocab && !activeSentence && activeNotes.length === 0 && !activePendingSentence) {
        fragment.appendChild(document.createTextNode(segText));
      } else {
        const wrapper = document.createElement('span');
        wrapper.textContent = segText;

        if (activePendingSentence) {
          wrapper.classList.add('sentence-selection-pending');
        }

        if (activeVocab) {
          wrapper.classList.add('vocab-highlight');
          wrapper.dataset.vocabWord = activeVocab.vocabWord;
          if (onWordClick) {
            wrapper.addEventListener('click', (e) => {
              e.stopPropagation();
              const entry = vocabMap.get(activeVocab.vocabWord);
              if (entry) onWordClick(entry, wrapper.getBoundingClientRect());
            });
          }
        }

        if (activeSentence) {
          wrapper.classList.add('sentence-highlight');
          wrapper.dataset.sentenceText = activeSentence.sentenceKey;
          if (onSentenceClick) {
            wrapper.addEventListener('click', (e) => {
              e.stopPropagation();
              const entry = sentenceMap.get(activeSentence.sentenceKey);
              if (entry) onSentenceClick(entry, wrapper.getBoundingClientRect());
            });
          }
        }

        for (const nr of activeNotes) {
          wrapper.classList.add('reflection-inline');
          const noteHandler = (e: Event) => {
            e.stopPropagation();
            e.stopImmediatePropagation();
            if (onNoteClick) onNoteClick(nr.notes, wrapper);
          };
          wrapper.addEventListener('click', noteHandler, true);
        }

        fragment.appendChild(wrapper);
      }
    }

    ref.node.parentNode?.replaceChild(fragment, ref.node);
  }
}
