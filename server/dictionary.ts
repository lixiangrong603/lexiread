import path from 'path';
import { convert } from 'html-to-text';
import Mdict from 'mdict-ts';
import type { LookupResult } from '../src/types';
import { deconjugate } from './verbIndex';
import { normalizeFrench, normalizeFrenchCompact } from './frenchUtils';

const CJK_PATTERN = /[㐀-鿿]/;
const PART_OF_SPEECH_PATTERN = /^(?:v\.[a-z.\s,-]*|n\.[a-z.\s,-]*|adj\.|adv\.|pron\.|pr[ée]p\.|conj\.|interj\.|loc\.)/i;
const CONJUGATION_NOISE_PATTERN = /动词变位|提示：|变位方法：|^(?:INDICATIF|SUBJONCTIF|CONDITIONNEL|IMP[ÉE]RATIF|INFINITIF|PARTICIPE)\b/i;
const NUMBERED_SENSE_PATTERN = /^(?:\d+|[①②③④⑤⑥⑦⑧⑨⑩])\s*/;

interface DictionaryMatch {
  word: string;
  offset: number;
  size?: number;
}

interface ScoredDictionaryMatch {
  candidate: DictionaryMatch;
  score: number;
}

interface DictionaryLookupHit {
  result: LookupResult;
  score: number;
}

const NAVIGATION_TEXT_PATTERN = /^(?:返回顶部|回到顶部|回顶部|TOP|页首|页尾|滚动到顶部|scroll\s*to\s*top|back\s*to\s*top)$/i;

