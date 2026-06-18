import { spawn } from 'child_process';
import { readFile, rm, mkdir, stat } from 'fs/promises';
import { createWriteStream, readFileSync } from 'fs';
import path from 'path';
import * as sdk from 'microsoft-cognitiveservices-speech-sdk';
import { randomUUID } from 'crypto';
import https from 'https';
import type { SupportedLanguage } from '../src/types';

export interface TranscriptionWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface TranscriptionSegment {
  text: string;
  startMs: number;
  endMs: number;
}

export interface TranscriptionProgress {
  wordCount: number;
  estimatedProgress: number;
}

export interface TranscriptionResult {
  fullText: string;
  durationMs: number;
  words: TranscriptionWord[];
  segments: TranscriptionSegment[];
}

const WHISPER_MODEL_NAME = 'ggml-small.bin';
const WHISPER_MODEL_URLS = [
  `https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/${WHISPER_MODEL_NAME}`,
  `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${WHISPER_MODEL_NAME}`,
];

function getResourcesPath(): string | undefined {
  if (typeof process === 'undefined') return undefined;
  const p = process as unknown as { resourcesPath?: string };
  return p.resourcesPath;
}

// ── whisper.cpp binary & model discovery ──

let resolvedWhisperBin: string | null = null;
let whisperAvailable: boolean | null = null;

function getWhisperCandidates(): string[] {
  const platform = process.platform;
  const exeName = platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';

  const candidates: string[] = [];

  if (process.env.WHISPER_BIN_PATH) {
    candidates.push(process.env.WHISPER_BIN_PATH);
  }

  candidates.push(path.join(process.cwd(), 'whisper-cpp', 'Release', exeName));
  candidates.push(path.join(process.cwd(), 'whisper-cpp', exeName));
  candidates.push(path.join(process.cwd(), 'whisper', exeName));
  candidates.push(path.join(process.cwd(), exeName));

  const rp = getResourcesPath();
  if (rp) {
    candidates.push(path.join(rp, 'whisper-cpp', 'Release', exeName));
    candidates.push(path.join(rp, 'whisper-cpp', exeName));
  }

  candidates.push(exeName);

  return candidates.map(c => (c.endsWith(exeName) ? c : path.join(c, exeName)));
}

function getWhisperModelPaths(binPath: string): string[] {
  const candidates: string[] = [];
  const binDir = path.dirname(binPath);
  const rp = getResourcesPath();

  candidates.push(path.join(binDir, 'models', WHISPER_MODEL_NAME));
  candidates.push(path.join(process.cwd(), 'models', WHISPER_MODEL_NAME));
  candidates.push(path.join(process.cwd(), 'whisper-cpp', 'models', WHISPER_MODEL_NAME));

  if (rp) {
    candidates.push(path.join(rp, 'whisper-cpp', 'models', WHISPER_MODEL_NAME));
    candidates.push(path.join(rp, 'models', WHISPER_MODEL_NAME));
  }

  return candidates;
}

export async function checkWhisperAvailable(): Promise<boolean> {
  if (whisperAvailable !== null) return whisperAvailable;

  for (const candidate of getWhisperCandidates()) {
    try {
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(candidate, ['--help'], { stdio: 'ignore' });
        proc.on('close', code => (code === 0 ? resolve() : reject()));
        proc.on('error', reject);
      });
      resolvedWhisperBin = candidate;
      whisperAvailable = true;
      return true;
    } catch {
      // try next
    }
  }

  whisperAvailable = false;
  return false;
}

function getWhisperBin(): string {
  return resolvedWhisperBin ?? 'whisper-cli';
}

let resolvedModelPath: string | null = null;

