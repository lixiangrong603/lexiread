import { mkdir, readFile, rm, writeFile } from 'fs/promises';
import path from 'path';
import type { ParsedBookContent, ReaderBookmark } from '../src/types';

const STORAGE_ROOT = path.join(process.cwd(), 'storage');
const UPLOADS_DIR = path.join(STORAGE_ROOT, 'uploads');
const PARSED_DIR = path.join(STORAGE_ROOT, 'parsed');

let dirsEnsured = false;

async function ensureStorageDirs() {
  if (dirsEnsured) return;
  await Promise.all([
    mkdir(UPLOADS_DIR, { recursive: true }),
    mkdir(PARSED_DIR, { recursive: true }),
  ]);
  dirsEnsured = true;
}

export function getStoredOriginalFilePath(bookId: string, extension: string) {
  return path.join(UPLOADS_DIR, `${bookId}${extension}`);
}

export async function resolveStoredOriginalFilePath(bookId: string) {
  const pdfPath = getStoredOriginalFilePath(bookId, '.pdf');
  const epubPath = getStoredOriginalFilePath(bookId, '.epub');

  const [pdfResult, epubResult] = await Promise.allSettled([
    readFile(pdfPath),
    readFile(epubPath),
  ]);

  if (pdfResult.status === 'fulfilled') return pdfPath;
  if (epubResult.status === 'fulfilled') return epubPath;
  return null;
}

function getParsedContentPath(bookId: string) {
  return path.join(PARSED_DIR, `${bookId}.json`);
}

export async function persistOriginalFile(bookId: string, extension: string, buffer: Buffer) {
  await ensureStorageDirs();
  const filePath = getStoredOriginalFilePath(bookId, extension);
  await writeFile(filePath, buffer);
  return filePath;
}

export async function persistParsedContent(content: ParsedBookContent) {
  await ensureStorageDirs();
  const filePath = getParsedContentPath(content.id);
  await writeFile(filePath, JSON.stringify(content));
  return filePath;
}

export async function readParsedContent(bookId: string): Promise<ParsedBookContent> {
  const filePath = getParsedContentPath(bookId);
  const content = await readFile(filePath, 'utf8');
  return JSON.parse(content) as ParsedBookContent;
}

export async function updateStoredBookmarks(bookId: string, bookmarks: ReaderBookmark[]) {
  await ensureStorageDirs();
  const content = await readParsedContent(bookId);
  const nextContent: ParsedBookContent = {
    ...content,
    bookmarks,
  };
  await writeFile(getParsedContentPath(bookId), JSON.stringify(nextContent));
  return nextContent;
}

export async function deleteStoredBook(bookId: string) {
  await ensureStorageDirs();
  await Promise.allSettled([
    rm(getParsedContentPath(bookId), { force: true }),
    rm(path.join(UPLOADS_DIR, `${bookId}.pdf`), { force: true }),
    rm(path.join(UPLOADS_DIR, `${bookId}.epub`), { force: true }),
  ]);
}
