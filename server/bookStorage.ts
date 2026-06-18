import { stat, mkdir, readFile, rm, writeFile } from 'fs/promises';
import path from 'path';
import type { ParsedBookContent, ReaderBookmark } from '../src/types';
import { AUDIO_EXTENSIONS, VIDEO_EXTENSIONS } from './mediaProcessor';

const MEDIA_EXTENSIONS = [...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS];

export class BookStorageManager {
  private dirsEnsured = false;

  constructor(
    private uploadsDir: string,
    private parsedDir: string,
    readonly multimediaDir: string,
  ) {}

  getMultimediaPath(bookId: string, extension: string) {
    return path.join(this.multimediaDir, `${bookId}${extension}`);
  }

  async persistMultimediaFile(bookId: string, extension: string, buffer: Buffer) {
    await this.ensureStorageDirs();
    const filePath = this.getMultimediaPath(bookId, extension);
    await writeFile(filePath, buffer);
    return filePath;
  }

  async resolveMultimediaFilePath(bookId: string, allowedExtensions?: string[]) {
    const exts = allowedExtensions ?? MEDIA_EXTENSIONS;
    for (const ext of exts) {
      try {
        const filePath = this.getMultimediaPath(bookId, ext);
        await stat(filePath);
        return filePath;
      } catch { /* not found, try next */ }
    }
    return null;
  }

  getStoredOriginalFilePath(bookId: string, extension: string) {
    return path.join(this.uploadsDir, `${bookId}${extension}`);
  }

  async resolveStoredOriginalFilePath(bookId: string) {
    const pdfPath = this.getStoredOriginalFilePath(bookId, '.pdf');
    const epubPath = this.getStoredOriginalFilePath(bookId, '.epub');

    const [pdfResult, epubResult] = await Promise.allSettled([
      readFile(pdfPath),
      readFile(epubPath),
    ]);

    if (pdfResult.status === 'fulfilled') return pdfPath;
    if (epubResult.status === 'fulfilled') return epubPath;
    return null;
  }

  async resolveVideoFilePath(bookId: string) {
    return this.resolveMultimediaFilePath(bookId, VIDEO_EXTENSIONS);
  }

  getParsedContentPath(bookId: string) {
    return path.join(this.parsedDir, `${bookId}.json`);
  }

  async persistOriginalFile(bookId: string, extension: string, buffer: Buffer) {
    await this.ensureStorageDirs();
    const filePath = this.getStoredOriginalFilePath(bookId, extension);
    await writeFile(filePath, buffer);
    return filePath;
  }

  async persistParsedContent(content: ParsedBookContent) {
    await this.ensureStorageDirs();
    const filePath = this.getParsedContentPath(content.id);
    await writeFile(filePath, JSON.stringify(content));
    return filePath;
  }

  async readParsedContent(bookId: string): Promise<ParsedBookContent> {
    const filePath = this.getParsedContentPath(bookId);
    const content = await readFile(filePath, 'utf8');
    return JSON.parse(content) as ParsedBookContent;
  }

  async updateStoredBookmarks(bookId: string, bookmarks: ReaderBookmark[]) {
    await this.ensureStorageDirs();
    const content = await this.readParsedContent(bookId);
    const nextContent: ParsedBookContent = {
      ...content,
      bookmarks,
    };
    await writeFile(this.getParsedContentPath(bookId), JSON.stringify(nextContent));
    return nextContent;
  }

  async updateParsedContentPages(bookId: string, pages: ParsedBookContent['pages']) {
    await this.ensureStorageDirs();
    const content = await this.readParsedContent(bookId);
    content.pages = pages;
    await writeFile(this.getParsedContentPath(bookId), JSON.stringify(content));
    return content;
  }

  async deleteStoredBook(bookId: string) {
    await this.ensureStorageDirs();
    const cleanupOps = [
      rm(this.getParsedContentPath(bookId), { force: true }),
      rm(path.join(this.uploadsDir, `${bookId}.pdf`), { force: true }),
      rm(path.join(this.uploadsDir, `${bookId}.epub`), { force: true }),
      ...MEDIA_EXTENSIONS.map(ext => rm(this.getMultimediaPath(bookId, ext), { force: true })),
    ];
    await Promise.allSettled(cleanupOps);
  }

  private async ensureStorageDirs() {
    if (this.dirsEnsured) return;
    await Promise.all([
      mkdir(this.uploadsDir, { recursive: true }),
      mkdir(this.parsedDir, { recursive: true }),
      mkdir(this.multimediaDir, { recursive: true }),
    ]);
    this.dirsEnsured = true;
  }
}

// Backward-compatible default instance
const STORAGE_ROOT = path.join(process.cwd(), 'storage');
const defaultStorage = new BookStorageManager(
  path.join(STORAGE_ROOT, 'uploads'),
  path.join(STORAGE_ROOT, 'parsed'),
  path.join(STORAGE_ROOT, 'multimedia'),
);

export const getStoredOriginalFilePath = (bookId: string, extension: string) =>
  defaultStorage.getStoredOriginalFilePath(bookId, extension);
export const resolveStoredOriginalFilePath = (bookId: string) =>
  defaultStorage.resolveStoredOriginalFilePath(bookId);
export const getParsedContentPath = (bookId: string) =>
  defaultStorage.getParsedContentPath(bookId);
export const persistOriginalFile = (bookId: string, extension: string, buffer: Buffer) =>
  defaultStorage.persistOriginalFile(bookId, extension, buffer);
export const persistParsedContent = (content: ParsedBookContent) =>
  defaultStorage.persistParsedContent(content);
export const readParsedContent = (bookId: string) =>
  defaultStorage.readParsedContent(bookId);
export const updateStoredBookmarks = (bookId: string, bookmarks: ReaderBookmark[]) =>
  defaultStorage.updateStoredBookmarks(bookId, bookmarks);
export const deleteStoredBook = (bookId: string) =>
  defaultStorage.deleteStoredBook(bookId);