function extractEntryText(html: string) {
  // Some dictionaries (e.g. 英汉大词典) embed <body> that closes early,
  // causing html-to-text to ignore content after </body>.
  const sanitized = html
    .replace(/<body\b[^>]*>/gi, '')
    .replace(/<\/body\s*>/gi, '');
  const text = convert(sanitized, {
    wordwrap: false,
    selectors: [
      { selector: 'script', format: 'skip' },
      { selector: 'style', format: 'skip' },
      { selector: 'img', format: 'skip' },
      { selector: 'link', format: 'skip' },
      { selector: '.scbadd', format: 'skip' },
      { selector: '.words-yinbiao-word', format: 'skip' },
    ],
  });

  return text
    .replace(/ /g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function summarizeEntry(entryText: string) {
  const lines = entryText
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const partOfSpeechIndex = lines.findIndex((line) => PART_OF_SPEECH_PATTERN.test(line));

  // Include the POS line itself (stripping the POS prefix) plus lines after it
  const rawCandidateLines: string[] = [];
  if (partOfSpeechIndex >= 0) {
    const posLine = lines[partOfSpeechIndex].replace(PART_OF_SPEECH_PATTERN, '').trim();
    if (posLine) rawCandidateLines.push(posLine);
    rawCandidateLines.push(...lines.slice(partOfSpeechIndex + 1));
  } else {
    rawCandidateLines.push(...lines);
  }

  const candidateLines = rawCandidateLines
    .filter((line) => !CONJUGATION_NOISE_PATTERN.test(line))
    .filter((line) => !NAVIGATION_TEXT_PATTERN.test(line));

  const normalizeMeaningLine = (line: string) => line
    .replace(NUMBERED_SENSE_PATTERN, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const numberedMeaningLines = candidateLines
    .filter((line) => NUMBERED_SENSE_PATTERN.test(line) && CJK_PATTERN.test(line))
    .map(normalizeMeaningLine)
    .filter(Boolean);

  if (numberedMeaningLines.length > 0) {
    return numberedMeaningLines.slice(0, 3).join(' ').trim();
  }

  const meaningLines = candidateLines
    .filter((line) => CJK_PATTERN.test(line))
    .map(normalizeMeaningLine)
    .filter(Boolean);

  const summary = meaningLines.slice(0, 3).join(' ').trim();
  const fallback = candidateLines.slice(0, 4).join(' ');
  return summary || fallback;
}

function generateLigatureSearchKeys(word: string): string[] {
  if (!word) return [];
  const result: string[] = [];

  if (/oe/i.test(word)) {
    // Unicode œ ligature
    result.push(word.replace(/oe/gi, (m) => (m === 'oe' ? 'œ' : 'Œ')));
    // Robert-style: \x02 replaces the 'o' before 'e' (e.g. "coeur" → "c\x02eur")
    result.push(word.replace(/o(?=e)/gi, '\x02'));
  }
  if (/ae/i.test(word)) {
    result.push(word.replace(/ae/gi, (m) => (m === 'ae' ? 'æ' : 'Æ')));
  }

  // Reverse: ligature → separated letters
  if (/[œŒ]/.test(word)) result.push(word.replace(/œ/g, 'oe').replace(/Œ/g, 'OE'));
  if (/\x02/.test(word)) result.push(word.replace(/\x02e/gi, (m) => (m === '\x02e' ? 'oe' : 'OE')));

  return result;
}

function isDictionaryMatch(input: unknown): input is DictionaryMatch {
  if (!input || typeof input !== 'object') return false;
  const candidate = input as Partial<DictionaryMatch>;
  return typeof candidate.word === 'string' && typeof candidate.offset === 'number';
}

function scoreDictionaryMatch(candidate: DictionaryMatch, originalWord: string, normalizedWord: string) {
  const rawCandidate = candidate.word.trim();
  const rawCandidateLower = rawCandidate.toLowerCase();
  const originalWordLower = originalWord.trim().toLowerCase();
  const normalizedCandidate = normalizeFrench(rawCandidate);
  const compactNormalizedCandidate = normalizeFrenchCompact(rawCandidate);
  const compactNormalizedWord = normalizeFrenchCompact(originalWord);
  let score = 0;

  if (normalizedCandidate === normalizedWord) score += 100;
  if (compactNormalizedCandidate === compactNormalizedWord) score += 90;
  if (rawCandidateLower === originalWordLower) score += 60;

  if (score === 0 && normalizedWord.length >= 5 && normalizedCandidate.startsWith(normalizedWord)) {
    score += Math.max(10, 30 - (normalizedCandidate.length - normalizedWord.length) * 3);
  }

  if (score === 0 && normalizedCandidate.length >= 4 && normalizedWord.startsWith(normalizedCandidate)) {
    score += 20;
  }

  if (score > 0 && rawCandidate !== normalizedCandidate) score += 4;
  if (/[(),;]/.test(rawCandidate)) score -= 3;

  return score;
}

function dedupeLookupTerms(terms: string[], originalWord: string) {
  const seen = new Set<string>();
  const originalNormalized = normalizeFrench(originalWord);
  const result: string[] = [];

  for (const term of terms) {
    const cleaned = term.trim();
    if (!cleaned) continue;
    const normalized = normalizeFrench(cleaned);
    if (!normalized || normalized === originalNormalized || seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(cleaned);
  }

  return result;
}

function generateFrenchLemmaCandidates(word: string) {
  const base = word.trim().toLowerCase();
  if (!base) return [];

  const singularForms = new Set<string>([base]);
  if (base.endsWith('es') && base.length > 4) singularForms.add(base.slice(0, -1));
  if (base.endsWith('s') && base.length > 3) singularForms.add(base.slice(0, -1));

  const variants = new Set<string>();
  const addVariant = (value: string) => {
    const cleaned = value.trim();
    if (cleaned) variants.add(cleaned);
  };

  for (const singular of singularForms) {
    addVariant(singular);

    if (singular.endsWith('ante') || singular.endsWith('ente')) addVariant(singular.slice(0, -1));
    if (singular.endsWith('euse')) addVariant(`${singular.slice(0, -4)}eux`);
    if (singular.endsWith('trice')) addVariant(`${singular.slice(0, -5)}teur`);
    if (singular.endsWith('ive')) addVariant(`${singular.slice(0, -3)}if`);
    if (singular.endsWith('elle')) addVariant(`${singular.slice(0, -2)}`);
    if (singular.endsWith('enne')) addVariant(`${singular.slice(0, -2)}`);
    if (singular.endsWith('onne')) addVariant(`${singular.slice(0, -2)}`);
    if (singular.endsWith('tte')) addVariant(`${singular.slice(0, -2)}`);
    if (singular.endsWith('ère')) addVariant(`${singular.slice(0, -1)}`);
    if (singular.endsWith('ve')) addVariant(`${singular.slice(0, -2)}f`);
    if (singular.endsWith('ée') || singular.endsWith('ie') || singular.endsWith('ue')) addVariant(singular.slice(0, -1));
    if (singular.endsWith('e') && singular.length > 4) addVariant(singular.slice(0, -1));
  }

  return dedupeLookupTerms([...variants], word);
}

export class DictionaryService {
  private mdictInstance: any = null;
  private mddInstance: any = null;
  private static readonly DIRECT_MATCH_SCORE_THRESHOLD = 40;

  constructor(
    private mdxPath: string,
    private language: 'EN' | 'FR' = 'FR',
    private mddPath?: string
  ) {}

  async warmup(): Promise<void> {
    try {
      await this.getMdict();
    } catch (err) {
      console.error(`Dictionary warmup failed for ${this.mdxPath}:`, err);
    }
  }

  async lookup(word: string): Promise<LookupResult | null> {
    const normalizedWord = normalizeFrench(word);
    if (!normalizedWord) return null;

    const mdict = await this.getMdict();

    try {
      const direct = await this.lookupWordDirectly(word, normalizedWord, mdict);
      if (direct && (
        this.language !== 'FR' || direct.score >= DictionaryService.DIRECT_MATCH_SCORE_THRESHOLD
      )) {
        return direct.result;
      }

      if (this.language === 'FR') {
        for (const candidate of generateFrenchLemmaCandidates(word)) {
          const candidateNorm = normalizeFrench(candidate);
          const lemmaResult = await this.lookupWordDirectly(candidate, candidateNorm, mdict);
          if (lemmaResult) {
            return { ...lemmaResult.result, word };
          }
        }
      }

      if (this.language === 'FR') {
        const infinitives = await deconjugate(word);
        for (const infinitive of infinitives.slice(0, 5)) {
          const infNorm = normalizeFrench(infinitive);
          if (infNorm === normalizedWord) continue;
          const verbResult = await this.lookupWordDirectly(infinitive, infNorm, mdict);
          if (verbResult) {
            return { ...verbResult.result, word };
          }
        }
      }

      return direct?.result ?? null;
    } catch (err) {
      console.error('MDX Lookup error:', err);
      return null;
    }
  }

  private async initMdictInstance(mdictPath: string, label: string): Promise<any> {
    // @ts-ignore
    const instance = new Mdict(mdictPath);
    let attempts = 0;
    while (!instance.adaptKey && attempts < 50) {
      await new Promise(resolve => setTimeout(resolve, 50));
      attempts++;
    }
    if (!instance.adaptKey) {
      console.error(`${label} failed to initialize adaptKey after timeout`);
    }
    return instance;
  }

  private async getMdict() {
    if (!this.mdictInstance) {
      this.mdictInstance = await this.initMdictInstance(this.mdxPath, 'MDX Dictionary');
    }
    return this.mdictInstance;
  }

  private async getMdd() {
    if (!this.mddPath) return null;
    if (!this.mddInstance) {
      this.mddInstance = await this.initMdictInstance(this.mddPath, 'MDD Dictionary');
    }
    return this.mddInstance;
  }

  hasResources(): boolean {
    return !!this.mddPath;
  }

  async resolveResource(resourcePath: string): Promise<ArrayBuffer | null> {
    const mdd = await this.getMdd();
    if (!mdd) return null;
    try {
      const data = await (mdd as any).getWordList(resourcePath);
      if (Array.isArray(data)) return null;
      return data as ArrayBuffer;
    } catch {
      return null;
    }
  }

  private async lookupWordDirectly(
    word: string,
    normalizedWord: string,
    mdict: any
  ): Promise<DictionaryLookupHit | null> {
    try {
      const ligatureKeys = new Set([
        ...generateLigatureSearchKeys(word),
        ...generateLigatureSearchKeys(normalizedWord),
      ].filter((k) => k !== word && k !== normalizedWord));

      const [listOriginal, listNormalized, ...ligatureLists] = await Promise.all([
        word !== normalizedWord ? mdict.getWordList(word) : Promise.resolve([]),
        mdict.getWordList(normalizedWord),
        ...[...ligatureKeys].map((k) => mdict.getWordList(k)),
      ]);

      const seenOffsets = new Set<number>();
      const mergedList: unknown[] = [];
      for (const item of [
        ...(listOriginal || []),
        ...(listNormalized || []),
        ...ligatureLists.flatMap((l) => l || []),
      ]) {
        if (isDictionaryMatch(item)) {
          if (!seenOffsets.has(item.offset)) {
            seenOffsets.add(item.offset);
            mergedList.push(item);
          }
        } else {
          mergedList.push(item);
        }
      }

      let matched = findBestDictionaryMatch(mergedList, word, normalizedWord);

      // Fallback: the prefix search may land in a key block that doesn't contain
      // the desired headword (e.g. Robert encodes "cœur" as c\x02eur which sorts
      // into a different Unicode block than "coeur").  Load neighbouring blocks
      // and scan them directly.
      if (!matched) {
        const neighborCandidates = await this.loadNeighborBlockCandidates(mdict, normalizedWord, seenOffsets);
        matched = findBestDictionaryMatch(neighborCandidates, word, normalizedWord);
      }

      if (!matched) return null;

      const resolvedEntry = await this.resolveDefinitionEntry(mdict, matched.candidate, word, normalizedWord);
      if (!resolvedEntry) return null;

      const text = extractEntryText(resolvedEntry.html);

      return {
        score: matched.score,
        result: {
          word,
          definition: summarizeEntry(text),
          example: '',
          example_translation: '',
          source: 'dictionary',
          details: resolvedEntry.html,
          matchedTerm: resolvedEntry.candidate.word,
        },
      };
    } catch {
      return null;
    }
  }

  /** Load the key-index block that contains `adaptedPhrase` plus its immediate
   *  neighbours, returning every valid DictionaryMatch across all three blocks. */
  private async loadNeighborBlockCandidates(
    mdict: any,
    normalizedWord: string,
    seenOffsets: Set<number>,
  ): Promise<DictionaryMatch[]> {
    try {
      const phrase = mdict.adaptKey(normalizedWord);
      const primary = mdict.reduce(mdict.KEY_INDEX, phrase);
      const indices = new Set([primary.index]);
      if (primary.index > 0) indices.add(primary.index - 1);
      if (primary.index + 1 < mdict.KEY_INDEX.length) indices.add(primary.index + 1);

      const results: DictionaryMatch[] = [];
      for (const idx of indices) {
        const block = mdict.KEY_INDEX[idx];
        if (!block) continue;
        const list = await mdict.loadKeys(block);
        for (const item of list) {
          if (isDictionaryMatch(item) && !seenOffsets.has(item.offset)) {
            seenOffsets.add(item.offset);
            results.push(item);
          }
        }
      }
      return results;
    } catch {
      return [];
    }
  }

  private async resolveDefinitionEntry(
    mdict: any,
    candidate: DictionaryMatch,
    originalWord: string,
    normalizedWord: string,
    visitedOffsets = new Set<number>()
  ): Promise<{ candidate: DictionaryMatch; html: string } | null> {
    if (visitedOffsets.has(candidate.offset)) return null;
    visitedOffsets.add(candidate.offset);

    const definition = await mdict.getDefinition(candidate.offset);
    if (!definition) return null;

    if (typeof definition === 'string') {
      return { candidate, html: definition };
    }

    if (Array.isArray(definition)) {
      const redirectedCandidate = findBestDictionaryMatch(definition, originalWord, normalizedWord, visitedOffsets);
      if (!redirectedCandidate) return null;
      return this.resolveDefinitionEntry(mdict, redirectedCandidate.candidate, originalWord, normalizedWord, visitedOffsets);
    }

    if (isDictionaryMatch(definition)) {
      return this.resolveDefinitionEntry(mdict, definition, originalWord, normalizedWord, visitedOffsets);
    }

    return null;
  }
}

function findBestDictionaryMatch(
  candidates: unknown[],
  originalWord: string,
  normalizedWord: string,
  ignoredOffsets = new Set<number>()
): ScoredDictionaryMatch | null {
  const rankedMatches = candidates
    .filter(isDictionaryMatch)
    .filter((candidate) => !ignoredOffsets.has(candidate.offset))
    .map((candidate) => ({
      candidate,
      score: scoreDictionaryMatch(candidate, originalWord, normalizedWord),
    }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.candidate.word.length - right.candidate.word.length);

  return rankedMatches[0] ?? null;
}

import type { DictionaryConfig } from '../electron/paths-types';

export interface DictionaryMeta {
  id: string;
  name: string;
  language: 'EN' | 'FR';
}

export class DictionaryRegistry {
  private services = new Map<string, { service: DictionaryService; config: DictionaryConfig }>();

  constructor(configs: DictionaryConfig[]) {
    for (const config of configs) {
      this.services.set(config.id, {
        service: new DictionaryService(config.mdxPath, config.language, config.mddPath),
        config,
      });
    }
  }

  list(language?: 'EN' | 'FR' | 'ZH' | 'auto'): DictionaryMeta[] {
    const result: DictionaryMeta[] = [];
    for (const [id, { config }] of this.services) {
      if (!language || config.language === language) {
        result.push({ id, name: config.name, language: config.language });
      }
    }
    return result;
  }

  async warmup(): Promise<void> {
    await Promise.all(
      [...this.services.values()].map(({ service }) => service.warmup())
    );
  }

  async lookup(word: string, dictionaryId: string): Promise<LookupResult | null> {
    const entry = this.services.get(dictionaryId);
    if (!entry) return null;
    return entry.service.lookup(word);
  }

  async lookupAll(word: string, language: 'EN' | 'FR'): Promise<Map<string, LookupResult | null>> {
    const results = new Map<string, LookupResult | null>();
    const dicts = this.list(language);
    for (const dict of dicts) {
      results.set(dict.id, await this.lookup(word, dict.id));
    }
    return results;
  }

  getDictionary(dictionaryId: string): DictionaryMeta | undefined {
    const entry = this.services.get(dictionaryId);
    if (!entry) return undefined;
    return { id: entry.config.id, name: entry.config.name, language: entry.config.language };
  }

  getDefaultId(language: 'EN' | 'FR' | 'ZH' | 'auto'): string | undefined {
    return this.list(language === 'auto' ? 'EN' : language)[0]?.id;
  }
}

// Backward-compatible default instance
const defaultMdPath = path.join(process.cwd(), 'data', '新法汉.mdx');
const defaultDictionary = new DictionaryService(defaultMdPath, 'FR');
export const lookupFrenchDictionary = (word: string) => defaultDictionary.lookup(word);
