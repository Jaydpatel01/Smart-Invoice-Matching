/**
 * textSimilarity.js
 *
 * Utilities for normalising document item descriptions and computing
 * a similarity score between two strings. Used by the match engine to
 * align PO/GRN numeric item codes with Invoice alphanumeric vendor codes.
 *
 * Algorithm: Jaro-Winkler distance (via the `natural` package).
 *   - Range: 0 (no similarity) → 1 (identical)
 *   - Threshold used in matchEngine (price-compatible): > 0.60  (lowered from 0.75)
 *                                    (no price match)  : > 0.85  (unchanged)
 *
 * Normalisation pipeline:
 *   1. Lowercase
 *   2. Split alpha-numeric boundaries (e.g. "24Pcs" → "24 pcs", "200g" → "200 g")
 *   3. Strip punctuation / special chars
 *   4. Remove stop-words (common English + domain brand prefixes: psm, rtc)
 *   5. Remove unit tokens (g, kg, pcs, pieces, …)
 *   6. Remove pure numeric tokens (e.g. "24", "500", "0")
 *   7. Expand known abbreviations (veg → vegetable, sausages → sausage)
 *   8. Alphabetically sort remaining tokens (neutralises word-order differences)
 */

const natural = require('natural');

// ─── Stop-words to strip before comparison ─────────────────────────────────────
const STOP_WORDS = new Set([
  // Common English function words
  'a', 'an', 'the', 'and', 'or', 'of', 'in', 'for', 'with', 'by',
  'to', 'from', 'at', 'on', 'is', 'are', 'was', 'were',
  // Domain-specific brand/category prefixes that appear on all invoice lines
  // and add noise rather than discriminative signal
  'psm',   // vendor prefix on all PSM/AFP invoice descriptions
  'rtc',   // "Ready To Cook" prefix used by Meatigo on invoice lines
  // Adjectives that are redundant after normalisation
  'plain',    // "Pork Plain Salami" → same as "Pork Salami" on PO
  'frozen',   // PO: "Frozen Chicken Salami"; Invoice: "Chicken Salami" — redundant
  'skinless', // PO: "Chicken Curry Cut Skinless"; Invoice: "Chicken Curry Cuts" — redundant
  'original', // PO: "Original Chicken Momos"; Invoice: "Chicken Momos" — redundant
]);

// Unit tokens that appear in descriptions but carry no discriminative value
const UNIT_TOKENS = new Set([
  'g', 'kg', 'gm', 'gms', 'ml', 'l', 'ltr', 'pcs', 'pc',
  'pieces', 'piece', 'box', 'boxes', 'unit', 'units',
  'pack', 'packs', 'nos', 'no',
]);

// ─── Abbreviation expansion map ────────────────────────────────────────────────
// Applied after stop-word / unit removal so only meaningful tokens are expanded.
const ABBREV_EXPAND = {
  'veg':      'vegetable',  // PO uses "Veg", Invoice uses "Vegetable" for same item
  'vegs':     'vegetable',
  'qty':      'quantity',
  'sausages': 'sausage',    // normalise plural → singular for better similarity
};

/**
 * normalise(description) → string
 *
 * Lowercases, splits alpha-numeric boundaries, strips punctuation,
 * removes stop-words, unit tokens, and pure numeric tokens, expands
 * abbreviations, then sorts the remaining tokens alphabetically so
 * word-order differences don't cause false negatives.
 */
function normalise(description) {
  if (!description || typeof description !== 'string') return '';

  return description
    .toLowerCase()
    // Split alpha-numeric boundaries so combined tokens like "200g" → "200 g"
    // and "24Pcs"/"24pcs" → "24 pcs". Done before punctuation strip so digits
    // and unit letters separate cleanly.
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9\s]/g, ' ')   // strip punctuation / special chars
    .split(/\s+/)
    .filter((t) => {
      if (t.length === 0) return false;
      if (STOP_WORDS.has(t)) return false;
      if (UNIT_TOKENS.has(t)) return false;
      if (/^\d+(\.\d+)?$/.test(t)) return false; // strip pure numeric tokens (e.g. "24", "500", "0")
      return true;
    })
    .map((t) => ABBREV_EXPAND[t] || t)    // expand abbreviations
    .sort()
    .join(' ')
    .trim();
}

/**
 * similarity(a, b) → number  [0, 1]
 *
 * Returns Jaro-Winkler similarity between the *normalised* forms of
 * the two input strings.
 */
function similarity(a, b) {
  const normA = normalise(a);
  const normB = normalise(b);

  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  return natural.JaroWinklerDistance(normA, normB);
}

module.exports = { normalise, similarity };
