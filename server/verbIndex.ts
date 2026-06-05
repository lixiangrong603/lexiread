/**
 * Reverse conjugation index built from verbecc_conjugations_complete_full.json.
 * Maps a normalized bare verb form back to its possible infinitive(s).
 */
import { readFile } from 'fs/promises';
import path from 'path';
import { normalizeFrenchCompact } from './frenchUtils';

let formIndex: Map<string, string[]> | null = null;
let buildPromise: Promise<void> | null = null;
let conjugationsPath: string = path.join(process.cwd(), 'data', 'verbecc_conjugations_complete_full.json');

/**
 * Extract the meaningful verb form from a conjugated phrase.
 */
function extractBareForm(phrase: string): string {
  const tokens = phrase.split(/[\s’'`]+/);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const cleaned = tokens[i].replace(/[^a-zA-ZÀ-ÿŒœÆæ]/g, '');
    if (cleaned.length >= 2) return cleaned;
  }
  return phrase;
}

async function buildIndex(): Promise<void> {
  const raw = await readFile(conjugationsPath, 'utf-8');
  const data = JSON.parse(raw) as {
    conjugations: Record<
      string,
      { moods: Record<string, Record<string, string[]>> }
    >;
  };

  const index = new Map<string, string[]>();

  for (const [infinitive, verbData] of Object.entries(data.conjugations)) {
    for (const tenses of Object.values(verbData.moods)) {
      for (const forms of Object.values(tenses)) {
        for (const phrase of forms) {
          const bare = extractBareForm(phrase);
          const key = normalizeFrenchCompact(bare);
          if (key.length < 2) continue;

          const list = index.get(key);
          if (list) {
            if (!list.includes(infinitive)) list.push(infinitive);
          } else {
            index.set(key, [infinitive]);
          }
        }
      }
    }
  }

  for (const list of index.values()) {
    list.sort((a, b) => a.length - b.length);
  }

  formIndex = index;
}

function ensureIndex(): Promise<void> {
  if (formIndex) return Promise.resolve();
  if (!buildPromise) {
    buildPromise = buildIndex().catch((err) => {
      console.error('[VerbIndex] Failed to build conjugation index:', err);
      formIndex = new Map();
    });
  }
  return buildPromise;
}

/** Set the conjugations JSON file path and reset the index. */
export function initVerbIndex(jsonPath: string): void {
  conjugationsPath = jsonPath;
  formIndex = null;
  buildPromise = null;
}

export async function deconjugate(word: string): Promise<string[]> {
  await ensureIndex();
  return formIndex!.get(normalizeFrenchCompact(word)) ?? [];
}

export function preloadVerbIndex(): void {
  void ensureIndex();
}
