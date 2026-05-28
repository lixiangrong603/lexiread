export function sanitizeHighlightTerm(term: string) {
  return term.trim().replace(/\s+/g, ' ');
}

export function buildSentenceHighlightKey(text: string) {
  return sanitizeHighlightTerm(text).toLowerCase();
}

export function normalizeHighlightTerm(term: string) {
  return sanitizeHighlightTerm(term)
    .normalize('NFD')
    .replace(/\p{Diacritic}+/gu, '')
    .toLowerCase();
}
