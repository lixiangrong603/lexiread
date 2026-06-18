import type { PageSegment } from '../types';

/**
 * Redistribute segment text boundaries proportionally when page text is edited.
 * Uses timing ratios to map old segment boundaries onto the new text.
 */
export function syncSegmentsToText(segments: PageSegment[], newText: string): PageSegment[] {
  if (segments.length === 0) return segments;

  const totalDur = segments[segments.length - 1].endMs - segments[0].startMs;
  const boundaries: number[] = [0];

  for (let i = 1; i < segments.length; i++) {
    const rawPos = Math.round((segments[i].startMs - segments[0].startMs) / totalDur * newText.length);
    let pos = rawPos;
    if (pos > 0 && pos < newText.length) {
      for (let d = 0; d < 20; d++) {
        if (pos + d < newText.length && newText[pos + d] === ' ') { pos = pos + d + 1; break; }
        if (pos - d > 0 && newText[pos - d] === ' ') { pos = pos - d; break; }
      }
    }
    boundaries.push(Math.max(boundaries[i - 1] + 1, Math.min(pos, newText.length)));
  }
  boundaries.push(newText.length);

  return segments.map((seg, i) => {
    const slice = newText.slice(boundaries[i], boundaries[i + 1]).trim();
    return { ...seg, text: slice || seg.text };
  });
}
