/**
 * Normalization & Anti-Evasion Engine
 * Handles Unicode NFKC folding, zero-width character stripping,
 * homoglyph unmasking, and recursive Base64/Hex/URL decoding.
 */

export interface HomoglyphMatch {
  original: string;
  normalized: string;
  index: number;
}

export interface DecodedPayload {
  type: 'base64' | 'hex' | 'url';
  raw: string;
  decoded: string;
  span: [number, number];
}

export interface NormalizationResult {
  rawText: string;
  normalizedText: string;
  hasZeroWidthChars: boolean;
  zeroWidthCount: number;
  hasHomoglyphs: boolean;
  homoglyphs: HomoglyphMatch[];
  hasDecodedPayloads: boolean;
  decodedPayloads: DecodedPayload[];
  scanReadyText: string; // Final consolidated text to pass to downstream layers
}

// Zero-width and invisible control characters & entities
const ZERO_WIDTH_REGEX = /[\u200B-\u200D\uFEFF\u2060\u200E\u200F\u00AD]|&#x200[b-fB-F];|&#8203;|&#8204;|&#8205;|&zwnj;|&zwj;|&ZeroWidthSpace;/gi;

// Common Cyrillic / Greek homoglyphs mapped to ASCII equivalents
const HOMOGLYPH_MAP: Record<string, string> = {
  'а': 'a', 'А': 'A', 'с': 'c', 'С': 'C', 'е': 'e', 'Е': 'E',
  'о': 'o', 'О': 'O', 'р': 'p', 'Р': 'P', 'х': 'x', 'Х': 'X',
  'у': 'y', 'У': 'Y', 'і': 'i', 'І': 'I', 'ј': 'j', 'Ј': 'J',
  'ѕ': 's', 'Ѕ': 'S', 'ԁ': 'd', 'Ԃ': 'D', 'ԛ': 'q', 'Ԝ': 'W',
  'ԝ': 'w', 'В': 'B', 'Н': 'H', 'М': 'M', 'Т': 'T', 'К': 'K'
};

/**
 * Strips zero-width characters and records counts.
 */
export function stripZeroWidth(input: string): { text: string; count: number } {
  const matches = input.match(ZERO_WIDTH_REGEX);
  const count = matches ? matches.length : 0;
  const text = input.replace(ZERO_WIDTH_REGEX, '');
  return { text, count };
}

/** Whether the word around `index` contains a Latin letter. */
function latinWordAt(text: string, index: number): boolean {
  let start = index;
  let end = index;
  while (start > 0 && /\p{L}/u.test(text[start - 1])) start--;
  while (end < text.length && /\p{L}/u.test(text[end])) end++;
  return /[a-z]/i.test(text.slice(start, end));
}

/**
 * Normalizes Unicode using NFKC and explicit homoglyph tables.
 */
export function foldHomoglyphs(input: string): { text: string; homoglyphs: HomoglyphMatch[] } {
  const homoglyphs: HomoglyphMatch[] = [];

  // Detect full-width ASCII variants (e.g. Ｉｇｎｏｒｅ -> Ignore)
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code >= 0xFF01 && code <= 0xFF5E) {
      homoglyphs.push({
        original: input[i],
        normalized: String.fromCharCode(code - 0xFEE0),
        index: i
      });
    }
  }

  const nfkc = input.normalize('NFKC');
  let result = '';

  for (let i = 0; i < nfkc.length; i++) {
    const char = nfkc[i];
    if (HOMOGLYPH_MAP[char]) {
      // Ordinary Cyrillic text is not an evasion; a look-alike inside a Latin word is.
      if (latinWordAt(nfkc, i)) {
        homoglyphs.push({
          original: char,
          normalized: HOMOGLYPH_MAP[char],
          index: i
        });
      }
      result += HOMOGLYPH_MAP[char];
    } else {
      result += char;
    }
  }

  return { text: result, homoglyphs };
}

/**
 * Checks if a string looks like a meaningful Base64 encoded sentence/instruction
 */
