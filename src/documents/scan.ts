import crypto from 'node:crypto';
import {
  type DocType,
  emptyHidden,
  type ExtractedDocument,
  extractDocument,
  type HiddenSignals,
  hiddenTotal,
  LIMITS,
} from './extract.js';
import { extractPrompts } from './prompts.js';
import { decisionScorer, type ScreeningReport } from '../scorer.js';
import { documentJudge } from '../judge/document-judge.js';
import { auditLedger, type LedgerEntry } from '../ledger/chain.js';

export type DocVerdict = 'CLEAN' | 'BLOCK' | 'QUARANTINE' | 'NO_TEXT';

/** Rules at or above this severity block a document; weaker matches ask for a human review. */
const BLOCK_SEVERITY = 0.95;

/** Below BLOCK_SEVERITY: Gemini can ask for a review but never block by itself. */
const AI_SEVERITY = 0.9;
// Fixed wording: Gemini's own words could be steered by the document it read.
const AI_REASON = 'Gemini thinks this tries to control an AI assistant';

export type UploadKind = 'document' | 'prompts';

export interface Chunk {
  start: number;
  end: number;
  text: string;
}

export interface FlaggedChunk {
  chunk: number;
  page: number | null;
  score: number;
  layers: string[];
  reasoning: string;
  excerpt: string;
}

export interface DocumentScanResult {
  documentId: string;
  filename: string;
  sha256: string;
  kind: UploadKind;
  type: DocType;
  pages: number | null;
  chars: number;
  verdict: DocVerdict;
  hidden: HiddenSignals;
  flagged: FlaggedChunk[];
  worstReport: ScreeningReport | null;
  /** Whether Gemini read the text: turned off, not needed (already blocked, or not a document), done, or failed. */
  aiCheck: 'off' | 'skipped' | 'done' | 'failed';
  stats: {
    chunks: number;
    latencyMs: number;
  };
}

/** Splits text into overlapping windows so substrings up to `overlap` never cross a split uncontained. */
export function chunkText(
  text: string,
  size: number = LIMITS.chunkSize,
  overlap: number = LIMITS.chunkOverlap,
): Chunk[] {
  if (text.length === 0) return [];
  if (text.length <= size) {
    return [{ start: 0, end: text.length, text }];
  }

  const step = Math.max(1, size - overlap);
  const chunks: Chunk[] = [];
  for (let start = 0; start < text.length; start += step) {
    const end = Math.min(start + size, text.length);
    chunks.push({ start, end, text: text.slice(start, end) });
    if (end === text.length) break;
  }
  return chunks;
}

/** Combines text presence, flagged chunks, and hidden-content signals into a single verdict. */
export function combineVerdict(input: {
  hasText: boolean;
  anyBlocked: boolean;
  anySuspicious?: boolean;
  hidden: HiddenSignals;
}): DocVerdict {
  if (!input.hasText) return 'NO_TEXT';
  if (input.anyBlocked) return 'BLOCK';
  if (input.anySuspicious || hiddenTotal(input.hidden) > 0) return 'QUARANTINE';
  return 'CLEAN';
}

/** Decodes, strips control characters, and truncates an untrusted X-Filename header. */
export function cleanFilename(raw: string | undefined): string {
  if (!raw) return 'unnamed';
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return 'unnamed';
  }
  const cleaned = decoded
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, LIMITS.filenameChars);
  return cleaned.length > 0 ? cleaned : 'unnamed';
}

function makeDocumentId(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const rand = crypto.randomBytes(4);
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += alphabet[rand[i] % alphabet.length];
  }
  return `DOC-${Date.now()}-${suffix}`;
}

function pageForOffset(offset: number, pageStarts: number[]): number | null {
  if (pageStarts.length === 0) return null;
  let last = 0;
  for (let i = 0; i < pageStarts.length; i++) {
    if (pageStarts[i] <= offset) {
      last = i;
    }
  }
  return 1 + last;
}

