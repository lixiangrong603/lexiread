/**
 * Shared French text normalization utilities used by dictionary and verb index.
 */

/** Remove accents, normalize apostrophes, strip punctuation, lowercase. */
export function normalizeFrench(input: string): string {
  return input
    .replace(/\x02e/g, 'oe')
    .replace(/\x02E/g, 'OE')
    .replace(/œ/g, 'oe')
    .replace(/Œ/g, 'OE')
    .replace(/æ/g, 'ae')
    .replace(/Æ/g, 'AE')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’`´]/g, "'")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .trim();
}

/** Same as normalizeFrench but also strips remaining non-alphanumeric characters
 *  (used for compact dictionary lookup key matching). */
export function normalizeFrenchCompact(input: string): string {
  return normalizeFrench(input).replace(/[^\p{L}\p{N}]+/gu, '');
}