async function resolveModelPath(): Promise<string> {
  if (resolvedModelPath) return resolvedModelPath;
  const bin = getWhisperBin();
  for (const candidate of getWhisperModelPaths(bin)) {
    try {
      await stat(candidate);
      resolvedModelPath = candidate;
      return candidate;
    } catch {
      // try next
    }
  }

  // Auto-download (try mirrors)
  const rp = getResourcesPath();
  const modelDir = rp
    ? path.join(rp, 'whisper-cpp', 'models')
    : path.join(process.cwd(), 'whisper-cpp', 'models');
  await mkdir(modelDir, { recursive: true });
  const dest = path.join(modelDir, WHISPER_MODEL_NAME);

  for (const url of WHISPER_MODEL_URLS) {
    try {
      console.log(`[Whisper] Downloading model from ${url} ...`);
      await downloadFile(url, dest);
      console.log('[Whisper] Model downloaded.');
      resolvedModelPath = dest;
      return dest;
    } catch (e) {
      console.warn(`[Whisper] Mirror failed: ${url} — ${(e as Error).message}`);
      // try next mirror
    }
  }

  throw new Error(
    `Failed to download whisper model from all mirrors. ` +
    `Please download ${WHISPER_MODEL_NAME} manually and place it in ${modelDir}.`,
  );
}

function downloadFile(url: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const file = createWriteStream(dest);
    https.get(url, (response) => {
      if (response.statusCode === 302 || response.statusCode === 301) {
        file.close();
        https.get(response.headers.location!, (res) => {
          res.pipe(file);
          file.on('finish', () => resolve());
          file.on('error', reject);
        });
        return;
      }
      response.pipe(file);
      file.on('finish', () => resolve());
      file.on('error', reject);
    }).on('error', reject);
  });
}


// ── Language mapping ──

export function mapLanguageLocal(language: SupportedLanguage): string {
  if (language === 'ZH') return 'zh';
  if (language === 'FR') return 'fr';
  if (language === 'auto') return 'auto';
  return 'en';
}

function mapLanguageAzure(language: SupportedLanguage): string | null {
  if (language === 'auto') return null;
  if (language === 'ZH') return 'zh-CN';
  if (language === 'FR') return 'fr-FR';
  return 'en-US';
}

// ── Azure fallback (kept for compatibility) ──

interface DetailedJson {
  DisplayText?: string;
  Duration?: number;
  NBest?: Array<{
    Display?: string;
    Words?: Array<{
      Word?: string;
      Offset?: number;
      Duration?: number;
    }>;
  }>;
}

function ticksToMs(ticks: number): number {
  return Math.round(ticks / 10000);
}

function getWavDurationMs(wavPath: string): number {
  try {
    const buf = readFileSync(wavPath);
    if (buf.length < 44) return 0;
    const byteRate = buf.readUInt32LE(28);
    let offset = 36;
    while (offset < buf.length - 8) {
      const chunkId = buf.toString('utf8', offset, offset + 4);
      const chunkSize = buf.readUInt32LE(offset + 4);
      if (chunkId === 'data') return byteRate > 0 ? (chunkSize / byteRate) * 1000 : 0;
      offset += 8 + chunkSize;
    }
    return 0;
  } catch {
    return 0;
  }
}

