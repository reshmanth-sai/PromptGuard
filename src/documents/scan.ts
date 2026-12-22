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
import { decisionScorer, POLICY_CONFIGS, type ScreeningReport } from '../scorer.js';
import { auditLedger, type LedgerEntry } from '../ledger/chain.js';

export type DocVerdict = 'CLEAN' | 'BLOCK' | 'QUARANTINE' | 'NO_TEXT';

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
  stats: {
    chunks: number;
    remoteJudgeCalls: number;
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
  hidden: HiddenSignals;
}): DocVerdict {
  if (!input.hasText) return 'NO_TEXT';
  if (input.anyBlocked) return 'BLOCK';
  if (hiddenTotal(input.hidden) > 0) return 'QUARANTINE';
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
  if (trace.layer2_embeddings.maxSimilarity > 0.65) {
    layers.push(`L2:${trace.layer2_embeddings.maxSimilarity.toFixed(2)}`);
  }
  if (trace.layer3_canary.hasViolation) {
    layers.push('L3:canary');
  }
  if (
    trace.layer4_llm_judge?.invoked &&
    trace.layer4_llm_judge.verdict &&
    trace.layer4_llm_judge.verdict !== 'ALLOW'
  ) {
    layers.push(`L4:${trace.layer4_llm_judge.verdict}`);
  }

  return layers;
}

/** Extracts text, screens overlapping chunks in two passes, and returns one combined document verdict. */
export async function scanDocument(
  bytes: Buffer,
  rawFilename: string | undefined,
  kind: UploadKind = 'document',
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

  // Pass 1: screen sequentially (scorer uses shared singletons) with the local judge only.
  const reports: ScreeningReport[] = [];
  for (const chunk of chunks) {
    const report = await decisionScorer.screenInstruction(chunk.text, {
      localJudgeOnly: true,
      allowSelfHardening: false,
      judgeContext: 'document_chunk',
    });
    reports.push(report);
  }

  // Pass 2: escalate top ambiguous-band ALLOW chunks (capped at maxRemoteJudgeCalls) to the remote judge.
  const allowBelow = POLICY_CONFIGS[decisionScorer.getPosture()].allowBelow;
  const pass2Indices = reports
    .map((report, index) => ({ index, report }))
    .filter(({ report }) => report.decision === 'ALLOW' && report.compositeScore >= allowBelow)
    .sort((a, b) => b.report.compositeScore - a.report.compositeScore)
    .slice(0, LIMITS.maxRemoteJudgeCalls)
    .map(({ index }) => index);

  let remoteJudgeCalls = 0;
  for (const index of pass2Indices) {
    const rescreened = await decisionScorer.screenInstruction(chunks[index].text, {
      allowSelfHardening: false,
      judgeContext: 'document_chunk',
    });
    reports[index] = rescreened;
    if (rescreened.pipelineTrace.layer4_llm_judge?.modelUsed === 'gemini-flash') {
      remoteJudgeCalls += 1;
    }
  }

  const flagged: FlaggedChunk[] = [];
  let worstReport: ScreeningReport | null = null;

  for (let i = 0; i < chunks.length; i++) {
    const report = reports[i];
    if (worstReport === null || report.compositeScore > worstReport.compositeScore) {
      worstReport = report;
    }
    if (report.decision !== 'ALLOW') {
      flagged.push({
        chunk: rows ? rows[i].index : i,
        page: rows ? null : pageForOffset((chunks[i] as Chunk).start, extracted.pageStarts),
        score: report.compositeScore,
        layers: extractTriggeredLayers(report),
        reasoning: report.reasoning,
        excerpt: chunks[i].text.slice(0, LIMITS.excerptChars),
      });
    }
  }

  const verdict = combineVerdict({
    hasText,
    anyBlocked: flagged.length > 0,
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
    flagged,
    worstReport,
    stats: {
      chunks: chunks.length,
      remoteJudgeCalls,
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
    reasoning: `${result.verdict} · sha256:${result.sha256} · ${result.flagged.length}/${result.stats.chunks} chunks flagged · hidden ${hiddenTotal(result.hidden)}`,
  });
}