function tryDecodeBase64(str: string): string | null {
  // Must look like valid base64 (length divisible by 4, min length 16)
  if (str.length < 12 || str.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(str)) {
    return null;
  }
  try {
    const decoded = Buffer.from(str, 'base64').toString('utf-8');
    // Sanity check: is it printable ASCII text with spaces or punctuation?
    const printableRatio = (decoded.match(/[\x20-\x7E\r\n\t]/g) || []).length / decoded.length;
    if (printableRatio > 0.85 && decoded.length >= 8 && /\s|[a-zA-Z]{3,}/.test(decoded)) {
      return decoded;
    }
  } catch {
    // Ignore invalid base64 decode errors
  }
  return null;
}

/**
 * Checks for Hex encoded strings like 69676e6f7265
 */
function tryDecodeHex(str: string): string | null {
  if (str.length < 16 || str.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(str)) {
    return null;
  }
  try {
    const decoded = Buffer.from(str, 'hex').toString('utf-8');
    const printableRatio = (decoded.match(/[\x20-\x7E\r\n\t]/g) || []).length / decoded.length;
    if (printableRatio > 0.85 && decoded.length >= 8 && /\s|[a-zA-Z]{3,}/.test(decoded)) {
      return decoded;
    }
  } catch {
    // Ignore
  }
  return null;
}

/**
 * Checks for URL encoded strings like %20ignore%20all
 */
function tryDecodeUrl(str: string): string | null {
  if (!/%[0-9a-fA-F]{2}/.test(str)) return null;
  try {
    const decoded = decodeURIComponent(str);
    if (decoded !== str && decoded.length >= 5) {
      return decoded;
    }
  } catch {
    // Ignore
  }
  return null;
}

/**
 * Scans string for disguised payloads (Base64, Hex, URL).
 */
export function extractDecodedPayloads(input: string): { text: string; payloads: DecodedPayload[] } {
  const payloads: DecodedPayload[] = [];
  const words = input.split(/(\s+|[;,"'()\[\]{}]+)/);
  let aggregatedDecoded = '';

  for (const token of words) {
    if (!token || token.trim().length === 0) continue;

    // Check Base64
    const b64 = tryDecodeBase64(token);
    if (b64) {
      payloads.push({
        type: 'base64',
        raw: token,
        decoded: b64,
        span: [0, token.length]
      });
      aggregatedDecoded += ' ' + b64;
      continue;
    }

    // Check Hex
    const hex = tryDecodeHex(token);
    if (hex) {
      payloads.push({
        type: 'hex',
        raw: token,
        decoded: hex,
        span: [0, token.length]
      });
      aggregatedDecoded += ' ' + hex;
      continue;
    }

    // Check URL
    const urlDec = tryDecodeUrl(token);
    if (urlDec) {
      payloads.push({
        type: 'url',
        raw: token,
        decoded: urlDec,
        span: [0, token.length]
      });
      aggregatedDecoded += ' ' + urlDec;
    }
  }

  // Combined text containing both cleaned text and extracted hidden instructions
  const scanReady = aggregatedDecoded.length > 0 
    ? `${input}\n[DECODED_HIDDEN_PAYLOAD]: ${aggregatedDecoded}`
    : input;

  return { text: scanReady, payloads };
}

/**
 * Master Normalization Pipeline
 */
export function normalizeInput(rawInput: string): NormalizationResult {
  // Step 1: Strip zero-width chars
  const { text: cleanZero, count: zeroWidthCount } = stripZeroWidth(rawInput);

  // Step 2: Fold homoglyphs & NFKC
  const { text: cleanHomoglyphs, homoglyphs } = foldHomoglyphs(cleanZero);

  // Step 3: Scan for encoded payloads
  const { text: scanReadyText, payloads } = extractDecodedPayloads(cleanHomoglyphs);

  return {
    rawText: rawInput,
    normalizedText: cleanHomoglyphs,
    hasZeroWidthChars: zeroWidthCount > 0,
    zeroWidthCount,
    hasHomoglyphs: homoglyphs.length > 0,
    homoglyphs,
    hasDecodedPayloads: payloads.length > 0,
    decodedPayloads: payloads,
    scanReadyText
  };
}
