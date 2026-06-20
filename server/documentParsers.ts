import { readFile } from 'fs/promises';
import path from 'path';
import { pathToFileURL } from 'url';
import { EPub } from 'epub2';
import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import { JSDOM } from 'jsdom';
import { Readability } from '@mozilla/readability';
import sanitizeHtmlLib from 'sanitize-html';
import type { PageSegment, ParsedBookContent, ReaderPage, ReaderTocEntry, WordTimestamp } from '../src/types';
import { buildSegmentsFromWords, type TranscriptionSegment, type TranscriptionWord } from './transcriptionService';

const PAGE_TARGET_LENGTH = 2200;

function normalizeWhitespace(input: string) {
  return input
    .normalize('NFC')
    .replace(/\r/g, '')
    .replace(/ /g, ' ')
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

const HTML_ENTITY_MAP: Record<string, string> = {
  // Basic
  '&nbsp;': ' ',
  '&amp;': '&',
  '&quot;': '"',
  '&apos;': "'",
  '&lt;': '<',
  '&gt;': '>',
  // Curly quotes
  '&rsquo;': '’',
  '&lsquo;': '‘',
  '&rdquo;': '”',
  '&ldquo;': '“',
  '&sbquo;': '‚',
  '&bdquo;': '„',
  // Dashes
  '&mdash;': '—',
  '&ndash;': '–',
  // Punctuation
  '&hellip;': '…',
  '&laquo;': '«',
  '&raquo;': '»',
  '&lsaquo;': '‹',
  '&rsaquo;': '›',
  '&iexcl;': '¡',
  '&iquest;': '¿',
  // Accented lowercase
  '&eacute;': 'é',
  '&egrave;': 'è',
  '&ecirc;': 'ê',
  '&euml;': 'ë',
  '&agrave;': 'à',
  '&acirc;': 'â',
  '&auml;': 'ä',
  '&aring;': 'å',
  '&aelig;': 'æ',
  '&ocirc;': 'ô',
  '&ouml;': 'ö',
  '&oelig;': 'œ',
  '&ugrave;': 'ù',
  '&ucirc;': 'û',
  '&uuml;': 'ü',
  '&ccedil;': 'ç',
  '&iuml;': 'ï',
  '&icirc;': 'î',
  '&igrave;': 'ì',
  '&ntilde;': 'ñ',
  '&otilde;': 'õ',
  '&atilde;': 'ã',
  '&yuml;': 'ÿ',
  '&eth;': 'ð',
  '&thorn;': 'þ',
  '&szlig;': 'ß',
  // Accented uppercase
  '&Eacute;': 'É',
  '&Egrave;': 'È',
  '&Ecirc;': 'Ê',
  '&Euml;': 'Ë',
  '&Agrave;': 'À',
  '&Acirc;': 'Â',
  '&Auml;': 'Ä',
  '&Aring;': 'Å',
  '&AElig;': 'Æ',
  '&Ocirc;': 'Ô',
  '&Ouml;': 'Ö',
  '&OElig;': 'Œ',
  '&Ugrave;': 'Ù',
  '&Ucirc;': 'Û',
  '&Uuml;': 'Ü',
  '&Ccedil;': 'Ç',
  '&Ntilde;': 'Ñ',
  '&ETH;': 'Ð',
  '&THORN;': 'Þ',
  '&Igrave;': 'Ì',
  '&Icirc;': 'Î',
  '&Iuml;': 'Ï',
  // Symbols
  '&copy;': '©',
  '&reg;': '®',
  '&trade;': '™',
  '&euro;': '€',
  '&pound;': '£',
  '&yen;': '¥',
  '&cent;': '¢',
  '&sect;': '§',
  '&deg;': '°',
  '&micro;': 'µ',
  '&para;': '¶',
  '&middot;': '·',
  '&bull;': '•',
  '&dagger;': '†',
  '&Dagger;': '‡',
  '&loz;': '◊',
  // Math
  '&times;': '×',
  '&divide;': '÷',
  '&plusmn;': '±',
  '&frac14;': '¼',
  '&frac12;': '½',
  '&frac34;': '¾',
  '&sup1;': '¹',
  '&sup2;': '²',
  '&sup3;': '³',
  '&ne;': '≠',
  '&le;': '≤',
  '&ge;': '≥',
  // Spacing
  '&ensp;': ' ',
  '&emsp;': ' ',
  '&thinsp;': ' ',
  '&shy;': '­',
  '&zwnj;': '‌',
  '&zwj;': '‍',
  '&lrm;': '‎',
  '&rlm;': '‏',
};

function decodeHtmlEntities(input: string) {
  return input
    .replace(/&[a-zA-Z]+;/g, (match) => HTML_ENTITY_MAP[match] ?? HTML_ENTITY_MAP[match.toLowerCase()] ?? match)
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return cp > 0 ? String.fromCodePoint(cp) : String.fromCharCode(cp);
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return cp > 0 ? String.fromCodePoint(cp) : String.fromCharCode(cp);
    });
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
  return path.basename(fileName, path.extname(fileName)).replace(/_+/g, ' ').trim();
}

