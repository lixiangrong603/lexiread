import path from 'path';
import { convert } from 'html-to-text';
import Mdict from 'mdict-ts';
import type { LookupResult } from '../src/types';
import { deconjugate } from './verbIndex';
import { normalizeFrench, normalizeFrenchCompact } from './frenchUtils';

const MD_PATH = path.join(process.cwd(), 'data', '新法汉.mdx');
const CJK_PATTERN = /[㐀-鿿]/;
const PART_OF_SPEECH_PATTERN = /^(?:v\.[a-z.\s,-]*|n\.[a-z.\s,-]*|adj\.|adv\.|pron\.|pr[ée]p\.|conj\.|interj\.|loc\.)/i;
const CONJUGATION_NOISE_PATTERN = /动词变位|提示：|变位方法：|^(?:INDICATIF|SUBJONCTIF|CONDITIONNEL|IMP[ÉE]RATIF|INFINITIF|PARTICIPE)\b/i;
const NUMBERED_SENSE_PATTERN = /^(?:\d+|[①②③④⑤⑥⑦⑧⑨⑩])\s*/;

let mdictInstance: any = null;

interface DictionaryMatch {
  word: string;
  offset: number;
  size?: number;
}

function extractEntryText(html: string) {
  const text = convert(html, {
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
  const candidateLines = (partOfSpeechIndex >= 0 ? lines.slice(partOfSpeechIndex + 1) : lines)
    .filter((line) => !CONJUGATION_NOISE_PATTERN.test(line));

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
  return summary || candidateLines.slice(0, 4).join(' ');
}

function isDictionaryMatch(input: unknown): input is DictionaryMatch {
  if (!input || typeof input !== 'object') {
    return false;
  }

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

  if (normalizedCandidate === normalizedWord) {
    score += 100;
  }

  if (compactNormalizedCandidate === compactNormalizedWord) {
    score += 90;
  }

  if (rawCandidateLower === originalWordLower) {
    score += 60;
  }

  if (score === 0 && normalizedWord.length >= 5 && normalizedCandidate.startsWith(normalizedWord)) {
    score += Math.max(10, 30 - (normalizedCandidate.length - normalizedWord.length) * 3);
  }

  if (score === 0 && normalizedCandidate.length >= 4 && normalizedWord.startsWith(normalizedCandidate)) {
    score += 20;
  }

  if (score > 0 && rawCandidate !== normalizedCandidate) {
    score += 4;
  }

  if (/[(),;]/.test(rawCandidate)) {
    score -= 3;
  }

  return score;
}

function findBestDictionaryMatch(
  candidates: unknown[],
  originalWord: string,
  normalizedWord: string,
  ignoredOffsets = new Set<number>()
) {
  const rankedMatches = candidates
    .filter(isDictionaryMatch)
    .filter((candidate) => !ignoredOffsets.has(candidate.offset))
    .map((candidate) => ({
      candidate,
      score: scoreDictionaryMatch(candidate, originalWord, normalizedWord),
    }))
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.candidate.word.length - right.candidate.word.length);

  return rankedMatches[0]?.candidate ?? null;
}

async function resolveDefinitionEntry(
  mdict: any,
  candidate: DictionaryMatch,
  originalWord: string,
  normalizedWord: string,
  visitedOffsets = new Set<number>()
): Promise<{ candidate: DictionaryMatch; html: string } | null> {
  if (visitedOffsets.has(candidate.offset)) {
    return null;
  }

  visitedOffsets.add(candidate.offset);

  const definition = await mdict.getDefinition(candidate.offset);
  if (!definition) {
    return null;
  }

  if (typeof definition === 'string') {
    return { candidate, html: definition };
  }

  if (Array.isArray(definition)) {
    const redirectedCandidate = findBestDictionaryMatch(definition, originalWord, normalizedWord, visitedOffsets);
    if (!redirectedCandidate) {
      return null;
    }
    return resolveDefinitionEntry(mdict, redirectedCandidate, originalWord, normalizedWord, visitedOffsets);
  }

  if (isDictionaryMatch(definition)) {
    return resolveDefinitionEntry(mdict, definition, originalWord, normalizedWord, visitedOffsets);
  }

  return null;
}

async function getMdict() {
  if (!mdictInstance) {
    // @ts-ignore
    mdictInstance = new Mdict(MD_PATH);
    let attempts = 0;
    while (!mdictInstance.adaptKey && attempts < 50) {
      await new Promise(resolve => setTimeout(resolve, 50));
      attempts++;
    }
    if (!mdictInstance.adaptKey) {
      console.error('MDX Dictionary failed to initialize adaptKey after timeout');
    }
  }
  return mdictInstance;
}

export async function lookupFrenchDictionary(word: string): Promise<LookupResult | null> {
  const normalizedWord = normalizeFrench(word);
  if (!normalizedWord) {
    return null;
  }

  const mdict = await getMdict();

  try {
    const direct = await lookupWordDirectly(word, normalizedWord, mdict);
    if (direct) return direct;

    const infinitives = await deconjugate(word);
    for (const infinitive of infinitives.slice(0, 5)) {
      const infNorm = normalizeFrench(infinitive);
      if (infNorm === normalizedWord) continue;
      const verbResult = await lookupWordDirectly(infinitive, infNorm, mdict);
      if (verbResult) {
        return { ...verbResult, word };
      }
    }

    return null;
  } catch (err) {
    console.error('MDX Lookup error:', err);
    return null;
  }
}

async function lookupWordDirectly(
  word: string,
  normalizedWord: string,
  mdict: any
): Promise<LookupResult | null> {
  try {
    const [listOriginal, listNormalized] = await Promise.all([
      word !== normalizedWord ? mdict.getWordList(word) : Promise.resolve([]),
      mdict.getWordList(normalizedWord),
    ]);

    const seenOffsets = new Set<number>();
    const mergedList: unknown[] = [];
    for (const item of [...(listOriginal || []), ...(listNormalized || [])]) {
      if (isDictionaryMatch(item)) {
        if (!seenOffsets.has(item.offset)) {
          seenOffsets.add(item.offset);
          mergedList.push(item);
        }
      } else {
        mergedList.push(item);
      }
    }

    const matched = findBestDictionaryMatch(mergedList, word, normalizedWord);
    if (!matched) return null;

    const resolvedEntry = await resolveDefinitionEntry(mdict, matched, word, normalizedWord);
    if (!resolvedEntry) return null;

    const text = extractEntryText(resolvedEntry.html);
    return {
      word,
      definition: summarizeEntry(text),
      example: '',
      example_translation: '',
      source: 'dictionary',
      details: resolvedEntry.html,
      matchedTerm: resolvedEntry.candidate.word,
    };
  } catch {
    return null;
  }
}
