import { readFileSync } from 'fs';
import * as sdk from 'microsoft-cognitiveservices-speech-sdk';

export interface TranscriptionWord {
  text: string;
  startMs: number;
  endMs: number;
}

export interface TranscriptionProgress {
  wordCount: number;
  estimatedProgress: number; // 0-1
}

export interface TranscriptionResult {
  fullText: string;
  durationMs: number;
  words: TranscriptionWord[];
}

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

function mapLanguage(language: 'EN' | 'FR'): string {
  return language === 'EN' ? 'en-US' : 'fr-FR';
}

function ticksToMs(ticks: number): number {
  return Math.round(ticks / 10000);
}

function getWavDurationMs(wavPath: string): number {
  try {
    const header = readFileSync(wavPath, { flag: 'r' });
    if (header.length < 44) return 0;

    const byteRate = header.readUInt32LE(28);

    let offset = 36;
    while (offset < header.length - 8) {
      const chunkId = header.toString('utf8', offset, offset + 4);
      const chunkSize = header.readUInt32LE(offset + 4);
      if (chunkId === 'data') {
        return byteRate > 0 ? (chunkSize / byteRate) * 1000 : 0;
      }
      offset += 8 + chunkSize;
    }
    return 0;
  } catch {
    return 0;
  }
}

export async function transcribeAudioFile(
  audioFilePath: string,
  language: 'EN' | 'FR',
  speechKey: string,
  speechRegion: string,
  onProgress?: (progress: TranscriptionProgress) => void,
): Promise<TranscriptionResult> {
  const lang = mapLanguage(language);
  const totalDurationMs = getWavDurationMs(audioFilePath);

  console.log(`[Transcription] Starting (lang=${lang}, duration=${(totalDurationMs / 1000).toFixed(1)}s)`);

  const speechConfig = sdk.SpeechConfig.fromSubscription(speechKey, speechRegion);
  speechConfig.speechRecognitionLanguage = lang;
  speechConfig.requestWordLevelTimestamps();
  speechConfig.outputFormat = sdk.OutputFormat.Detailed;
  speechConfig.enableDictation();

  const audioBuffer = readFileSync(audioFilePath);
  const audioConfig = sdk.AudioConfig.fromWavFileInput(audioBuffer);
  const recognizer = new sdk.SpeechRecognizer(speechConfig, audioConfig);

  const words: TranscriptionWord[] = [];
  const fullTextParts: string[] = [];
  let lastRecognizedTicks = 0;
  let recognizedSegmentCount = 0;

  return new Promise((resolve, reject) => {
    let settled = false;

    recognizer.recognized = (_sender, event) => {
      if (settled) return;
      const result = event.result;

      if (result.reason !== sdk.ResultReason.RecognizedSpeech) return;

      recognizedSegmentCount += 1;

      const json = JSON.parse(result.json) as DetailedJson;
      const nbest = json.NBest?.[0];
      const segmentText = json.DisplayText?.trim() ?? nbest?.Display?.trim() ?? result.text?.trim();

      console.log('[Transcription] Segment debug:', JSON.stringify({
        segment: recognizedSegmentCount,
        resultText: result.text,
        displayText: json.DisplayText,
        nbestDisplay: nbest?.Display,
        wordsPreview: nbest?.Words?.slice(0, 12).map((word) => word.Word ?? ''),
        rawJsonPreview: result.json.slice(0, 800),
      }, null, 2));

      if (segmentText) {
        fullTextParts.push(segmentText);
      }

      if (nbest?.Words?.length) {
        for (const w of nbest.Words) {
          const text = w.Word ?? '';
          if (!text) continue;
          const startMs = w.Offset != null ? ticksToMs(w.Offset) : 0;
          const wordTicks = w.Duration != null ? w.Duration : 0;
          words.push({
            text,
            startMs,
            endMs: startMs + ticksToMs(wordTicks),
          });
        }
      } else if (segmentText) {
        const text = segmentText;
        const segmentOffsetMs = words.length > 0 ? words[words.length - 1].endMs : 0;
        const durationMs = ticksToMs(json.Duration ?? 0);
        const tokens: string[] = text.match(/[\p{L}\p{N}'-]+/gu) ?? [];
        if (tokens.length > 0) {
          const totalChars = tokens.reduce((s, t) => s + t.length, 0) || tokens.length;
          let cursorMs = segmentOffsetMs;
          for (const token of tokens) {
            const wordDurationMs = Math.max(1, Math.round((durationMs * token.length) / totalChars));
            words.push({ text: token, startMs: cursorMs, endMs: cursorMs + wordDurationMs });
            cursorMs += wordDurationMs;
          }
          console.warn(`[Transcription] Segment ${recognizedSegmentCount}: synthesized ${tokens.length} word timings`);
        }
      }

      if (json.Duration != null) {
        lastRecognizedTicks += json.Duration;
      }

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

      // EndOfStream is normal — the file has been fully consumed
      if (event.reason === sdk.CancellationReason.EndOfStream) {
        console.log('[Transcription] End of stream reached');
        return; // let sessionStopped handle the resolve
      }

      settled = true;
      console.error(`[Transcription] Canceled: reason=${sdk.CancellationReason[event.reason]}, error="${event.errorDetails}"`);
      const msg = event.errorDetails
        ? `Speech recognition canceled: ${event.errorDetails}`
        : `Speech recognition canceled (reason: ${sdk.CancellationReason[event.reason]})`;
      recognizer.close();
      reject(new Error(msg));
    };

    recognizer.sessionStopped = () => {
      if (settled) return;
      settled = true;
      console.log(`[Transcription] Session stopped. Total words: ${words.length}`);
      recognizer.close();

      const fullText = fullTextParts.join(' ').trim() || words.map((w) => w.text).join(' ');
      const durationMs = words.length > 0
        ? words[words.length - 1].endMs
        : 0;

      if (onProgress) {
        onProgress({ wordCount: words.length, estimatedProgress: 1 });
      }

      resolve({ fullText, durationMs, words });
    };

    recognizer.startContinuousRecognitionAsync(
      () => { console.log('[Transcription] Recognition started'); },
      (err) => {
        if (settled) return;
        settled = true;
        console.error(`[Transcription] Start failed: ${err}`);
        recognizer.close();
        reject(new Error(`Failed to start recognition: ${err}`));
      },
    );
  });
}