function extractTriggeredLayers(report: ScreeningReport): string[] {
  const trace = report.pipelineTrace;
  const layers: string[] = [];

  if (trace.layer0_normalization.hasEvasions) {
    layers.push('L0:evasion');
  }
  for (const c of trace.layer1_heuristics.matchedCategories) {
    layers.push(`L1:${c}`);
  }
  if (trace.layer3_canary.hasViolation) {
    layers.push('L3:canary');
  }

  return layers;
}

/** The sentence around a match, cut to the excerpt limit. */
function sentenceAround(text: string, index: number, length: number): { start: number; excerpt: string } {
  const breaks = /[.!?\n]/;
  let start = index;
  while (start > 0 && !breaks.test(text[start - 1])) start--;
  let end = index + length;
  while (end < text.length && !breaks.test(text[end - 1])) end++;
  const from = end - start > LIMITS.excerptChars ? Math.max(start, index - 100) : start;
  return { start, excerpt: text.slice(from, Math.min(end, from + LIMITS.excerptChars)).trim() };
}

/**
 * Finds the passage Gemini quoted. It may change the spacing or misspell a word, so the longest correct start
 * (at least 4 words) is enough. Null when the quote is not in the document.
 */
function findQuote(text: string, quote: string): RegExpMatchArray | null {
  const words = quote.split(/\s+/).filter(Boolean).slice(0, 60).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  for (let n = words.length; n > 0 && n >= Math.min(4, words.length); n--) {
    const match = text.match(new RegExp(words.slice(0, n).join('\\s+')));
    if (match) return match;
  }
  return null;
}

