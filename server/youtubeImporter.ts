import { spawn } from 'child_process';
import { mkdir, readdir, readFile, copyFile, rm } from 'fs/promises';
import path from 'path';
import { randomUUID } from 'crypto';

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

let resolvedYtDlpPath: string | null = null;
let ytDlpAvailable: boolean | null = null;

function getYtDlpCandidates(): string[] {
  const platform = process.platform;
  const exeName = platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';

  const candidates: string[] = [];

  if (process.env.YTDLP_PATH) {
    candidates.push(process.env.YTDLP_PATH);
  }

  // Project root (e.g., C:\Users\lenovo\Desktop\lexiread\yt-dlp.exe)
  candidates.push(path.join(process.cwd(), exeName));
  // Subdirectory (e.g., C:\Users\lenovo\Desktop\lexiread\yt-dlp\yt-dlp.exe)
  candidates.push(path.join(process.cwd(), 'yt-dlp', exeName));

  if (typeof process !== 'undefined' && (process as any).resourcesPath) {
    candidates.push(path.join((process as any).resourcesPath, 'yt-dlp', exeName));
  }

  candidates.push('yt-dlp');

  return candidates.map(c => c.endsWith(exeName) ? c : path.join(c, exeName));
}

function getYtDlpPath(): string {
  return resolvedYtDlpPath ?? 'yt-dlp';
}

export async function checkYtDlpAvailable(): Promise<boolean> {
  if (ytDlpAvailable !== null) return ytDlpAvailable;

  const tried: string[] = [];

  for (const candidate of getYtDlpCandidates()) {
    tried.push(candidate);
    try {
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(candidate, ['--version'], { stdio: 'ignore' });
        proc.on('close', (code) => (code === 0 ? resolve() : reject()));
        proc.on('error', reject);
      });
      resolvedYtDlpPath = candidate;
      ytDlpAvailable = true;
      return true;
    } catch {
      // try next candidate
    }
  }

  console.warn(`yt-dlp not found (tried: ${tried.join(', ')}). YouTube import will not be available.`);
  ytDlpAvailable = false;
  return false;
}

function spawnYtDlp(args: string[], options?: { onStderr?: (line: string) => void }): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const ytDlpPath = resolvedYtDlpPath ?? getYtDlpPath();
    const proc = spawn(ytDlpPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      if (options?.onStderr) {
        for (const line of text.split('\n')) {
          if (line.trim()) options.onStderr(line.trim());
        }
      }
    });

    proc.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else {
        reject(new Error(stderr.slice(-500) || `yt-dlp exited with code ${code}`));
      }
    });

    proc.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(
          'yt-dlp is not installed. Please download it from https://github.com/yt-dlp/yt-dlp/releases',
        ));
      } else {
        reject(err);
      }
    });
  });
}

export async function getVideoInfo(url: string): Promise<YouTubeVideoInfo> {
  const { stdout } = await spawnYtDlp(['--js-runtimes', 'node', '--dump-json', '--no-playlist', url]);
  const info = JSON.parse(stdout);
  return {
    title: info.title || 'Unknown',
    durationSec: info.duration || 0,
    subtitleLanguages: info.subtitles ? Object.keys(info.subtitles) : [],
  };
}

const YOUTUBE_URL_PATTERN = /^https?:\/\/(www\.|m\.)?(youtube\.com\/watch\?v=|youtu\.be\/)/;

export function isValidYouTubeUrl(url: string): boolean {
  return YOUTUBE_URL_PATTERN.test(url.trim());
}

function parseDownloadProgress(line: string): { percent: number; speed?: string; eta?: string } | null {
  const match = line.match(/\[download\]\s+([\d.]+)%\s+of\s+[^\s]+\s+at\s+([^\s]+)\s+ETA\s+(\S+)/);
  if (match) {
    return { percent: parseFloat(match[1]), speed: match[2], eta: match[3] };
  }
  const pctMatch = line.match(/\[download\]\s+([\d.]+)%/);
  if (pctMatch) {
    return { percent: parseFloat(pctMatch[1]) };
  }
  return null;
}

function getLanguageCode(language: 'EN' | 'FR'): string {
  return language === 'FR' ? 'fr' : 'en';
}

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
  language: 'EN' | 'FR';
  onProgress?: (progress: YouTubeDownloadProgress) => void;
}): Promise<YouTubeDownloadResult> {
  const { url, outputDir, bookId, language, onProgress } = options;
  const tempDir = path.join(outputDir, `youtube_${bookId}_${randomUUID().slice(0, 8)}`);

  await mkdir(tempDir, { recursive: true });

  const langCode = getLanguageCode(language);
  const audioOutputTemplate = path.join(tempDir, 'audio.%(ext)s');

  const args = [
    '--js-runtimes', 'node',
    '-f', 'bestaudio[ext=m4a]/bestaudio/best',
    '--extract-audio',
    '--audio-format', 'mp3',
    '--audio-quality', '0',
    '-o', audioOutputTemplate,
    '--write-auto-subs',
    '--write-subs',
    '--sub-format', 'vtt',
    '--convert-subs', 'vtt',
    '--sub-lang', langCode,
    '--no-playlist',
    '--no-overwrites',
    url,
  ];

  onProgress?.({ phase: 'preparing', percent: 0 });

  try {
    await spawnYtDlp(args, {
      onStderr: (line) => {
        const progress = parseDownloadProgress(line);
        if (progress) {
          onProgress?.({ phase: 'downloading', ...progress });
        }
      },
    });
  } catch (err) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }

  onProgress?.({ phase: 'converting', percent: 100 });

  // Locate audio file
  const files = await readdir(tempDir);
  const audioFile = files.find(f => f.endsWith('.mp3'));
  if (!audioFile) {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    throw new Error('Failed to download audio from YouTube.');
  }

  const audioPath = path.join(outputDir, `${bookId}.mp3`);
  await copyFile(path.join(tempDir, audioFile), audioPath);

  // Locate subtitle file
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

  // Get video info for metadata
  let metadata = { title: 'YouTube Video', durationSec: 0 };
  try {
    const info = await getVideoInfo(url);
    metadata = { title: info.title, durationSec: info.durationSec };
  } catch {
    // Non-critical — metadata fetch can fail, download already succeeded
  }

  await rm(tempDir, { recursive: true, force: true }).catch(() => {});

  return { audioPath, subtitleContent, subtitleFormat, metadata };
}