async function transcribeAzure(
  audioFilePath: string,
  language: SupportedLanguage,
  speechKey: string,
  speechRegion: string,
  onProgress?: (progress: TranscriptionProgress) => void,
): Promise<TranscriptionResult> {
  const lang = mapLanguageAzure(language);
  const totalDurationMs = getWavDurationMs(audioFilePath);

  const speechConfig = sdk.SpeechConfig.fromSubscription(speechKey, speechRegion);
  speechConfig.requestWordLevelTimestamps();
  speechConfig.outputFormat = sdk.OutputFormat.Detailed;
  speechConfig.enableDictation();

  const audioBuffer = readFileSync(audioFilePath);
  const audioConfig = sdk.AudioConfig.fromWavFileInput(audioBuffer);

  let recognizer: sdk.SpeechRecognizer;

  if (lang === null) {
    // Auto-detect among supported languages
    const autoDetectConfig = sdk.AutoDetectSourceLanguageConfig.fromLanguages(
      ['en-US', 'fr-FR', 'zh-CN'],
    );
    recognizer = sdk.SpeechRecognizer.FromConfig(
      speechConfig, autoDetectConfig, audioConfig,
    );
  } else {
    speechConfig.speechRecognitionLanguage = lang;
    recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);
  }

  const words: TranscriptionWord[] = [];
  const fullTextParts: string[] = [];
  const segmentsOut: TranscriptionSegment[] = [];
  let lastRecognizedTicks = 0;

  return new Promise((resolve, reject) => {
    let settled = false;

    recognizer.recognized = (_sender, event) => {
      if (settled) return;
      const result = event.result;
      if (result.reason !== sdk.ResultReason.RecognizedSpeech) return;

      const json = JSON.parse(result.json) as DetailedJson;
      const nbest = json.NBest?.[0];
      const segmentText = json.DisplayText?.trim() ?? nbest?.Display?.trim() ?? result.text?.trim();
      if (segmentText) {
        fullTextParts.push(segmentText);
        const offsetMs = words.length > 0 ? words[words.length - 1].endMs : 0;
        const segDurationMs = ticksToMs(json.Duration ?? 0);
        segmentsOut.push({ text: segmentText, startMs: offsetMs, endMs: offsetMs + segDurationMs });
      }

      if (nbest?.Words?.length) {
        for (const w of nbest.Words) {
          const text = w.Word ?? '';
          if (!text) continue;
          const startMs = w.Offset != null ? ticksToMs(w.Offset) : 0;
          const wordTicks = w.Duration != null ? w.Duration : 0;
          words.push({ text, startMs, endMs: startMs + ticksToMs(wordTicks) });
        }
      } else if (segmentText) {
        const segmentOffsetMs = words.length > 0 ? words[words.length - 1].endMs : 0;
        const durationMs = ticksToMs(json.Duration ?? 0);
        const tokens: string[] = segmentText.match(/[\p{L}\p{N}'-]+/gu) ?? [];
        if (tokens.length > 0) {
          const totalChars = tokens.reduce((s, t) => s + t.length, 0) || tokens.length;
          let cursorMs = segmentOffsetMs;
          for (const token of tokens) {
            const wordDurationMs = Math.max(1, Math.round((durationMs * token.length) / totalChars));
            words.push({ text: token, startMs: cursorMs, endMs: cursorMs + wordDurationMs });
            cursorMs += wordDurationMs;
          }
        }
      }

      if (json.Duration != null) lastRecognizedTicks += json.Duration;
      if (onProgress) {
        const recognizedMs = ticksToMs(lastRecognizedTicks);
        const estimatedProgress = totalDurationMs > 0
          ? Math.min(recognizedMs / totalDurationMs, 0.99)
          : 0;
        onProgress({ wordCount: words.length, estimatedProgress });
      }
    };

    recognizer.canceled = (_sender, event) => {
      if (settled) return;
      if (event.reason === sdk.CancellationReason.EndOfStream) return;
      settled = true;
      const msg = event.errorDetails
        ? `Speech recognition canceled: ${event.errorDetails}`
        : `Speech recognition canceled (reason: ${sdk.CancellationReason[event.reason]})`;
      recognizer.close();
      reject(new Error(msg));
    };

    recognizer.sessionStopped = () => {
      if (settled) return;
      settled = true;
      recognizer.close();

      const fullText = fullTextParts.join(' ').trim() || words.map(w => w.text).join(' ');
      const durationMs = words.length > 0 ? words[words.length - 1].endMs : 0;

      if (onProgress) onProgress({ wordCount: words.length, estimatedProgress: 1 });
      resolve({ fullText, durationMs, words, segments: segmentsOut });
    };

    recognizer.startContinuousRecognitionAsync(
      () => {},
      (err) => {
        if (settled) return;
        settled = true;
        recognizer.close();
        reject(new Error(`Failed to start recognition: ${err}`));
      },
    );
  });
}

// ── Local whisper.cpp transcription ──

function parseWhisperTimestamp(timeStr: string): number {
  // "HH:MM:SS,mmm" or "HH:MM:SS.mmm" → ms
  const match = timeStr.match(/(\d+):(\d+):(\d+)[.,](\d+)/);
  if (!match) return 0;
  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const s = parseInt(match[3], 10);
  const ms = parseInt(match[4].padEnd(3, '0'), 10);
  return h * 3600000 + m * 60000 + s * 1000 + ms;
}

async function transcribeLocal(
  audioFilePath: string,
  language: SupportedLanguage,
  onProgress?: (progress: TranscriptionProgress) => void,
): Promise<TranscriptionResult> {
  const bin = getWhisperBin();
  const modelPath = await resolveModelPath();
  const lang = mapLanguageLocal(language);

  // Get audio duration for progress estimation
  let audioDurationMs = 0;
  try {
    const buf = readFileSync(audioFilePath);
    if (buf.length >= 44) {
      const byteRate = buf.readUInt32LE(28);
      let offset = 36;
      while (offset < buf.length - 8) {
        const chunkId = buf.toString('utf8', offset, offset + 4);
        const chunkSize = buf.readUInt32LE(offset + 4);
        if (chunkId === 'data') {
          audioDurationMs = byteRate > 0 ? (chunkSize / byteRate) * 1000 : 0;
          break;
        }
        offset += 8 + chunkSize;
      }
    }
  } catch { /* non-critical */ }

  // whisper.cpp v1.8.6: input file is positional, NOT -f (which triggers help)
  // --print-progress is required so segment timestamps appear on stdout
  const args = ['-m', modelPath, '-l', lang, '--print-progress', audioFilePath];

  // Bias simplified Chinese for zh models
  if (lang === 'zh') {
    args.splice(
      args.indexOf(audioFilePath),
      0,
      '--prompt',
      '以下是简体中文普通话的转录内容。请使用简体中文输出，避免使用繁体字。',
    );
  }

  console.log(`[Whisper] Command: ${bin} ${args.join(' ')}`);
  console.log(`[Whisper] Audio duration: ${(audioDurationMs / 1000).toFixed(1)}s`);

  if (onProgress) onProgress({ wordCount: 0, estimatedProgress: 0 });

  const segments: { fromMs: number; toMs: number; text: string }[] = [];
  let cumulativeWordCount = 0;

  try {
    await new Promise<void>((resolve, reject) => {
      const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stderr = '';

      let stdoutData = '';
      let lineBuf = '';
      let stderrChunkCount = 0;
      proc.stdout.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        stdoutData += text;

        // Buffer incomplete lines across chunk boundaries
        const raw = lineBuf + text;
        const lines = raw.split('\n');
        lineBuf = lines.pop() ?? '';

        for (const line of lines) {
          const tsMatch = line.match(/\[([\d:.]+)\s*-->\s*([\d:.]+)\]\s*(.*)/);
          if (!tsMatch) continue;
          const fromMs = parseWhisperTimestamp(tsMatch[1]);
          const toMs = parseWhisperTimestamp(tsMatch[2]);
          const segText = tsMatch[3].trim();
          if (!segText) continue;
          segments.push({ fromMs, toMs, text: segText });

          if (onProgress) {
            const tokens = segText.match(/[\p{L}\p{N}'-]+/gu);
            cumulativeWordCount += tokens ? tokens.length : 0;
            const progress = audioDurationMs > 0
              ? Math.min(toMs / audioDurationMs, 0.99)
              : 0;
            onProgress({ wordCount: cumulativeWordCount, estimatedProgress: progress });
          }
        }
      });

      proc.stderr.on('data', (chunk: Buffer) => {
        stderrChunkCount++;
        const text = chunk.toString();
        stderr += text;
        if (stderrChunkCount <= 3) {
          console.log(`[Whisper] stderr chunk #${stderrChunkCount} (${text.length} chars):`, text.slice(0, 300));
        }
      });

      proc.on('close', (code) => {
        console.log(`[Whisper] Process exited with code ${code}`);
        console.log(`[Whisper] Total stderr chunks: ${stderrChunkCount}, stderr length: ${stderr.length}, stdout length: ${stdoutData.length}`);
        console.log(`[Whisper] Segments parsed: ${segments.length}`);
        if (segments.length > 0) {
          console.log(`[Whisper] First segment: "${segments[0].text}" (${segments[0].fromMs}ms - ${segments[0].toMs}ms)`);
        }
        if (stderr.length > 0) {
          console.log(`[Whisper] Last 500 chars of stderr:`, stderr.slice(-500));
        }
        if (stdoutData.length > 0) {
          console.log(`[Whisper] First 500 chars of stdout:`, stdoutData.slice(0, 500));
        }
        if (code === 0) {
          resolve();
        } else {
          console.error(`[Whisper] Failed with code ${code}: ${stderr.slice(-300)}`);
          reject(new Error(stderr.slice(-500) || `whisper-cli exited with code ${code}`));
        }
      });

      proc.on('error', (err) => {
        console.error(`[Whisper] Spawn error:`, err.message);
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new Error('whisper.cpp binary not found.'));
        } else {
          reject(err);
        }
      });
    });
  } catch (err) {
    throw err;
  }

  if (segments.length === 0) {
    throw new Error(
      'whisper.cpp produced no transcription. ' +
      'The audio may be silent, or the selected language does not match the audio content.',
    );
  }

  console.log(`[Whisper] Done: ${segments.length} segments`);

  // Convert segments to TranscriptionWord[]
  const words: TranscriptionWord[] = [];
  for (const seg of segments) {
    const text = seg.text.trim();
    if (!text) continue;

    const tokens = text.match(/[\p{L}\p{N}'-]+/gu);
    if (!tokens || tokens.length === 0) continue;

    const segDurationMs = seg.toMs - seg.fromMs;
    const totalChars = tokens.reduce((s, t) => s + t.length, 0) || tokens.length;
    let cursorMs = seg.fromMs;

    for (const token of tokens) {
      const tokenDurationMs = Math.max(1, Math.round((segDurationMs * token.length) / totalChars));
      words.push({
        text: token,
        startMs: cursorMs,
        endMs: cursorMs + tokenDurationMs,
      });
      cursorMs += tokenDurationMs;
    }
  }

  const fullText = segments.map(s => s.text.trim()).filter(Boolean).join(' ');

  const durationMs = words.length > 0 ? words[words.length - 1].endMs : 0;

  if (onProgress) onProgress({ wordCount: words.length, estimatedProgress: 1 });

  return {
    fullText,
    durationMs,
    words,
    segments: segments.map(s => ({ text: s.text, startMs: s.fromMs, endMs: s.toMs })),
  };
}

// ── faster-whisper (Python bridge) ──

let resolvedPythonBin: string | null = null;
let fasterWhisperAvailable: boolean | null = null;

export async function checkFasterWhisperAvailable(): Promise<boolean> {
  if (fasterWhisperAvailable !== null) return fasterWhisperAvailable;

  const pythonCandidates = ['python', 'python3'];
  for (const candidate of pythonCandidates) {
    try {
      await new Promise<void>((resolve, reject) => {
        // Check both Python and faster-whisper import
        const proc = spawn(candidate, ['-c', 'import faster_whisper; print("ok")'], { stdio: 'pipe' });
        let out = '';
        proc.stdout.on('data', (d: Buffer) => { out += d.toString(); });
        proc.on('close', (code) => {
          if (code === 0 && out.includes('ok')) resolve();
          else reject();
        });
        proc.on('error', reject);
      });
      resolvedPythonBin = candidate;
      fasterWhisperAvailable = true;
      return true;
    } catch {
      // try next
    }
  }
  fasterWhisperAvailable = false;
  return false;
}

async function transcribeFasterWhisper(
  audioFilePath: string,
  language: SupportedLanguage,
  onProgress?: (progress: TranscriptionProgress) => void,
): Promise<TranscriptionResult> {
  const python = resolvedPythonBin ?? 'python';
  // Resolve script relative to project root (works in both dev and bundled Electron)
  let scriptPath = path.join(process.cwd(), 'server', 'faster_whisper_transcribe.py');
  try {
    await readFile(scriptPath);
  } catch {
    // Fallback: try resourcesPath for packaged Electron
    const rp = getResourcesPath();
    if (rp) {
      scriptPath = path.join(rp, 'server', 'faster_whisper_transcribe.py');
    }
  }
  const lang = mapLanguageLocal(language);

  // Resolve model dir (same logic as script path)
  let modelDir = path.join(process.cwd(), 'whisper-models');
  try {
    await stat(modelDir);
  } catch {
    // Fallback: try resourcesPath for packaged Electron
    const rp = getResourcesPath();
    if (rp) {
      modelDir = path.join(rp, 'whisper-models');
    }
  }

  const args = [
    scriptPath,
    audioFilePath,
    '--language', lang,
    '--model', 'small',
    '--model-dir', modelDir,
    '--device', 'cpu',
    '--compute-type', 'int8',
  ];

  // Bias simplified Chinese
  if (lang === 'zh') {
    args.push('--prompt', '以下是简体中文普通话的转录内容。请使用简体中文输出，避免使用繁体字。');
  }

  console.log(`[faster-whisper] Command: ${python} ${args.join(' ')}`);

  if (onProgress) onProgress({ wordCount: 0, estimatedProgress: 0 });

  return new Promise((resolve, reject) => {
    const proc = spawn(python, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    let stdout = '';

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });

    proc.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;

      // Parse progress JSON lines
      for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('{')) continue;
        try {
          const msg = JSON.parse(trimmed);
          if (msg.type === 'progress' && onProgress) {
            onProgress({
              wordCount: msg.wordCount ?? 0,
              estimatedProgress: msg.estimatedProgress ?? 0,
            });
          }
        } catch {
          // Not JSON, could be a log line
        }
      }
    });

    proc.on('close', (code) => {
      if (code !== 0) {
        console.error(`[faster-whisper] Failed with code ${code}: ${stderr.slice(-500)}`);
        reject(new Error(stderr.slice(-500) || `faster-whisper exited with code ${code}`));
        return;
      }

      try {
        const result = JSON.parse(stdout.trim()) as {
          fullText: string;
          durationMs: number;
          words: TranscriptionWord[];
          segments?: TranscriptionSegment[];
        };
        if (onProgress) onProgress({ wordCount: result.words.length, estimatedProgress: 1 });
        resolve({
          fullText: result.fullText,
          durationMs: result.durationMs,
          words: result.words,
          segments: result.segments ?? buildSegmentsFromWords(result.words),
        });
      } catch (err) {
        reject(new Error(`Failed to parse faster-whisper output (len=${stdout.length}): ${stdout.slice(-200)}`));
      }
    });

    proc.on('error', (err) => {
      console.error(`[faster-whisper] Spawn error:`, err.message);
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new Error('Python not found. Install Python 3 and faster-whisper.'));
      } else {
        reject(err);
      }
    });
  });
}

