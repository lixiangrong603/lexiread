import type { ReadingNote, TranslatedSentence, VocabEntry } from '../types';
import { buildSentenceHighlightKey, type SMART_CHAR_MAP as _SMART_CHAR_MAP } from '../components/reader/highlightUtils';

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
  sentenceRegex: RegExp | null,
  sentenceMap: Map<string, TranslatedSentence>,
  notes: ReadingNote[],
): { sentenceRanges: SentenceRange[]; noteRanges: NoteRange[] } {
  const sentenceRanges: SentenceRange[] = [];
  if (sentenceRegex) {
    sentenceRegex.lastIndex = 0;
    for (const match of collapsedText.matchAll(sentenceRegex)) {
      const key = match[0].toLowerCase().normalize('NFC');
      if (sentenceMap.has(key)) {
        sentenceRanges.push({
          start: match.index!,
          end: match.index! + match[0].length,
          sentenceKey: key,
        });
      }
    }
  }

  const noteRanges: NoteRange[] = [];
  const noteGroupMap = new Map<string, NoteRange>();
  for (const note of notes) {
    const quotedText = note.quotedText?.trim();
    if (!quotedText) continue;
    const key = buildSentenceHighlightKey(quotedText);
    if (!key) continue;
    let searchFrom = 0;
    while (searchFrom <= collapsedText.length - key.length) {
      const idx = collapsedText.indexOf(key, searchFrom);
      if (idx === -1) break;
      const rangeKey = `${idx}:${idx + key.length}`;
      const existing = noteGroupMap.get(rangeKey);
      if (existing) {
        if (!existing.notes.some((n) => n.id === note.id)) {
          existing.notes.push(note);
        }
      } else {
        noteGroupMap.set(rangeKey, { start: idx, end: idx + key.length, notes: [note] });
      }
      searchFrom = idx + 1;
    }
  }
  for (const range of noteGroupMap.values()) {
    noteRanges.push(range);
  }
  noteRanges.sort((a, b) => a.start - b.start || a.end - b.end);

  return { sentenceRanges, noteRanges };
}

function findVocabRanges(text: string, vocabRegex: RegExp | null, vocabMap: Map<string, VocabEntry>): VocabRange[] {
  if (!vocabRegex) return [];
  vocabRegex.lastIndex = 0;
  const normText = text.normalize('NFC');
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
  sentenceRegex: RegExp | null,
  notes: ReadingNote[],
  onWordClick?: (entry: VocabEntry, rect: DOMRect) => void,
  onSentenceClick?: (entry: TranslatedSentence, rect: DOMRect) => void,
  onNoteClick?: (notes: ReadingNote[], element: HTMLElement) => void,
) {
  const { refs, text: collapsedText } = buildTextNodeIndex(root);
  if (refs.length === 0) return;

  const { sentenceRanges, noteRanges } = findGlobalRanges(collapsedText, sentenceRegex, sentenceMap, notes);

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

    if (vocabRanges.length === 0 && localSentenceRanges.length === 0 && localNoteRanges.length === 0) continue;

    // Collect all non-zero boundaries
    const boundaries = new Set<number>([0, nodeText.length]);
    for (const r of vocabRanges) { boundaries.add(r.start); boundaries.add(r.end); }
    for (const r of localSentenceRanges) { boundaries.add(r.start); boundaries.add(r.end); }
    for (const r of localNoteRanges) { boundaries.add(r.start); boundaries.add(r.end); }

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

      if (!activeVocab && !activeSentence && activeNotes.length === 0) {
        fragment.appendChild(document.createTextNode(segText));
      } else {
        const wrapper = document.createElement('span');
        wrapper.textContent = segText;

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
          wrapper.addEventListener('click', (e) => {
            e.stopPropagation();
            if (onNoteClick) onNoteClick(nr.notes, wrapper);
          });
        }

        fragment.appendChild(wrapper);
      }
    }

    ref.node.parentNode?.replaceChild(fragment, ref.node);
  }
}
