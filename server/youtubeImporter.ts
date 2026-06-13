import { YtDlp } from 'ytdlp-nodejs';
import { mkdir, readdir, readFile, copyFile, rm } from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';
import { mapLanguageLocal } from './transcriptionService';

const ytdlp = new YtDlp();

export interface YouTubeVideoInfo {
  title: string;
  durationSec: number;
  subtitleLanguages: string[];
}

export interface YouTubeDownloadProgress {
  phase: 'preparing' | 'downloading' | 'converting';
  percent: number;
  speed?: string;
  eta?: string;
}

let ytDlpAvailable: boolean | null = null;

export async function checkYtDlpAvailable(): Promise<boolean> {
  if (ytDlpAvailable !== null) return ytDlpAvailable;
  try {
    ytDlpAvailable = await ytdlp.checkInstallationAsync();
  } catch {
    ytDlpAvailable = false;
  }
  return ytDlpAvailable;
}

export async function getVideoInfo(url: string): Promise<YouTubeVideoInfo> {
  const info = await ytdlp.getInfoAsync(url);
  if (info._type === 'playlist') {
    const first = info.entries[0];
    return {
      title: first?.title || info.title || 'Unknown',
      durationSec: first?.duration || 0,
      subtitleLanguages: first?.subtitles ? Object.keys(first.subtitles) : [],
    };
  }
  return {
    title: info.title || 'Unknown',
    durationSec: info.duration || 0,
    subtitleLanguages: info.subtitles ? Object.keys(info.subtitles) : [],
  };
}

export function isValidMediaUrl(url: string): boolean {
  try {
    const u = new URL(url.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

// backward compatibility alias
export const isValidYouTubeUrl = isValidMediaUrl;

export interface YouTubeDownloadResult {
  audioPath: string;
  subtitleContent: string | null;
  subtitleFormat: 'vtt' | 'srt' | null;
  metadata: { title: string; durationSec: number };
}

export async function downloadYouTubeContent(options: {
  url: string;
  outputDir: string;
  bookId: string;
  language: 'EN' | 'FR' | 'ZH' | 'auto';
  onProgress?: (progress: YouTubeDownloadProgress) => void;
}): Promise<YouTubeDownloadResult> {
  const { url, outputDir, bookId, language, onProgress } = options;
  const tempDir = path.join(outputDir, `youtube_${bookId}_${randomUUID().slice(0, 8)}`);

  await mkdir(tempDir, { recursive: true });

  const langCode = mapLanguageLocal(language);
  const audioOutputTemplate = path.join(tempDir, 'audio.%(ext)s');

  onProgress?.({ phase: 'preparing', percent: 0 });

  try {
    await ytdlp.downloadAsync(url, {
      format: 'bestaudio[ext=m4a]/bestaudio/best',
      extractAudio: true,
      audioFormat: 'mp3',
      audioQuality: '0',
      output: audioOutputTemplate,
      writeSubs: true,
      writeAutoSubs: true,
      subFormat: 'vtt',
      convertSubs: 'vtt',
      subLangs: [langCode],
      noPlaylist: true,
      noOverwrites: true,
      onProgress: (progress) => {
        if (progress.status === 'downloading') {
          onProgress?.({
            phase: 'downloading',
            percent: progress.percentage ?? 0,
            speed: progress.speed_str,
            eta: progress.eta_str,
          });
        }
      },
    });
  } catch (err) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  onProgress?.({ phase: 'converting', percent: 100 });

  const files = await readdir(tempDir);
  const audioFile = files.find(f => f.endsWith('.mp3'));
  if (!audioFile) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw new Error('Failed to download audio from the provided URL.');
  }

  const audioPath = path.join(outputDir, `${bookId}.mp3`);
  await copyFile(path.join(tempDir, audioFile), audioPath);

  let subtitleContent: string | null = null;
  let subtitleFormat: 'vtt' | 'srt' | null = null;

  const vttFile = files.find(f => f.endsWith('.vtt') && !f.endsWith('.mp3'));
  const srtFile = files.find(f => f.endsWith('.srt'));

  if (vttFile) {
    subtitleContent = await readFile(path.join(tempDir, vttFile), 'utf-8');
    subtitleFormat = 'vtt';
  } else if (srtFile) {
    subtitleContent = await readFile(path.join(tempDir, srtFile), 'utf-8');
    subtitleFormat = 'srt';
  }

  let metadata = { title: 'Media Video', durationSec: 0 };
  try {
    const info = await getVideoInfo(url);
    metadata = { title: info.title, durationSec: info.durationSec };
  } catch {
    // Non-critical — metadata fetch can fail, download already succeeded
  }

  await rm(tempDir, { recursive: true, force: true }).catch(() => {});

  return { audioPath, subtitleContent, subtitleFormat, metadata };
}
