import type { TranscriptionSegment, TranscriptionWord } from './transcriptionService';

interface VttEntry {
  startMs: number;
  endMs: number;
  text: string;
}

function parseVttTimestamp(ts: string): number {
  const match = ts.match(/^(\d{2}):(\d{2}):(\d{2})\.(\d{3})$/);
  if (!match) return 0;
  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const s = parseInt(match[3], 10);
  const ms = parseInt(match[4], 10);
  return ((h * 3600 + m * 60 + s) * 1000) + ms;
}

function cleanVttText(text: string): string {
  return text
    // Remove inline timestamps like <00:00:00.480>
    .replace(/<\d{2}:\d{2}:\d{2}\.\d{3}>/g, '')
    // Remove opening/closing HTML-like tags: <c>, </c>, <b>, </b>, <i>, </i>, <u>, </u>, <v>, </v>
    .replace(/<\/?[cbiuv]>/gi, '')
    // Remove any remaining angle-bracket tags
    .replace(/<[^>]+>/g, '')
    // Remove sound effect notations like [musique], [applaudissements], [grognement]
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseVtt(content: string): VttEntry[] {
  const blocks = content.trim().replace(/\r\n/g, '\n').split(/\n\n+/);
  const entries: VttEntry[] = [];

  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length < 1) continue;

    if (lines[0].trim().startsWith('WEBVTT')) continue;

    const timingLine = lines.find(l => l.includes('-->'));
    if (!timingLine) continue;

    const timingMatch = timingLine.trim().match(/^(\S+)\s*-->\s*(\S+)/);
    if (!timingMatch) continue;

    const startMs = parseVttTimestamp(timingMatch[1]);
    const endMs = parseVttTimestamp(timingMatch[2]);

    const rawText = lines.slice(lines.indexOf(timingLine) + 1).join(' ');
    const text = cleanVttText(rawText);
    if (text) {
      entries.push({ startMs, endMs, text });
    }
  }

  return entries;
}

export interface VttResult {
  words: TranscriptionWord[];
  fullText: string;
  segments: TranscriptionSegment[];
}

function findOverlapTail(accumulated: string, incoming: string): number {
  // Find the longest suffix of accumulated that matches a prefix of incoming.
  // Compare word-by-word (case-insensitive) to handle punctuation variations.
  const accWords = accumulated.match(/[\p{L}\p{N}'-]+/gu) ?? [];
  const incWords = incoming.match(/[\p{L}\p{N}'-]+/gu) ?? [];
  const maxOverlap = Math.min(accWords.length, incWords.length);
  for (let n = maxOverlap; n >= 1; n--) {
    const accTail = accWords.slice(-n).join(' ').toLowerCase();
    const incHead = incWords.slice(0, n).join(' ').toLowerCase();
    if (accTail === incHead) {
      return n;
    }
  }
  return 0;
}

export function vttToTranscriptionWords(vttContent: string): VttResult {
  const entries = parseVtt(vttContent);

  const words: TranscriptionWord[] = [];
  const segments: TranscriptionSegment[] = [];
  let fullText = '';
  let lastEndMs = 0;

  for (const entry of entries) {
    const rawTokens = entry.text.match(/[\p{L}\p{N}'-]+/gu);
    const tokens: string[] = rawTokens ?? [];
    if (tokens.length === 0) continue;

    const overlapCount = findOverlapTail(fullText, entry.text);
    const newTokens = overlapCount > 0 ? tokens.slice(overlapCount) : tokens;
    if (newTokens.length === 0) continue;

    // Append non-overlapping portion of the original text (preserving punctuation).
    // Find where the overlap ends in the entry text by locating the (overlapCount)-th token.
    let segText: string;
    if (overlapCount > 0) {
      let tokenIdx = 0;
      let pos = 0;
      const wordRe = /[\p{L}\p{N}'-]+/gu;
      let match: RegExpExecArray | null;
      while ((match = wordRe.exec(entry.text)) !== null) {
        tokenIdx++;
        if (tokenIdx === overlapCount) {
          pos = match.index + match[0].length;
          break;
        }
      }
      segText = entry.text.slice(pos).trim();
      fullText += entry.text.slice(pos);
    } else {
      segText = entry.text;
      fullText += (fullText ? ' ' : '') + entry.text;
    }

    if (segText) {
      segments.push({ text: segText, startMs: entry.startMs, endMs: entry.endMs });
    }

    // Timing for new tokens
    const effectiveStartMs = Math.max(entry.startMs, lastEndMs);
    const totalChars = newTokens.reduce((s, t) => s + t.length, 0) || newTokens.length;
    const durationMs = Math.max(entry.endMs - effectiveStartMs, newTokens.length);

    let cursorMs = effectiveStartMs;
    for (const token of newTokens) {
      const charWeight = token.length / totalChars;
      const wordDurationMs = Math.max(1, Math.round(durationMs * charWeight));
      words.push({
        text: token,
        startMs: cursorMs,
        endMs: Math.min(cursorMs + wordDurationMs, entry.endMs),
      });
      cursorMs += wordDurationMs;
    }

    lastEndMs = entry.endMs;
  }

  return { words, fullText, segments };
}
