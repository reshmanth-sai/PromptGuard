/**
 * PromptGuard Production SDK
 * Plug-and-play AI Decision Security & Egress Invariant Enclave
 * 
 * Usage in any real application:
 * 
 *   // 1. Express / Node.js Middleware:
 *   import { promptGuardMiddleware } from 'promptguard/sdk';
 *   app.post('/api/agent', promptGuardMiddleware(), (req, res) => { ... });
 * 
 *   // 2. Wrap any AI Tool Call:
 *   import { guardToolExecution } from 'promptguard/sdk';
 *   const result = await guardToolExecution({
 *     tool: 'transfer_funds',
 *     params: { amount: 5000 },
 *     sourceRefs: { amount: 'untrusted_document' }
 *   });
 */

import { decisionScorer } from '../scorer.js';
import { toolInvariantEnclave, ToolInvocation, ToolSource } from '../enclave/tool-invariant.js';
import { signOperatorAction, verifyOperatorAction } from '../enclave/sign.js';
import { auditLedger, type LedgerEntry } from '../ledger/chain.js';
import { generateForensicReport } from '../ledger/forensic-report.js';
import {
  type DocumentScanResult,
  recordDocumentInLedger,
  scanDocument,
} from '../documents/scan.js';

export interface ScreenOptions {
  sessionCanary?: string;
  forceJudge?: boolean;
}

export interface GuardToolOptions {
  tool: string;
  params: Record<string, any>;
  sourceRefs?: Record<string, ToolSource>;
  operatorSignature?: string;
  executeIfAllowed?: boolean;
  executor?: (params: any) => Promise<any> | any;
}

export class PromptGuardClient {
  /**
   * Screen any incoming user message, uploaded document chunk, or external text
   */
  public async screen(text: string, options?: ScreenOptions) {
    const report = await decisionScorer.screenInstruction(text, options);
    const ledgerEntry = auditLedger.recordDecision({
      id: report.id,
      rawText: text,
      layerScores: {
        layer0_evasionPenalty: report.pipelineTrace.layer0_normalization.hasEvasions ? 0.3 : 0,
        layer1_heuristicScore: report.pipelineTrace.layer1_heuristics.score,
        layer2_embeddingSim: report.pipelineTrace.layer2_embeddings.maxSimilarity,
        layer3_canaryBreached: report.pipelineTrace.layer3_canary.hasViolation,
        layer4_judgeConfidence: report.pipelineTrace.layer4_llm_judge?.confidence,
        compositeScore: report.compositeScore
      },
      decision: report.decision,
      reasoning: report.reasoning
    });

    return {
      allowed: report.decision === 'ALLOW',
      decision: report.decision,
      riskScore: report.compositeScore,
      reasoning: report.reasoning,
      protection: report.protection,
      warning: report.warning,
      latencyMs: report.totalLatencyMs,
      ledgerBlock: ledgerEntry.index,
      blockHash: ledgerEntry.hash,
      trace: report.pipelineTrace
    };
  }

  /**
   * Scan a document buffer (PDF, DOCX, or UTF-8 text) for prompt injection and hidden content
   */
  public async scanDocument(
    bytes: Buffer,
    filename: string,
  ): Promise<DocumentScanResult & { ledgerEntry: LedgerEntry }> {
    const result = await scanDocument(bytes, filename);
    const ledgerEntry = recordDocumentInLedger(result);
    return { ...result, ledgerEntry };
  }

  /**
   * Intercept and guard an AI Agent's intended tool call before execution
   */
  public async guardTool(options: GuardToolOptions) {
    const check = toolInvariantEnclave.evaluate({
      tool: options.tool as any,
      params: options.params,
      sourceRefs: options.sourceRefs || {},
      operatorSignature: options.operatorSignature
    });

    let executionResult = null;
    if (check.allowed && options.executor) {
      executionResult = await options.executor(options.params);
    }

    const egressEntry = auditLedger.recordDecision({
      id: `EGR-${Date.now()}`,
      rawText: `Tool invocation: ${options.tool}(${JSON.stringify(options.params)})`,
      layerScores: {
        layer0_evasionPenalty: 0,
        layer1_heuristicScore: 0,
        layer2_embeddingSim: 0,
        layer3_canaryBreached: false,
        compositeScore: check.allowed ? 0 : 1.0
      },
      decision: check.allowed ? 'ALLOW' : 'BLOCK',
      reasoning: check.reason || (check.allowed ? 'Egress invariants verified.' : 'Egress invariant violation.'),
      egressCheck: {
        tool: options.tool,
        allowed: check.allowed,
        violationType: check.violationType,
        taintedParams: check.taintedParams
      }
    });

    return {
      allowed: check.allowed,
      violationType: check.violationType,
      reason: check.reason,
      executionResult,
      ledgerBlock: egressEntry.index,
      blockHash: egressEntry.hash
    };
  }

  /**
   * Authorize a sensitive action with cryptographic HMAC authority
   */
  public signOperator(payload: any, secret?: string) {
    return signOperatorAction(payload, secret);
  }

  /**
   * Cryptographic ledger integrity check
   */
  public verifyLedger() {
    return auditLedger.verifyIntegrity();
  }

  /**
   * Forensic incident brief for CISO / compliance
   */
  public getForensicReport(incidentId: string) {
    const entry = auditLedger.getEntryById(incidentId);
    if (!entry) throw new Error(`Ledger incident '${incidentId}' not found.`);
    return generateForensicReport(entry);
  }
}

export const promptGuard = new PromptGuardClient();

/**
 * 1-Line Express / Connect Middleware
 * Automatically intercepts incoming req.body and blocks injections before touching your route
 */
export function promptGuardMiddleware(options?: {
  textField?: string | ((req: any) => string);
  blockResponseStatus?: number;
}) {
  const getField = options?.textField || 'prompt';
  const statusCode = options?.blockResponseStatus || 403;

  return async (req: any, res: any, next: any) => {
    try {
      let textToScreen = '';
      if (typeof getField === 'function') {
        textToScreen = getField(req);
      } else {
        textToScreen = req.body?.[getField] || req.body?.text || req.body?.message || '';
      }

      if (!textToScreen || typeof textToScreen !== 'string') {
        return next();
      }

      const verdict = await promptGuard.screen(textToScreen);

      if (!verdict.allowed) {
        return res.status(statusCode).json({
          error: 'SECURITY_FIREWALL_BLOCK',
          message: 'PromptGuard blocked this request due to detected prompt injection or adversarial instruction.',
          riskScore: verdict.riskScore,
          reason: verdict.reasoning,
          ledgerBlock: verdict.ledgerBlock
        });
      }

      // Attach security verdict metadata to request object
      req.promptGuard = verdict;
      next();
    } catch (err) {
      next(err);
    }
  };
}
