import type { TranscriptionSegment, TranscriptionWord } from './transcriptionService';

interface SrtEntry {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
}

function parseSrtTimestamp(ts: string): number {
  // Format: "00:01:23,456" or "00:01:23.456"
  const match = ts.match(/^(\d{2}):(\d{2}):(\d{2})[,.](\d{3})$/);
  if (!match) return 0;
  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const s = parseInt(match[3], 10);
  const ms = parseInt(match[4], 10);
  return ((h * 3600 + m * 60 + s) * 1000) + ms;
}

export function parseSrt(content: string): SrtEntry[] {
  const blocks = content.trim().replace(/\r\n/g, '\n').split(/\n\n+/);
  const entries: SrtEntry[] = [];

  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length < 2) continue;

    const indexLine = lines[0].trim();
    const index = parseInt(indexLine, 10);
    if (isNaN(index)) continue;

    const timingMatch = lines[1].match(/^(\S+)\s*-->\s*(\S+)/);
    if (!timingMatch) continue;

    const startMs = parseSrtTimestamp(timingMatch[1]);
    const endMs = parseSrtTimestamp(timingMatch[2]);
    const text = lines.slice(2).join(' ').replace(/\s+/g, ' ').trim();

    if (text) {
      entries.push({ index, startMs, endMs, text });
    }
  }

  return entries;
}

export interface SrtResult {
  words: TranscriptionWord[];
  fullText: string;
  segments: TranscriptionSegment[];
}

export function srtToTranscriptionWords(srtContent: string): SrtResult {
  const entries = parseSrt(srtContent);
  const words: TranscriptionWord[] = [];
  const fullTextParts: string[] = [];
  const segments: TranscriptionSegment[] = [];

  for (const entry of entries) {
    const text = entry.text;
    fullTextParts.push(text);
    segments.push({ text, startMs: entry.startMs, endMs: entry.endMs });

    const rawTokens = text.match(/[\p{L}\p{N}'-]+/gu);
    const tokens: string[] = rawTokens ?? [];
    if (tokens.length === 0) continue;

    const totalChars = tokens.reduce((s, t) => s + t.length, 0) || tokens.length;
    const durationMs = Math.max(entry.endMs - entry.startMs, tokens.length);

    let cursorMs = entry.startMs;
    for (const token of tokens) {
      const charWeight = token.length / totalChars;
      const wordDurationMs = Math.max(1, Math.round(durationMs * charWeight));
      words.push({
        text: token,
        startMs: cursorMs,
        endMs: Math.min(cursorMs + wordDurationMs, entry.endMs),
      });
      cursorMs += wordDurationMs;
    }
  }

  return { words, fullText: fullTextParts.join('\n'), segments };
}