function repairMojibake(str: string): string {
  if (!str || !/[^\x00-\x7F]/.test(str)) return str;
  try {
    const buf = Buffer.from(str, 'latin1');
    const decoded = buf.toString('utf8');
    if (decoded !== str && !decoded.includes('�')) {
      return decoded;
    }
  } catch { /* keep original */ }
  return str;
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
  contentType: 'PDF' | 'EPUB' | 'TEXT';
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
        title: repairMojibake(info?.info?.Title?.trim() || inferTitle(fileName)),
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

  if (contentType === 'TEXT') {
    const extension = path.extname(fileName).toLowerCase();
    const buffer = await readFile(filePath);
    const textContent = buffer.toString('utf-8');

    if (extension === '.md') {
      return {
        ...parseMarkdownContent(textContent, fileName, language),
        id: bookId,
      };
    }

    if (extension === '.docx') {
      return {
        ...await parseDocxContent(filePath, fileName, language),
        id: bookId,
      };
    }

    // .txt and other text files
    return {
      ...parseTextContent(textContent, fileName, language),
      id: bookId,
    };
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

// ── HTML utilities ──

const SANITIZE_OPTIONS: sanitizeHtmlLib.IOptions = {
  allowedTags: [
    'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'b', 'strong', 'i', 'em', 'u', 'a', 'br', 'hr',
    'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
    'img', 'table', 'thead', 'tbody', 'tr', 'td', 'th',
    'sub', 'sup', 'span',
  ],
  allowedAttributes: {
    a: ['href', 'title'],
    img: ['src', 'alt', 'width', 'height'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  transformTags: {
    a: (tagName, attribs) => ({
      tagName,
      attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' },
    }),
  },
};

function sanitizeHtml(html: string): string {
  return sanitizeHtmlLib(html, SANITIZE_OPTIONS);
}

const BLOCK_TAGS = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'table', 'hr', 'ul', 'ol', 'section', 'article', 'header', 'footer']);

function splitHtmlIntoPages(
  html: string,
  prefix = 'Page',
  pageSize = PAGE_TARGET_LENGTH,
): Array<{ text: string; html: string; label: string }> {
  const sanitized = sanitizeHtml(html);
  const dom = new JSDOM(`<body>${sanitized}</body>`);
  const body = dom.window.document.body;
  const children = Array.from(body.childNodes);

  const pages: Array<{ text: string; html: string; label: string }> = [];
  let currentNodes: Node[] = [];
  let currentLength = 0;

  const pushPage = () => {
    if (currentNodes.length === 0) return;

    const container = dom.window.document.createElement('div');
    for (const node of currentNodes) {
      container.appendChild(node.cloneNode(true));
    }

    const pageHtml = container.innerHTML;
    const pageText = stripHtml(pageHtml);

    if (pageText.trim()) {
      pages.push({
        text: pageText,
        html: pageHtml,
        label: `${prefix} ${pages.length + 1}`,
      });
    }

    currentNodes = [];
    currentLength = 0;
  };

  for (const node of children) {
    const isBlock = node.nodeType === 1 && BLOCK_TAGS.has((node as Element).tagName.toLowerCase());
    const isBr = node.nodeType === 1 && (node as Element).tagName.toLowerCase() === 'br';

    if (!isBlock && !isBr && node.nodeType !== 3) {
      currentNodes.push(node);
      currentLength += node.textContent?.length ?? 0;
      continue;
    }

    const nodeLen = node.textContent?.length ?? 0;
    const nextLength = currentLength > 0 ? currentLength + nodeLen : nodeLen;

    if (currentLength > 0 && nextLength > pageSize) {
      pushPage();
    }

    currentNodes.push(node);
    currentLength = currentLength > 0 ? currentLength + nodeLen : nodeLen;
  }

  pushPage();
  return pages;
}

function closeListTag(tag: string | null): string {
  return tag === 'ul' ? '</ul>' : tag === 'ol' ? '</ol>' : '';
}

function markdownToHtml(md: string): string {
  let html = md;

  // Fenced code blocks
  html = html.replace(/```\w*\n([\s\S]*?)```/g, (_, code) => {
    return `<pre><code>${code.trim()}</code></pre>`;
  });

  const lines = html.split('\n');
  const resultLines: string[] = [];
  let listTag: string | null = null;

  for (const line of lines) {
    // Headings
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      if (listTag) { resultLines.push(closeListTag(listTag)); listTag = null; }
      const level = headingMatch[1].length;
      resultLines.push(`<h${level}>${headingMatch[2]}</h${level}>`);
      continue;
    }

    // Horizontal rules
    if (/^[-*_]{3,}\s*$/.test(line.trim())) {
      if (listTag) { resultLines.push(closeListTag(listTag)); listTag = null; }
      resultLines.push('<hr>');
      continue;
    }

    // Blockquotes
    const blockquoteMatch = line.match(/^>\s?(.*)$/);
    if (blockquoteMatch) {
      if (listTag) { resultLines.push(closeListTag(listTag)); listTag = null; }
      resultLines.push(`<blockquote><p>${blockquoteMatch[1]}</p></blockquote>`);
      continue;
    }

    // Unordered list
    const ulMatch = line.match(/^(\s*)[-*+]\s+(.+)$/);
    if (ulMatch) {
      if (listTag !== 'ul') {
        if (listTag) resultLines.push(closeListTag(listTag));
        resultLines.push('<ul>');
        listTag = 'ul';
      }
      resultLines.push(`<li>${ulMatch[2]}</li>`);
      continue;
    }

    // Ordered list
    const olMatch = line.match(/^(\s*)\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listTag !== 'ol') {
        if (listTag) resultLines.push(closeListTag(listTag));
        resultLines.push('<ol>');
        listTag = 'ol';
      }
      resultLines.push(`<li>${olMatch[2]}</li>`);
      continue;
    }

    if (listTag) { resultLines.push(closeListTag(listTag)); listTag = null; }

    if (!line.trim()) {
      resultLines.push('');
      continue;
    }

    resultLines.push(line);
  }

  if (listTag) { resultLines.push(closeListTag(listTag)); }

  html = resultLines.join('\n');

  // Wrap non-tag text in <p>
  html = html.replace(/(?:^|\n\n+)(?!(?:<[^>]+>|\s*$))([^<]+?)(?=(?:\n\n+|$))/g, (_, text) => {
    return `\n\n<p>${text.trim()}</p>`;
  });

  // Wrap remaining inline text at boundaries
  html = html.replace(/^(?!(?:<[^>]+>|\s*$))(.+)$/gm, (_, text) => {
    if (text.trim()) return `<p>${text.trim()}</p>`;
    return text;
  });

  // Inline formatting
  html = html
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/_([^_]+)_/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>')
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1">')
    .replace(/\[([^\]]*)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

  return sanitizeHtml(html);
}

// ── TEXT format parsers ──

interface MdHeading {
  text: string;
  level: number;
  position: number;
}

function mapHeadingsToPages(headings: MdHeading[], pages: { pageNumber: number; text: string }[], idPrefix: string): ReaderTocEntry[] {
  const toc: ReaderTocEntry[] = [];
  for (const heading of headings) {
    for (const page of pages) {
      if (page.text.includes(heading.text)) {
        toc.push({
          id: `${idPrefix}_h_${toc.length + 1}`,
          label: heading.text,
          level: Math.min(heading.level - 1, 2),
          pageNumber: page.pageNumber,
        });
        break;
      }
    }
  }
  return toc;
}

function stripMarkdown(md: string): { text: string; headings: MdHeading[] } {
  const headings: MdHeading[] = [];

  const lines = md.split('\n');
  const cleanedLines: string[] = [];
  let position = 0;

  for (const line of lines) {
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingText = headingMatch[2].trim();
      if (headingText) {
        headings.push({ text: headingText, level, position });
      }
    }
    const cleaned = line
      .replace(/`{3,}[\s\S]*?`{3,}/g, ' ')
      .replace(/`[^`]+`/g, '$1')
      .replace(/!\[([^\]]*)\]\([^)]+\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]+\)/g, '$1')
      .replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1')
      .replace(/_{1,3}([^_]+)_{1,3}/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/^\s*#{1,6}\s+/g, '')
      .replace(/^\s*>\s*/g, '')
      .replace(/^\s*[-*+]\s+/g, '')
      .replace(/^\s*\d+\.\s+/g, '')
      .replace(/^[-*_]{3,}\s*$/g, '')
      .trim();

    if (cleaned) {
      cleanedLines.push(cleaned);
      position += cleaned.length + 1;
    } else {
      position += 1;
    }
  }

  return { text: cleanedLines.join('\n'), headings };
}

export function parseTextContent(
  text: string,
  fileName: string,
  language: 'EN' | 'FR' | 'ZH' | 'auto',
): ParsedBookContent {
  const fileId = `text_${Date.now()}`;
  const pages = splitIntoReadablePages(text, 'Page');

  if (pages.length === 0) {
    throw new Error('No readable text found in this file.');
  }

  return {
    id: fileId,
    title: inferTitle(fileName),
    author: 'Unknown author',
    language,
    contentType: 'TEXT',
    sourceFileName: fileName,
    pages: buildPagedContent(pages.map((p) => ({ label: p.label, text: p.text }))),
    toc: [],
    bookmarks: [],
    extractedAt: new Date().toISOString(),
  };
}

export function parseMarkdownContent(
  md: string,
  fileName: string,
  language: 'EN' | 'FR' | 'ZH' | 'auto',
): ParsedBookContent {
  // Extract headings from original MD for TOC
  const { headings } = stripMarkdown(md);

  const html = markdownToHtml(md);
  const splitResult = splitHtmlIntoPages(html, 'Page');

  if (splitResult.length === 0) {
    throw new Error('No readable text found in this Markdown file.');
  }

  const pages: ReaderPage[] = splitResult.map((item, index) => ({
    pageNumber: index + 1,
    label: item.label,
    text: item.text,
    html: item.html,
    startOffset: 0,
    endOffset: item.text.length,
  }));

  const toc = mapHeadingsToPages(headings, pages, 'md');

  return {
    id: `md_${Date.now()}`,
    title: inferTitle(fileName),
    author: 'Unknown author',
    language,
    contentType: 'TEXT',
    sourceFileName: fileName,
    pages,
    toc,
    bookmarks: [],
    extractedAt: new Date().toISOString(),
  };
}

export async function parseDocxContent(
  filePath: string,
  fileName: string,
  language: 'EN' | 'FR' | 'ZH' | 'auto',
): Promise<ParsedBookContent> {
  const buffer = await readFile(filePath);

  const htmlResult = await mammoth.convertToHtml({ buffer });
  const rawHtml = htmlResult.value;

  if (!rawHtml.trim() || rawHtml === '<p></p>') {
    throw new Error('No readable text found in this Word document.');
  }

  // Extract headings for TOC before processing
  const headingRegex = /<h([1-6])[^>]*>(.+?)<\/h\1>/gi;
  const headings: MdHeading[] = [];
  let headingMatch: RegExpExecArray | null;
  let pos = 0;
  while ((headingMatch = headingRegex.exec(rawHtml)) !== null) {
    const hText = headingMatch[2].replace(/<[^>]+>/g, '').trim();
    if (hText) {
      headings.push({ text: hText, level: parseInt(headingMatch[1], 10), position: pos++ });
    }
  }

  const sanitized = sanitizeHtml(rawHtml);
  const splitResult = splitHtmlIntoPages(sanitized, 'Page');

  if (splitResult.length === 0) {
    throw new Error('No readable text found in this Word document.');
  }

  const pages: ReaderPage[] = splitResult.map((item, index) => ({
    pageNumber: index + 1,
    label: item.label,
    text: item.text,
    html: item.html,
    startOffset: 0,
    endOffset: item.text.length,
  }));

  const toc = mapHeadingsToPages(headings, pages, 'docx');

  return {
    id: `docx_${Date.now()}`,
    title: inferTitle(fileName),
    author: 'Unknown author',
    language,
    contentType: 'TEXT',
    sourceFileName: fileName,
    pages,
    toc,
    bookmarks: [],
    extractedAt: new Date().toISOString(),
  };
}

function extractBodyContentAsHtml(html: string, sourceUrl: string): string {
  const doc = new JSDOM(html, { url: sourceUrl });
  const body = doc.window.document.body;

  // Remove non-content elements
  for (const sel of ['script', 'style', 'noscript', 'nav', 'iframe', 'svg', 'meta', 'link']) {
    body.querySelectorAll(sel).forEach(el => el.remove());
  }

  // Remove likely non-content regions by class/id patterns.
  // Exclude 'header' — too broad; article-header often contains hero images / lede.
  const noisePatterns = ['sidebar', 'nav', 'footer', 'menu', 'comment', 'advertisement', 'recommend', 'related', 'share'];
  for (const pattern of noisePatterns) {
    body.querySelectorAll(`[class*="${pattern}" i], [id*="${pattern}" i]`).forEach(el => el.remove());
  }

  // Collect text from block-level content elements, avoiding deeply nested duplicates.
  // Use innerHTML for elements that contain images so <img> tags survive the round-trip.
  const blocks: string[] = [];
  const seen = new Set<string>();
  const contentTags = body.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, td, th');

  for (const el of contentTags) {
    const text = el.textContent?.trim();
    if (!text || text.length < 10) continue;
    const normalized = text.slice(0, 40);
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    const tag = el.tagName.toLowerCase();
    const hasImages = el.querySelectorAll('img').length > 0;
    const inner = hasImages ? el.innerHTML : text;
    blocks.push(`<${tag}>${inner}</${tag}>`);
  }

  // If specific tags yielded nothing, use top-level divs as paragraphs
  if (blocks.length === 0) {
    for (const el of body.querySelectorAll('div')) {
      const text = el.textContent?.trim();
      if (!text || text.length < 50) continue;
      const children = el.children.length;
      if (children <= 3) {
        const hasImages = el.querySelectorAll('img').length > 0;
        const inner = hasImages ? el.innerHTML : text;
        blocks.push(`<p>${inner}</p>`);
      }
    }
  }

  return blocks.length > 0 ? blocks.join('\n') : '';
}

export function parseWebContent(
  html: string,
  sourceUrl: string,
  language: 'EN' | 'FR' | 'ZH' | 'auto',
  title?: string,
): { content: ParsedBookContent; title: string } {
  const doc = new JSDOM(html, { url: sourceUrl });
  const reader = new Readability(doc.window.document);
  const article = reader.parse();

  // Try body-based extraction as fallback in parallel
  const bodyHtml = extractBodyContentAsHtml(html, sourceUrl);

  if (!article && !bodyHtml) {
    throw new Error('Could not extract readable content from this web page.');
  }

  const extractedTitle = article?.title?.trim() || title || sourceUrl;

  // Merge: use Readability as base, inject body blocks that Readability missed
  const articleHtml = article?.content || '';
  const readabilityText = articleHtml ? stripHtml(articleHtml) : '';

  // Find body blocks whose text isn't already in Readability's output
  const bodyBlocksDoc = new JSDOM(`<body>${sanitizeHtmlLib(bodyHtml, SANITIZE_OPTIONS)}</body>`);
  const bodyBlocks = Array.from(bodyBlocksDoc.window.document.body.children);
  const missingBlocks: string[] = [];
  for (const el of bodyBlocks) {
    const text = el.textContent?.trim() || '';
    if (text.length < 30) continue;
    if (!readabilityText.includes(text.slice(0, 60))) {
      missingBlocks.push((el as Element).outerHTML);
    }
  }

  let finalHtml: string;
  if (missingBlocks.length > 0 && articleHtml) {
    finalHtml = missingBlocks.join('\n') + '\n' + articleHtml;
  } else if (articleHtml) {
    finalHtml = articleHtml;
  } else if (bodyHtml) {
    finalHtml = bodyHtml;
  } else {
    throw new Error('No readable text found on this web page.');
  }

  if (!finalHtml.trim()) {
    throw new Error('No readable text found on this web page.');
  }

  const splitResult = splitHtmlIntoPages(finalHtml, 'Page');

  if (splitResult.length === 0) {
    throw new Error('No readable text found on this web page.');
  }

  const pages: ReaderPage[] = splitResult.map((item, index) => ({
    pageNumber: index + 1,
    label: item.label,
    text: item.text.normalize('NFC'),
    html: item.html.normalize('NFC'),
    startOffset: 0,
    endOffset: item.text.length,
  }));

  return {
    content: {
      id: `web_${Date.now()}`,
      title: extractedTitle,
      author: article?.byline?.trim() || 'Unknown author',
      language,
      contentType: 'TEXT',
      sourceFileName: sourceUrl,
      pages,
      toc: [],
      bookmarks: [],
      extractedAt: new Date().toISOString(),
      sourceUrl,
    },
    title: extractedTitle,
  };
}
