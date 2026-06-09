import { spawn } from 'child_process';
import path from 'path';

export const SRT_EXTENSION = '.srt';
export const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a', '.flac'];
export const VIDEO_EXTENSIONS = ['.mp4', '.webm', '.mov', '.avi', '.mkv'];

export const MIME_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.flac': 'audio/flac',
  '.mp4': 'audio/mp4',
  '.webm': 'audio/webm',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
};

let resolvedFfmpegPath: string | null = null;

function getFfmpegPath(): string {
  if (resolvedFfmpegPath) return resolvedFfmpegPath;

  const platform = process.platform;
  const exeName = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';

  const candidates: string[] = [];

  // 1. Explicit env var
  if (process.env.FFMPEG_PATH) {
    candidates.push(process.env.FFMPEG_PATH);
  }

  // 2. Bundled in project root (dev mode)
  candidates.push(path.join(process.cwd(), 'ffmpeg', exeName));

  // 3. Electron packaged: bundled in extraResources/ffmpeg/
  if (typeof process !== 'undefined' && (process as any).resourcesPath) {
    candidates.push(path.join((process as any).resourcesPath, 'ffmpeg', exeName));
  }

  // 4. System PATH fallback
  candidates.push('ffmpeg');

  // Resolve env var path: if it's a directory, append exe name
  for (const candidate of candidates) {
    if (!candidate) continue;
    const resolved = candidate.endsWith(exeName) ? candidate : path.join(candidate, exeName);
    resolvedFfmpegPath = resolved;
    break;
  }

  return resolvedFfmpegPath ?? 'ffmpeg';
}

let ffmpegAvailable: boolean | null = null;

export async function checkFfmpegAvailable(): Promise<boolean> {
  if (ffmpegAvailable !== null) return ffmpegAvailable;
  const ffmpegPath = getFfmpegPath();
  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(ffmpegPath, ['-version'], { stdio: 'ignore' });
      proc.on('close', (code) => (code === 0 ? resolve() : reject()));
      proc.on('error', reject);
    });
    resolvedFfmpegPath = ffmpegPath;
    ffmpegAvailable = true;
  } catch {
    console.warn(`ffmpeg not found (tried: ${ffmpegPath}). Video/audio conversion will not be available.`);
    ffmpegAvailable = false;
  }
  return ffmpegAvailable;
}

export function getMediaType(fileName: string): 'AUDIO' | 'VIDEO' | null {
  const ext = path.extname(fileName).toLowerCase();
  if (AUDIO_EXTENSIONS.includes(ext)) return 'AUDIO';
  if (VIDEO_EXTENSIONS.includes(ext)) return 'VIDEO';
  return null;
}

function runFfmpeg(args: string[], errorPrefix: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ffmpegPath = resolvedFfmpegPath ?? getFfmpegPath();
    const proc = spawn(ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';

    proc.stdout.on('data', () => { /* drain */ });

    proc.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    proc.on('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`${errorPrefix}: ffmpeg exited with code ${code}: ${stderr.slice(-300)}`));
      }
    });

    proc.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error(
          'ffmpeg is not installed. Please install ffmpeg to import audio/video files. ' +
          'Visit https://ffmpeg.org/download.html',
        ));
      } else {
        reject(err);
      }
    });
  });
}

export async function extractAudioFromVideo(
  videoPath: string,
  outputPath: string,
): Promise<string> {
  await runFfmpeg([
    '-i', videoPath,
    '-vn',
    '-acodec', 'libmp3lame',
    '-q:a', '2',
    '-y',
    outputPath,
  ], 'Failed to extract audio from video');
  return outputPath;
}

export async function convertToWav(
  inputPath: string,
  outputPath: string,
): Promise<string> {
  await runFfmpeg([
    '-i', inputPath,
    '-acodec', 'pcm_s16le',
    '-ar', '16000',
    '-ac', '1',
    '-y',
    outputPath,
  ], 'Failed to convert audio to WAV');
  return outputPath;
}