// ── Main API ──

// Merge consecutive words into segments when gap > 300ms
export function buildSegmentsFromWords(words: TranscriptionWord[]): TranscriptionSegment[] {
  if (words.length === 0) return [];
  const segs: TranscriptionSegment[] = [];
  let buf: TranscriptionWord[] = [];
  for (const w of words) {
    if (buf.length > 0 && w.startMs - buf[buf.length - 1].endMs > 300) {
      segs.push({
        text: buf.map(w2 => w2.text).join(' '),
        startMs: buf[0].startMs,
        endMs: buf[buf.length - 1].endMs,
      });
      buf = [];
    }
    buf.push(w);
  }
  if (buf.length > 0) {
    segs.push({
      text: buf.map(w => w.text).join(' '),
      startMs: buf[0].startMs,
      endMs: buf[buf.length - 1].endMs,
    });
  }
  return segs;
}

export type TranscriptionBackend = 'auto' | 'local' | 'azure';

export async function transcribeAudioFile(
  audioFilePath: string,
  language: 'EN' | 'FR' | 'ZH' | 'auto',
  speechKey?: string,
  speechRegion?: string,
  onProgress?: (progress: TranscriptionProgress) => void,
  backend: TranscriptionBackend = 'auto',
): Promise<TranscriptionResult> {
  const useAzure = backend === 'azure';
  const useLocal = backend === 'local' || backend === 'auto';

  if (!useAzure && useLocal) {
    const fwOk = await checkFasterWhisperAvailable();
    if (fwOk) {
      console.log(`[Transcription] Using faster-whisper (lang=${language})`);
      return transcribeFasterWhisper(audioFilePath, language, onProgress);
    }

    const whisperOk = await checkWhisperAvailable();
    if (whisperOk) {
      console.log(`[Transcription] Using local whisper.cpp (lang=${language})`);
      return transcribeLocal(audioFilePath, language, onProgress);
    }
  }

  if (useAzure || (!useLocal)) {
    if (speechKey && speechRegion) {
      console.log(`[Transcription] Using Azure (lang=${language})`);
      return transcribeAzure(audioFilePath, language, speechKey, speechRegion, onProgress);
    }
    if (backend === 'azure') {
      throw new Error(
        'Azure Speech credentials are not configured. Please add them in Settings.',
      );
    }
  }

  throw new Error(
    'No transcription backend available. ' +
    'Install faster-whisper (pip install faster-whisper), set up whisper.cpp, or provide Azure Speech credentials.',
  );
}
