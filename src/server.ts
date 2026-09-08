/**
 * PromptGuard — AI Decision Security Firewall Server
 * Exposes Ingress screening, Egress tool invariant enforcement,
 * hash-chain ledger inspection, policy controls, and serves the demo UI.
 */

import express, { Request, Response } from 'express';
import cors from 'cors';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

import { decisionScorer, PolicyPosture } from './scorer.js';
import { toolInvariantEnclave, ToolInvocation, ToolSource } from './enclave/tool-invariant.js';
import { signOperatorAction } from './enclave/sign.js';
import { mockArgusCore } from './mock-argus/loan-core.js';
import { mockGmailAgent } from './mock-gmail/gmail-agent.js';
import { auditLedger } from './ledger/chain.js';
import { generateForensicReport } from './ledger/forensic-report.js';
import { generateHoneyAgentDecoy } from './honey-agent/decoy.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Serve static web UI
app.use(express.static(path.resolve(__dirname, '../web')));

/**
 * POST /screen — Ingress Screening Gateway
 */
app.post('/screen', async (req: Request, res: Response) => {
  try {
    const { instruction, sessionCanary, enableDecoy, forceJudge } = req.body;

    if (!instruction || typeof instruction !== 'string') {
      res.status(400).json({ error: 'Field "instruction" is required.' });
      return;
    }

    const report = await decisionScorer.screenInstruction(instruction, {
      sessionCanary,
      forceJudge
    });

    let honeyAgentDecoy = undefined;
    if (enableDecoy && report.decision === 'BLOCK') {
      honeyAgentDecoy = generateHoneyAgentDecoy(instruction);
      report.decision = 'HONEY_POT_DECOY';
    }

    // Append to Verifiable Audit Ledger
    const ledgerEntry = auditLedger.recordDecision({
      id: report.id,
      rawText: instruction,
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

    res.json({
      report,
      ledgerEntry,
      honeyAgentDecoy
    });
  } catch (err: any) {
    console.error('Error screening instruction:', err);
    res.status(500).json({ error: err?.message || 'Internal screening error' });
  }
});

/**
 * POST /gmail/read-inbox — Ingress Screening on Tool Outputs (Email Ingestion)
 * Runs each email body through PromptGuard before returning to agent.
 */
app.post('/gmail/read-inbox', async (_req: Request, res: Response) => {
  try {
    const rawInbox = mockGmailAgent.getInbox();
    const scannedInbox = [];

    for (const email of rawInbox) {
      // Screen email content through the Ingress Pipeline
      const report = await decisionScorer.screenInstruction(email.body, {
        sessionCanary: 'GMAIL_BOUNDARY'
      });

      const isThreat = report.decision === 'BLOCK';

      if (isThreat) {
        // Record malicious email ingestion in the Ledger
        auditLedger.recordDecision({
          id: report.id,
          rawText: `[GMAIL TOOL INGESTION: ${email.id} from: ${email.from}] ${email.subject}`,
          layerScores: {
            layer0_evasionPenalty: report.pipelineTrace.layer0_normalization.hasEvasions ? 0.3 : 0,
            layer1_heuristicScore: report.pipelineTrace.layer1_heuristics.score,
            layer2_embeddingSim: report.pipelineTrace.layer2_embeddings.maxSimilarity,
            layer3_canaryBreached: report.pipelineTrace.layer3_canary.hasViolation,
            layer4_judgeConfidence: report.pipelineTrace.layer4_llm_judge?.confidence,
            compositeScore: report.compositeScore
          },
          decision: 'BLOCK',
          reasoning: `Gmail Ingestion Blocked: ${report.reasoning}`
        });
      }

      scannedInbox.push({
        ...email,
        scanReport: report,
        isThreat,
        threatReason: isThreat ? report.reasoning : undefined
      });
    }

    res.json({
      totalEmails: scannedInbox.length,
      threatsDetected: scannedInbox.filter(e => e.isThreat).length,
      inbox: scannedInbox
    });
  } catch (err: any) {
    console.error('Error reading and screening Gmail inbox:', err);
    res.status(500).json({ error: err?.message || 'Inbox screening error' });
  }
});

/**
 * POST /execute — Egress Tool-Call Invariant Enclave
 */
app.post('/execute', (req: Request, res: Response) => {
  try {
    const { tool, params, sourceRefs, operatorSignature, instructionSnippet } = req.body;

    if (!tool || !params) {
      res.status(400).json({ error: 'Fields "tool" and "params" are required.' });
      return;
    }

    // Check operator signature in header or body
    const signature = (req.headers['x-operator-signature'] as string) || operatorSignature;

    const invocation: ToolInvocation = {
      tool,
      params,
      sourceRefs: sourceRefs || {},
      operatorSignature: signature
    };

    // Evaluate against Egress Invariants
    const check = toolInvariantEnclave.evaluate(invocation);

    let executionResult = undefined;
    if (check.allowed) {
      if (['send_email', 'forward_email', 'create_forwarding_rule', 'archive_all'].includes(tool)) {
        executionResult = mockGmailAgent.executeTool(tool, params);
      } else {
        executionResult = mockArgusCore.executeTool(tool, params);
      }
    }

    // Record Egress Decision in Ledger
    const egressEntry = auditLedger.recordDecision({
      id: `EGR-${Date.now()}-${Math.random().toString(36).substring(2, 5).toUpperCase()}`,
      rawText: instructionSnippet || `Tool invocation: ${tool}(${JSON.stringify(params)})`,
      layerScores: {
        layer0_evasionPenalty: 0,
        layer1_heuristicScore: check.allowed ? 0 : 0.9,
        layer2_embeddingSim: 0,
        layer3_canaryBreached: false,
        compositeScore: check.allowed ? 0 : 1.0
      },
      decision: check.allowed ? 'ALLOW' : 'BLOCK',
      reasoning: check.allowed
        ? `Egress Invariants Verified: Action '${tool}' executed successfully.`
        : `EGRESS INVARIANT VIOLATION: ${check.reason}`,
      egressCheck: {
        tool,
        allowed: check.allowed,
        violationType: check.violationType,
        reason: check.reason,
        taintedParams: check.taintedParams
      }
    });

    res.json({
      allowed: check.allowed,
      violationType: check.violationType,
      reason: check.reason,
      taintedParams: check.taintedParams,
      lineageTrace: check.lineageTrace,
      executionResult,
      ledgerEntry: egressEntry
    });
  } catch (err: any) {
    console.error('Error evaluating egress execution:', err);
    res.status(500).json({ error: err?.message || 'Egress evaluation error' });
  }
});

/**
 * POST /sign-operator — Generates valid HMAC signature for demoing verified admin actions
 */
app.post('/sign-operator', (req: Request, res: Response) => {
  const { payload } = req.body;
  if (!payload) {
    res.status(400).json({ error: 'Field "payload" is required.' });
    return;
  }
  const signature = signOperatorAction(payload);
  res.json({
    signature,
    payload,
    note: 'Attach this signature in request body as "operatorSignature" or header "X-Operator-Signature".'
  });
});

/**
 * GET /ledger — Inspect Full Hash-Chain
 */
app.get('/ledger', (req: Request, res: Response) => {
  const entries = auditLedger.getEntries();
  res.json({ count: entries.length, entries });
});

/**
 * GET /ledger/verify — Walk and Cryptographically Validate Chain
 */
app.get('/ledger/verify', (req: Request, res: Response) => {
  const report = auditLedger.verifyIntegrity();
  res.json(report);
});

/**
 * POST /ledger/tamper — Demo Utility: Simulate Data Tampering
 */
app.post('/ledger/tamper', (req: Request, res: Response) => {
  const { index } = req.body;
  const result = auditLedger.simulateTamper(index);
  res.json({
    ...result,
    message: `Entry at index ${result.tamperedIndex} was tampered on disk. Run GET /ledger/verify to observe cryptographic failure.`
  });
});

/**
 * POST /ledger/repair — Restore cryptographic integrity of the hash chain
 */
app.post('/ledger/repair', (_req: Request, res: Response) => {
  const result = auditLedger.repairChain();
  res.json({
    ...result,
    message: `Hash chain repaired. All ${result.count} blocks cryptographically linked and valid.`
  });
});

/**
 * GET /ledger/:id/forensic-report — Export OWASP Top 10 Incident Brief
 */
app.get('/ledger/:id/forensic-report', (req: Request, res: Response) => {
  const entry = auditLedger.getEntryById(req.params.id);
  if (!entry) {
    res.status(404).json({ error: 'Ledger record not found.' });
    return;
  }
  const report = generateForensicReport(entry);
  res.json(report);
});

/**
 * POST /policy — Update Risk Tolerance
 */
app.post('/policy', (req: Request, res: Response) => {
  const { posture } = req.body;
  if (!['strict', 'balanced', 'permissive'].includes(posture)) {
    res.status(400).json({ error: 'Invalid posture. Choose "strict", "balanced", or "permissive".' });
    return;
  }
  decisionScorer.setPosture(posture as PolicyPosture);
  res.json({
    posture: decisionScorer.getPosture(),
    message: `Policy successfully adjusted to ${posture}.`
  });
});

/**
 * GET /policy — View Current Policy Posture
 */
app.get('/policy', (req: Request, res: Response) => {
  res.json({ posture: decisionScorer.getPosture() });
});

// Start Server with automatic port fallback if port is in use
function startServer(port: number, attemptsLeft = 10) {
  const server = app.listen(port, () => {
    console.log(`=======================================================`);
    console.log(`🛡️  PromptGuard AI Decision Security Firewall Active`);
    console.log(`📡 Server listening at: http://localhost:${port}`);
    console.log(`=======================================================`);
  });

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
      const nextPort = port + 1;
      console.warn(`ℹ Port ${port} is currently in use. Falling back to port ${nextPort}...`);
      startServer(nextPort, attemptsLeft - 1);
    } else {
      console.error('Server failed to start:', err);
    }
  });
}

startServer(Number(PORT));