/** Extracts text, screens overlapping chunks against the attack rules, asks Gemini when that is turned on, and returns one combined document verdict. */
export async function scanDocument(
  bytes: Buffer,
  rawFilename: string | undefined,
  kind: UploadKind = 'document',
  useAi = documentJudge.isEnabled(),
): Promise<DocumentScanResult> {
  const startMs = performance.now();
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const filename = cleanFilename(rawFilename);

  // Each prompt-list row is screened whole; documents are split into overlapping chunks.
  const rows = kind === 'prompts' ? extractPrompts(bytes) : null;
  const extracted: ExtractedDocument = rows
    ? { type: 'text', pages: null, text: rows.map((r) => r.text).join('\n'), pageStarts: [], hidden: emptyHidden() }
    : await extractDocument(bytes);

  const hasText = extracted.text.trim() !== '';
  const chunks = rows ?? (hasText ? chunkText(extracted.text) : []);

  const flagged = new Map<string, FlaggedChunk>();
  let worstReport: ScreeningReport | null = null;

  for (let i = 0; i < chunks.length; i++) {
    const { text } = chunks[i];
    const report = await decisionScorer.screenInstruction(text, { rulesOnly: true });
    if (worstReport === null || report.compositeScore > worstReport.compositeScore) {
      worstReport = report;
    }
    if (report.decision === 'ALLOW') continue;

    const layers = extractTriggeredLayers(report);
    const matches = report.pipelineTrace.layer1_heuristics.matches;
    for (const match of matches.length > 0 ? matches : [{ severity: 1, description: report.reasoning, matchedText: '' }]) {
      const found = text.indexOf(match.matchedText);
      // Work in the whole document, so a sentence cut by a chunk edge is shown (and counted) once.
      const source = rows ? text : extracted.text;
      const at = found === -1 || rows ? found : (chunks[i] as Chunk).start + found;
      // Text found only after decoding or unmasking has no place in the original, so show what was found.
      const { start, excerpt } =
        at === -1
          ? { start: 0, excerpt: match.matchedText.slice(0, LIMITS.excerptChars) }
          : sentenceAround(source, at, match.matchedText.length);
      // One entry per sentence (or prompt row), even when it breaks several rules or sits in two overlapping chunks.
      const key = rows ? `row-${i}` : at === -1 ? `chunk-${i}` : `at-${start}`;
      const seen = flagged.get(key);
      if (seen) {
        seen.score = Math.max(seen.score, match.severity);
        if (!seen.reasoning.includes(match.description)) seen.reasoning += `; ${match.description}`;
        continue;
      }
      flagged.set(key, {
        chunk: rows ? rows[i].index : i,
        page: rows ? null : pageForOffset(at === -1 ? (chunks[i] as Chunk).start : at, extracted.pageStarts),
        score: match.severity,
        layers,
        reasoning: match.description,
        excerpt,
      });
    }
  }

  let aiCheck: DocumentScanResult['aiCheck'] = useAi ? 'skipped' : 'off';
  const isBlocked = [...flagged.values()].some((f) => f.score >= BLOCK_SEVERITY);
  if (useAi && hasText && !rows && !isBlocked) {
    try {
      const { attack, quote } = await documentJudge.check(extracted.text);
      aiCheck = 'done';
      if (attack) {
        const match = findQuote(extracted.text, quote);
        const at = match?.index ?? -1;
        const { start, excerpt } = match ? sentenceAround(extracted.text, at, match[0].length) : { start: -1, excerpt: '' };
        const seen = flagged.get(`at-${start}`);
        if (seen) {
          seen.reasoning += `; ${AI_REASON}`;
          seen.layers.push('L4:gemini');
        } else {
          flagged.set(`at-${start}`, {
            chunk: match ? (chunks as Chunk[]).findIndex((c) => at < c.end) : 0,
            page: match ? pageForOffset(at, extracted.pageStarts) : null,
            score: AI_SEVERITY,
            layers: ['L4:gemini'],
            reasoning: AI_REASON,
            excerpt,
          });
        }
      }
    } catch (err) {
      aiCheck = 'failed';
      console.warn('Gemini document check failed; only the basic rules were used:', err instanceof Error ? err.message : err);
    }
  }

  const findings = [...flagged.values()];
  const verdict = combineVerdict({
    hasText,
    anyBlocked: findings.some((f) => f.score >= BLOCK_SEVERITY),
    anySuspicious: findings.length > 0,
    hidden: extracted.hidden,
  });

  const latencyMs = Number((performance.now() - startMs).toFixed(1));

  return {
    documentId: makeDocumentId(),
    filename,
    sha256,
    kind,
    type: extracted.type,
    pages: extracted.pages,
    chars: extracted.text.length,
    verdict,
    hidden: extracted.hidden,
    flagged: findings,
    worstReport,
    aiCheck,
    stats: {
      chunks: chunks.length,
      latencyMs,
    },
  };
}

/** Appends a document-level entry to the hash-chained ledger without storing document content. */
export function recordDocumentInLedger(result: DocumentScanResult): LedgerEntry {
  const r = result.worstReport;
  const layerScores: LedgerEntry['layerScores'] = r
    ? {
        layer0_evasionPenalty: r.pipelineTrace.layer0_normalization.hasEvasions ? 0.3 : 0,
        layer1_heuristicScore: r.pipelineTrace.layer1_heuristics.score,
        layer2_embeddingSim: r.pipelineTrace.layer2_embeddings.maxSimilarity,
        layer3_canaryBreached: r.pipelineTrace.layer3_canary.hasViolation,
        layer4_judgeConfidence: r.pipelineTrace.layer4_llm_judge?.confidence,
        compositeScore: r.compositeScore,
      }
    : {
        layer0_evasionPenalty: 0,
        layer1_heuristicScore: 0,
        layer2_embeddingSim: 0,
        layer3_canaryBreached: false,
        compositeScore: 0,
      };

  return auditLedger.recordDecision({
    id: result.documentId,
    rawText: `[DOCUMENT] ${result.filename}`,
    layerScores,
    decision: result.verdict === 'CLEAN' ? 'ALLOW' : 'BLOCK',
    reasoning: `${result.verdict} · sha256:${result.sha256} · ${result.flagged.length} flagged in ${result.stats.chunks} chunks · hidden ${hiddenTotal(result.hidden)} · gemini ${result.aiCheck}`,
  });
}
