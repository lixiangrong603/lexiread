/**
 * Reverse conjugation index built from verbecc_conjugations_complete_full.json.
 * Maps a normalized bare verb form back to its possible infinitive(s).
 */
import { readFile } from 'fs/promises';
import path from 'path';
import { normalizeFrenchCompact } from './frenchUtils';

const CONJUGATIONS_PATH = path.join(process.cwd(), 'data', 'verbecc_conjugations_complete_full.json');

let formIndex: Map<string, string[]> | null = null;
let buildPromise: Promise<void> | null = null;

/**
 * Extract the meaningful verb form from a conjugated phrase.
 * Returns the last alphabetic token:
 *   "j'abaisse"          → "abaisse"
 *   "tu as confirmé"     → "confirmé"
 *   "que j'aille"        → "aille"
 *   "abaissé"            → "abaissé"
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
  const raw = await readFile(CONJUGATIONS_PATH, 'utf-8');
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

  // Sort each list: shorter infinitives first (prefer base forms like "être" over longer ones)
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

/**
 * Returns possible infinitives for a given (possibly conjugated) French word.
 * Returns an empty array when the word is not found in the index.
 */
export async function deconjugate(word: string): Promise<string[]> {
  await ensureIndex();
  const key = normalizeFrenchCompact(word);
  return formIndex!.get(key) ?? [];
}

/**
 * Start building the index in the background at server startup
 * so the first real query doesn't incur the full load latency.
 */
export function preloadVerbIndex(): void {
  void ensureIndex();
}
