import { readFile } from 'fs/promises';
import path from 'path';
import { pathToFileURL } from 'url';
import { EPub } from 'epub2';
import { PDFParse } from 'pdf-parse';
import type { PageSegment, ParsedBookContent, ReaderPage, ReaderTocEntry, WordTimestamp } from '../src/types';
import { buildSegmentsFromWords, type TranscriptionSegment, type TranscriptionWord } from './transcriptionService';

const PAGE_TARGET_LENGTH = 2200;

function normalizeWhitespace(input: string) {
  return input
    .replace(/\r/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeReadableText(input: string) {
  return normalizeWhitespace(input)
    .split(/\n\n+/)
    .map((paragraph) => paragraph.replace(/\n+/g, ' ').replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

function decodeHtmlEntities(input: string) {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function stripHtml(html: string) {
  const withBreaks = html
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|h[1-6]|li)>/gi, '\n\n');

  return normalizeWhitespace(
    decodeHtmlEntities(withBreaks)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  );
}

function chunkLongParagraph(paragraph: string, size: number) {
  const chunks: string[] = [];
  let cursor = 0;

  while (cursor < paragraph.length) {
    chunks.push(paragraph.slice(cursor, cursor + size).trim());
    cursor += size;
  }

  return chunks.filter(Boolean);
}

function splitIntoReadablePages(text: string, prefix: string) {
  const paragraphs = normalizeReadableText(text)
    .split(/\n\n+/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
    .flatMap((paragraph) => paragraph.length > PAGE_TARGET_LENGTH ? chunkLongParagraph(paragraph, PAGE_TARGET_LENGTH) : [paragraph]);

  const pages: ReaderPage[] = [];
  let currentParts: string[] = [];
  let currentLength = 0;
  let offset = 0;

  const pushPage = () => {
    if (currentParts.length === 0) {
      return;
    }

    const textValue = currentParts.join('\n\n');
    const startOffset = offset;
    const endOffset = startOffset + textValue.length;

    pages.push({
      pageNumber: pages.length + 1,
      label: `${prefix} ${pages.length + 1}`,
      text: textValue,
      startOffset,
      endOffset,
    });

    offset = endOffset + 2;
    currentParts = [];
    currentLength = 0;
  };

  for (const paragraph of paragraphs) {
    const nextLength = currentLength === 0 ? paragraph.length : currentLength + paragraph.length + 2;
    if (currentLength > 0 && nextLength > PAGE_TARGET_LENGTH) {
      pushPage();
    }

    currentParts.push(paragraph);
    currentLength = currentLength === 0 ? paragraph.length : currentLength + paragraph.length + 2;
  }

  pushPage();
  return pages;
}

function buildPagedContent(pages: Array<{ label: string; text: string }>) {
  const contentPages: ReaderPage[] = [];
  let offset = 0;

  for (const page of pages) {
    const text = normalizeReadableText(page.text);
    if (!text) {
      continue;
    }

    const startOffset = offset;
    const endOffset = startOffset + text.length;
    contentPages.push({
      pageNumber: contentPages.length + 1,
      label: page.label,
      text,
      startOffset,
      endOffset,
    });
    offset = endOffset + 2;
  }

  return contentPages;
}

function inferTitle(fileName: string) {
  return path.basename(fileName, path.extname(fileName));
}

function normalizeHref(input: string | undefined) {
  return (input || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/#.*$/, '')
    .trim();
}

function buildEpubToc(
  tocEntries: Array<{ id?: string; href?: string; title?: string; level?: number }>,
  chapterPageLookup: Map<string, number>
) {
  const seen = new Set<string>();

  return tocEntries.flatMap((entry, index) => {
    const label = entry.title?.trim();
    if (!label) {
      return [];
    }

    const normalizedHref = normalizeHref(entry.href);
    const candidateKeys = [entry.id?.trim(), normalizedHref].filter(Boolean) as string[];
    const pageNumber = candidateKeys
      .map((candidate) => chapterPageLookup.get(candidate))
      .find((value): value is number => typeof value === 'number' && value > 0);

    if (!pageNumber) {
      return [];
    }

    const level = typeof entry.level === 'number' ? Math.max(entry.level, 0) : 0;
    const dedupeKey = `${pageNumber}:${level}:${label}`;
    if (seen.has(dedupeKey)) {
      return [];
    }

    seen.add(dedupeKey);

    const tocEntry: ReaderTocEntry = {
      id: entry.id?.trim() || normalizedHref || `toc_${index + 1}`,
      label,
      level,
      href: entry.href,
      pageNumber,
    };

    return [tocEntry];
  });
}

export async function parseImportedDocument(options: {
  bookId: string;
  filePath: string;
  fileName: string;
  language: 'EN' | 'FR' | 'ZH' | 'auto';
  contentType: 'PDF' | 'EPUB';
}): Promise<ParsedBookContent> {
  const { bookId, filePath, fileName, language, contentType } = options;

  if (contentType === 'PDF') {
    // Let pdf.js open the file directly to avoid transferring TypedArray buffers.
    const parser = new PDFParse({ url: pathToFileURL(filePath).href });
    try {
      const [info, textResult] = await Promise.all([
        parser.getInfo().catch(() => null),
        parser.getText(),
      ]);
      const pages = buildPagedContent(textResult.pages.map((page) => ({
        label: `Page ${page.num}`,
        text: page.text,
      })));

      if (pages.length === 0) {
        throw new Error('No readable text found in this PDF.');
      }

      return {
        id: bookId,
        title: info?.info?.Title?.trim() || inferTitle(fileName),
        author: info?.info?.Author?.trim() || 'Unknown author',
        language,
        contentType,
        sourceFileName: fileName,
        pages,
        toc: [],
        bookmarks: [],
        extractedAt: new Date().toISOString(),
      };
    } finally {
      await parser.destroy();
    }
  }

  const epub = await EPub.createAsync(filePath);
  const chapterPages: Array<{ label: string; text: string }> = [];
  const chapterPageLookup = new Map<string, number>();

  for (const [index, chapter] of epub.flow.entries()) {
    const chapterHtml = await epub.getChapterAsync(chapter.id);
    const chapterText = stripHtml(chapterHtml);
    if (!chapterText) {
      continue;
    }

    const firstPageNumber = chapterPages.length + 1;
    const chapterLabel = typeof chapter.title === 'string' && chapter.title.trim()
      ? chapter.title.trim()
      : `Chapter ${index + 1}`;
    const normalizedChapterHref = normalizeHref(typeof chapter.href === 'string' ? chapter.href : undefined);

    chapterPageLookup.set(chapter.id, firstPageNumber);
    if (normalizedChapterHref) {
      chapterPageLookup.set(normalizedChapterHref, firstPageNumber);
    }

    const splitPages = splitIntoReadablePages(chapterText, chapterLabel);
    for (const page of splitPages) {
      chapterPages.push({ label: page.label, text: page.text });
    }
  }

  if (chapterPages.length === 0) {
    throw new Error('No readable text found in this EPUB.');
  }

  return {
    id: bookId,
    title: epub.metadata?.title?.trim() || inferTitle(fileName),
    author: epub.metadata?.creator?.trim() || 'Unknown author',
    language,
    contentType,
    sourceFileName: fileName,
    pages: buildPagedContent(chapterPages),
    toc: buildEpubToc(epub.toc as Array<{ id?: string; href?: string; title?: string; level?: number }>, chapterPageLookup),
    bookmarks: [],
    extractedAt: new Date().toISOString(),
  };
}

export function buildPagesFromTranscription(
  words: TranscriptionWord[],
  prefix = 'Segment',
  fullText?: string,
  segments?: TranscriptionSegment[],
): ReaderPage[] {
  const pages: ReaderPage[] = [];
  let currentWords: TranscriptionWord[] = [];
  let currentLength = 0;

  const isWordToken = (token: string) => /[\p{L}\p{N}'-]+/u.test(token);

  const buildPageTexts = (pageWordsList: TranscriptionWord[][], punctuatedText?: string) => {
    if (!punctuatedText?.trim()) {
      return pageWordsList.map((pageWords) => pageWords.map((w) => w.text).join(' '));
    }

    const tokens = punctuatedText.match(/[\p{L}\p{N}'-]+|[^\p{L}\p{N}'-]+/gu) ?? [];
    const pageTexts: string[] = [];
    let tokenIndex = 0;

    for (const pageWords of pageWordsList) {
      if (pageWords.length === 0) {
        pageTexts.push('');
        continue;
      }

      const pageTokens: string[] = [];
      let consumedWords = 0;

      while (tokenIndex < tokens.length && consumedWords < pageWords.length) {
        const token = tokens[tokenIndex++];
        pageTokens.push(token);
        if (isWordToken(token)) {
          consumedWords += 1;
        }
      }

      while (tokenIndex < tokens.length && !isWordToken(tokens[tokenIndex])) {
        pageTokens.push(tokens[tokenIndex++]);
      }

      pageTexts.push(pageTokens.join('').trim());
    }

    if (tokenIndex < tokens.length && pageTexts.length > 0) {
      pageTexts[pageTexts.length - 1] = `${pageTexts[pageTexts.length - 1]}${tokens.slice(tokenIndex).join('')}`.trim();
    }

    return pageTexts;
  };

  const pageWordsList: TranscriptionWord[][] = [];

  for (const word of words) {
    const joinLen = currentLength > 0 ? 1 : 0;
    if (currentLength > 0 && currentLength + joinLen + word.text.length > PAGE_TARGET_LENGTH) {
      pageWordsList.push(currentWords);
      currentWords = [];
      currentLength = 0;
    }
    currentWords.push(word);
    currentLength += (currentLength > 0 ? 1 : 0) + word.text.length;
  }

  if (currentWords.length > 0) {
    pageWordsList.push(currentWords);
  }

  const pageTexts = buildPageTexts(pageWordsList, fullText);

  for (let index = 0; index < pageWordsList.length; index += 1) {
    const pageWords = pageWordsList[index];
    const text = pageTexts[index] ?? pageWords.map((w) => w.text).join(' ');
    const pageFirstMs = pageWords[0].startMs;
    const pageLastMs = pageWords[pageWords.length - 1].endMs;

    // Assign segments that overlap this page's time range.
    // If no segments provided, synthesize from words using pause detection.
    const effectiveSegments = (segments && segments.length > 0)
      ? segments
      : buildSegmentsFromWords(pageWords);
    const pageSegments: PageSegment[] = [];
    for (const seg of effectiveSegments) {
      if (seg.endMs <= pageFirstMs) continue;
      if (seg.startMs >= pageLastMs) break;
      pageSegments.push({ text: seg.text, startMs: seg.startMs, endMs: seg.endMs });
    }

    pages.push({
      pageNumber: pages.length + 1,
      label: `${prefix} ${pages.length + 1}`,
      text,
      startOffset: 0,
      endOffset: text.length,
      words: pageWords.map((w): WordTimestamp => ({
        text: w.text,
        startMs: w.startMs,
        endMs: w.endMs,
      })),
      segments: pageSegments.length > 0 ? pageSegments : undefined,
    });
  }

  return pages;
}
