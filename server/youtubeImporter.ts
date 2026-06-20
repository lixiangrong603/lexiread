import { YtDlp } from 'ytdlp-nodejs';
import { mkdir, readdir, readFile, copyFile, rm } from 'fs/promises';
import path from 'path';
import { existsSync } from 'fs';
import { randomUUID } from 'crypto';
import { extractAudioFromVideo } from './mediaProcessor';

function resolveToolPath(dirName: string, toolName: string): string | undefined {
  const exeName = process.platform === 'win32' ? `${toolName}.exe` : toolName;
  // Electron packaged: binary is in extraResources/<dir>/
  const resourcesPath = (process as any).resourcesPath as string | undefined;
  if (resourcesPath) {
    const candidate = path.join(resourcesPath, dirName, exeName);
    if (existsSync(candidate)) return candidate;
  }
  return undefined; // Let ytdlp-nodejs use its own resolution for dev mode
}

const ytdlp = new YtDlp({
  binaryPath: resolveToolPath('yt-dlp', 'yt-dlp'),
  ffmpegPath: resolveToolPath('ffmpeg', 'ffmpeg'),
});

export interface YouTubeVideoInfo {
  title: string;
  durationSec: number;
  subtitleLanguages: string[];
  hasVideo: boolean;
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

function hasVideoStream(info: { width?: number; height?: number; vcodec?: string }): boolean {
  return (info.width != null && info.width > 0) || (info.vcodec != null && info.vcodec !== 'none');
}

export async function getVideoInfo(url: string): Promise<YouTubeVideoInfo> {
  const info = await ytdlp.getInfoAsync(url);
  if (info._type === 'playlist') {
    const first = info.entries[0];
    return {
      title: first?.title || info.title || 'Unknown',
      durationSec: first?.duration || 0,
      subtitleLanguages: first?.subtitles ? Object.keys(first.subtitles) : [],
      hasVideo: first ? hasVideoStream(first) : false,
    };
  }
  return {
    title: info.title || 'Unknown',
    durationSec: info.duration || 0,
    subtitleLanguages: info.subtitles ? Object.keys(info.subtitles) : [],
    hasVideo: hasVideoStream(info),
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
  videoPath: string | null;
  subtitleContent: string | null;
  subtitleFormat: 'vtt' | 'srt' | null;
  metadata: { title: string; durationSec: number };
}

function isRateLimited(err: unknown): boolean {
  const msg = (err as Error).message || String(err);
  return msg.includes('429') || msg.includes('Too Many Requests');
}

export async function downloadSubtitlesOnly(
  url: string,
  outputDir: string,
  bookId: string,
  subLangs?: string[],
): Promise<{ subtitleContent: string; subtitleFormat: 'vtt' | 'srt' } | null> {
  const subDir = path.join(outputDir, `youtube_subs_${bookId}_${randomUUID().slice(0, 8)}`);
  await mkdir(subDir, { recursive: true });

  const cleanup = () => rm(subDir, { recursive: true, force: true }).catch(() => {});

  const baseOptions = {
    skipDownload: true,
    output: path.join(subDir, 'subs'),
    writeSubs: true,
    writeAutoSubs: true,
    subFormat: 'vtt' as const,
    convertSubs: 'vtt' as const,
    subLangs,
    sleepSubtitles: 1,
    noPlaylist: true,
    noOverwrites: true,
  };

  async function extractResult(): Promise<{ subtitleContent: string; subtitleFormat: 'vtt' | 'srt' } | null> {
    const files = await readdir(subDir);
    const vttFile = files.find(f => f.endsWith('.vtt'));
    const srtFile = files.find(f => f.endsWith('.srt'));
    if (vttFile) {
      const content = await readFile(path.join(subDir, vttFile), 'utf-8');
      return { subtitleContent: content, subtitleFormat: 'vtt' };
    }
    if (srtFile) {
      const content = await readFile(path.join(subDir, srtFile), 'utf-8');
      return { subtitleContent: content, subtitleFormat: 'srt' };
    }
    return null;
  }

  // Try strategies in order:
  //   1. Chrome cookies (highest rate limits)
  //   2. Edge cookies
  //   3. No cookies
  const cookieSources = ['chrome', 'edge', null];

  for (const cookieSource of cookieSources) {
    try {
      const opts = cookieSource
        ? { ...baseOptions, cookiesFromBrowser: cookieSource }
        : baseOptions;
      await ytdlp.downloadAsync(url, opts);
      const result = await extractResult();
      await cleanup();
      return result;
    } catch (err) {
      if (!isRateLimited(err)) {
        // Non-429 error — could be "browser is running" for cookies.
        // Only log and abort if we're on the last strategy (no cookies).
        if (cookieSource === null) {
          console.warn('[YouTube] Subtitle download failed:', (err as Error).message);
          await cleanup();
          return null;
        }
        // Cookie read failed → try next source silently
        continue;
      }
      // HTTP 429 — try next strategy
    }
  }

  // All cookie sources rate-limited — wait and retry with backoff
  const backoffAttempts = [
    { delay: 10, useCookies: true },
    { delay: 30, useCookies: false },
  ];
  for (const { delay, useCookies } of backoffAttempts) {
    console.warn(`[YouTube] Rate-limited, retrying in ${delay}s${useCookies ? '' : ' (no cookies)'}...`);
    await new Promise(r => setTimeout(r, delay * 1000));

    try {
      const opts = useCookies
        ? { ...baseOptions, cookiesFromBrowser: 'chrome' as const }
        : baseOptions;
      await ytdlp.downloadAsync(url, opts);
      const result = await extractResult();
      await cleanup();
      return result;
    } catch (err) {
      if (!isRateLimited(err)) {
        await cleanup();
        return null;
      }
    }
  }

  console.warn('[YouTube] Subtitle download rate-limited (HTTP 429). Proceeding without subtitles.');
  await cleanup();
  return null;
}

export async function downloadYouTubeContent(options: {
  url: string;
  outputDir: string;
  bookId: string;
  language: 'EN' | 'FR' | 'ZH' | 'auto';
  onProgress?: (progress: YouTubeDownloadProgress) => void;
}): Promise<YouTubeDownloadResult> {
  const { url, outputDir, bookId, onProgress } = options;
  const tempDir = path.join(outputDir, `youtube_${bookId}_${randomUUID().slice(0, 8)}`);
  await mkdir(tempDir, { recursive: true });

  onProgress?.({ phase: 'preparing', percent: 0 });

  // Fetch metadata and detect video availability early
  let hasVideo = false;
  let metadata = { title: 'Media Video', durationSec: 0 };
  try {
    const info = await getVideoInfo(url);
    hasVideo = info.hasVideo;
    metadata = { title: info.title, durationSec: info.durationSec };
  } catch {
    // Non-critical — proceed with defaults
  }

  // ═══════════════════════════════════════════════════════════════════
  // Step 1: Download media (video if available, audio otherwise)
  // ═══════════════════════════════════════════════════════════════════
  // Single download — no subtitle flags to avoid 429 killing the media.
  let audioPath: string;
  let videoPath: string | null = null;

  if (hasVideo) {
    // Download video (includes audio track — no separate audio download needed)
    const videoOutput = path.join(tempDir, 'video.%(ext)s');
    try {
      await ytdlp.downloadAsync(url, {
        format: 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
        output: videoOutput,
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
    const videoFile = files.find(f => ['.mp4', '.webm', '.mkv'].some(ext => f.endsWith(ext)));
    if (!videoFile) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      throw new Error('Failed to download video from the provided URL.');
    }

    const ext = path.extname(videoFile);
    videoPath = path.join(outputDir, `${bookId}${ext}`);
    await copyFile(path.join(tempDir, videoFile), videoPath);

    // Extract audio from video via ffmpeg
    const mp3Path = path.join(outputDir, `${bookId}.mp3`);
    try {
      await extractAudioFromVideo(videoPath, mp3Path);
      audioPath = mp3Path;
    } catch (err) {
      console.warn('[YouTube] Failed to extract audio from video:', (err as Error).message);
      // Fallback: keep the video file as the audio source
      audioPath = videoPath;
    }
  } else {
    // Audio-only media
    try {
      await ytdlp.downloadAsync(url, {
        format: 'bestaudio[ext=m4a]/bestaudio/best',
        extractAudio: true,
        audioFormat: 'mp3',
        audioQuality: '0',
        output: path.join(tempDir, 'audio.%(ext)s'),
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

    audioPath = path.join(outputDir, `${bookId}.mp3`);
    await copyFile(path.join(tempDir, audioFile), audioPath);
  }

  await rm(tempDir, { recursive: true, force: true }).catch(() => {});

  return { audioPath, videoPath, subtitleContent: null, subtitleFormat: null, metadata };
}
