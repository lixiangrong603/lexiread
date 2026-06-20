import type { VocabEntry } from '../../types';

// Shared character-level smart-quote → ASCII mapping (1:1 replacements)
export const SMART_CHAR_MAP: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '′': "'", // ‘ ’ ‚ ′
  '“': '"', '”': '"', '„': '"', '″': '"', // " " „ ″
  '–': '-', '—': '-', // – —
  ' ': ' ', // non-breaking space
};

const SMART_CHAR_REPLACERS: [RegExp, string][] = [
  [/[‘’‚′]/g, "'"],
  [/[“”„″]/g, '"'],
  [/[–—]/g, '-'],
  [/ /g, ' '],
];

export function normalizeChar(ch: string) {
  return SMART_CHAR_MAP[ch] ?? ch;
}

/** Apply 1:1 smart-character → ASCII replacements so positions stay aligned. */
export function normalizeSmartChars(text: string): string {
  let result = text;
  for (const [re, replacement] of SMART_CHAR_REPLACERS) {
    result = result.replace(re, replacement);
  }
  return result;
}

export function sanitizeHighlightTerm(term: string) {
  let result = term;
  for (const [re, replacement] of SMART_CHAR_REPLACERS) {
    result = result.replace(re, replacement);
  }
  return result.trim().replace(/\s+/g, ' ');
}

export const WORD_TOKEN_RE = /[\p{L}\p{N}''-]+/gu;

export function buildSentenceHighlightKey(text: string) {
  return sanitizeHighlightTerm(text).normalize('NFC').toLowerCase();
}

export function normalizeHighlightTerm(term: string) {
  return sanitizeHighlightTerm(term)
    .normalize('NFD')
    .replace(/\p{Diacritic}+/gu, '')
    .toLowerCase();
}

export function buildHighlightMap(savedVocab: VocabEntry[]): Map<string, VocabEntry> {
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

export function buildHighlightRegex(terms: string[]): RegExp | null {
  if (terms.length === 0) return null;
  const sorted = [...terms].sort((a, b) => b.length - a.length);
  const escaped = sorted.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  try {
    return new RegExp(`(?<![\\p{L}\\p{N}])(${escaped.join('|')})(?![\\p{L}\\p{N}])`, 'giu');
  } catch {
    return null;
  }
}

export function isLikelyWordVariant(candidate: string, base: string) {
  if (!candidate || !base) return false;
  if (candidate === base) return true;
  if (Math.max(candidate.length, base.length) < 4) return false;
  const singularize = (term: string) => term.replace(/[sx]$/u, '');
  return singularize(candidate) === base || candidate === singularize(base);
}

export function extractContextHighlightTerms(entry: VocabEntry) {
  if (!entry.context) return [];
  const baseTerms = [entry.originalWord, entry.matchedTerm, entry.word]
    .filter((term): term is string => Boolean(term && term.trim()))
    .map(normalizeHighlightTerm);
  if (baseTerms.length === 0) return [];
  const extractedTerms = new Set<string>();
  const contextTokens = entry.context.match(WORD_TOKEN_RE) ?? [];
  for (const token of contextTokens) {
    const normalizedToken = normalizeHighlightTerm(token);
    if (!normalizedToken) continue;
    if (baseTerms.some((base) => isLikelyWordVariant(normalizedToken, base))) {
      extractedTerms.add(sanitizeHighlightTerm(token).toLowerCase());
    }
  }
  return [...extractedTerms];
}

export function registerHighlightTerm(map: Map<string, VocabEntry>, term: string | undefined, entry: VocabEntry, overwrite = false) {
  if (!term) return;
  const key = sanitizeHighlightTerm(term).toLowerCase();
  if (!key) return;
  if (overwrite || !map.has(key)) {
    map.set(key, entry);
  }
}
