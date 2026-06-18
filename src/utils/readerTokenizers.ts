import type { JumpTarget, ParsedBookContent, ReadingNote } from '../types';

export function sanitizeSelectedWord(selectedText: string) {
  return selectedText
    .trim()
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
}

export function normalizeContent(parsed: ParsedBookContent): ParsedBookContent {
  return {
    ...parsed,
    toc: parsed.toc ?? [],
    bookmarks: parsed.bookmarks ?? [],
  };
}

export function buildBookmarkPreview(text: string) {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= 120) {
    return compact;
  }
  return `${compact.slice(0, 117).trim()}...`;
}

export function getRenderableParagraphs(text: string) {
  return text
    .split(/\n+/)
    .map((paragraph) => paragraph.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean);
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function arraysEqual(a: ReadingNote[], b: ReadingNote[]) {
  return a.length === b.length && a.every((n, i) => n.id === b[i]?.id);
}
