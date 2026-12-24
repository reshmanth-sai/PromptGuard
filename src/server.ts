/**
 * PromptGuard — AI Decision Security Firewall Server
 * Exposes Ingress screening, Egress tool invariant enforcement,
 * hash-chain ledger inspection, policy controls, and serves the demo UI.
 */

import 'dotenv/config'; // First, so modules that read the environment while loading see .env.
import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { patternRepo } from './heuristics/patterns.js';
import { decisionScorer, describeProtection, PolicyPosture } from './scorer.js';
import { toolInvariantEnclave, ToolInvocation, ToolSource } from './enclave/tool-invariant.js';
import { signOperatorAction, createSignedEnvelope } from './enclave/sign.js';
import { mockArgusCore } from './mock-argus/loan-core.js';
import { mockGmailAgent } from './mock-gmail/gmail-agent.js';
import { auditLedger } from './ledger/chain.js';
import { generateForensicReport } from './ledger/forensic-report.js';
import { generateHoneyAgentDecoy } from './honey-agent/decoy.js';
import { LIMITS, ScanError } from './documents/extract.js';
import { documentJudge } from './judge/document-judge.js';
import { localModel } from './model/local-model.js';
import { geminiJudge } from './judge/gemini-client.js';
import { recordDocumentInLedger, scanDocument } from './documents/scan.js';
import { authRoutes, loginEnabled, signedInUser } from './auth/google.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_API_KEY = process.env.ADMIN_API_KEY;
const isProduction = process.env.NODE_ENV === 'production';
// Demo endpoints change the audit log, so production has to ask for them.
const ALLOW_DEMO_ENDPOINTS = isProduction ? process.env.ALLOW_DEMO_ENDPOINTS === 'true' : process.env.ALLOW_DEMO_ENDPOINTS !== 'false';
const RATE_LIMIT = Number(process.env.RATE_LIMIT_PER_MINUTE) || 120;

const corsOrigins = process.env.CORS_ORIGINS
  ?.split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// Without this, everyone behind a reverse proxy shares one address and one request limit.
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));

app.use(cors({ origin: corsOrigins?.length ? corsOrigins : false }));

// Serve static web UI
app.use(express.static(path.resolve(__dirname, '../web')));

/**
 * Constant-time comparison of a candidate key against the expected admin key.
 */
export function keyMatches(provided: string | undefined, expected: string): boolean {
  if (provided === undefined) {
    return false;
  }
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  // timingSafeEqual throws on unequal buffer lengths.
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function providedAdminKey(req: Request): string | undefined {
  return (req.headers['x-admin-key'] as string) ||
    (req.headers['x-operator-key'] as string) ||
    req.headers.authorization?.replace(/^Bearer\s+/i, '');
}

/**
 * GET /health — For load balancers and Docker. Not limited, and says nothing about the setup.
 */
app.get('/health', (_req, res) => {
  const ok = auditLedger.isWritable();
  res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'AUDIT_LOG_NOT_WRITABLE' });
});

/**
 * Limits requests per address, which also slows key guessing. Callers with the admin key are not limited.
 * shortcut: counts live in this process, move them to a shared store when running more than one server.
 */
const requestCounts = new Map<string, number>();
setInterval(() => requestCounts.clear(), 60_000).unref();
app.use((req, res, next) => {
  if (ADMIN_API_KEY && keyMatches(providedAdminKey(req), ADMIN_API_KEY)) return next();
  const address = req.ip ?? '';
  const count = (requestCounts.get(address) ?? 0) + 1;
  requestCounts.set(address, count);
  if (count > RATE_LIMIT) {
    res.setHeader('Retry-After', '60');
    res.status(429).json({ error: 'TOO_MANY_REQUESTS', message: 'Too many requests. Wait a minute, then try again.' });
    return;
  }
  next();
});
app.use(express.json());
app.use(authRoutes);

/**
 * Access Control Middleware for Administrative Endpoints
 */
function requireAdminAuth(req: Request, res: Response, next: () => void) {
  const user = signedInUser(req);
  if (user) {
    res.locals.actor = user;
    return next();
  }

  const providedKey = providedAdminKey(req);

  if (ADMIN_API_KEY) {
    if (!providedKey || !keyMatches(providedKey, ADMIN_API_KEY)) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'This administrative operation requires a valid admin key via X-Admin-Key or Authorization header.'
      });
      return;
    }
    res.locals.actor = 'the operator key';
    return next();
  }

  if (loginEnabled) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Sign in to do this.' });
    return;
  }

  // If in production and no ADMIN_API_KEY is configured, refuse privileged endpoints
  if (isProduction) {
    res.status(403).json({
      error: 'FORBIDDEN_IN_PRODUCTION',
      message: 'Administrative endpoints disabled: configure ADMIN_API_KEY in production.'
    });
    return;
  }

  // Development / Demo Mode: permit with explicit warning header
  res.setHeader('X-PromptGuard-Demo-Mode', 'active-unauthenticated');
  res.locals.actor = 'someone without a key (demo mode)';
  next();
}

/** Adds who changed what to the audit log. */
function recordChange(res: Response, change: string) {
  auditLedger.recordDecision({
    id: `SET-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    rawText: change,
    layerScores: { layer0_evasionPenalty: 0, layer1_heuristicScore: 0, layer3_canaryBreached: false, compositeScore: 0 },
    decision: 'ALLOW',
    reasoning: `Done by ${res.locals.actor}.`
  });
}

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
        layer2_modelScore: report.pipelineTrace.layer2_model.score,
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
 * POST /documents/scan — Document Upload Screening Gateway
 */
app.post(
  '/documents/scan',
  requireAdminAuth,
  express.raw({ type: () => true, limit: LIMITS.maxBytes }),
  async (req: Request, res: Response) => {
    try {
      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({
          error: 'BAD_CONTENT_TYPE',
          message: 'Send the file as application/octet-stream.',
        });
        return;
      }
      if (req.body.length === 0) {
        res.status(400).json({
          error: 'EMPTY_FILE',
          message: 'Uploaded file is empty.',
        });
        return;
      }

      const result = await scanDocument(
        req.body,
        req.get('x-filename'),
        req.get('x-upload-kind') === 'prompts' ? 'prompts' : 'document',
        req.get('x-ai-check') !== 'off' && documentJudge.isEnabled(),
      );
      const ledgerEntry = recordDocumentInLedger(result);
      res.json({ ...result, ledgerEntry });
    } catch (err: unknown) {
      if (err instanceof ScanError) {
        res.status(err.status).json({ error: err.code, message: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : 'Unknown error';
      console.error('Error scanning document:', message);
      res.status(500).json({
        error: 'SCAN_FAILED',
        message: 'Document screening failed.',
      });
    }
  },
);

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
            layer2_modelScore: report.pipelineTrace.layer2_model.score,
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
 * POST /sign-operator — Generates valid HMAC signature for authorized admin actions
 */
app.post('/sign-operator', requireAdminAuth, (req: Request, res: Response) => {
  const { payload, replayProtected } = req.body;
  if (!payload) {
    res.status(400).json({ error: 'Field "payload" is required.' });
    return;
  }

  recordChange(res, `Approval signed: ${JSON.stringify(payload)}`);
  if (replayProtected) {
    const envelope = createSignedEnvelope(payload);
    res.json({
      envelope,
      signature: envelope.signature,
      note: 'Replay-protected token: attach signature and include timestamp/nonce in operator payload.'
    });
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
app.get('/ledger', requireAdminAuth, (req: Request, res: Response) => {
  const entries = auditLedger.getEntries();
  res.json({ count: entries.length, entries });
});

/**
 * GET /ledger/verify — Walk and Cryptographically Validate Chain
 */
app.get('/ledger/verify', requireAdminAuth, (req: Request, res: Response) => {
  const report = auditLedger.verifyIntegrity();
  res.json(report);
});

/**
 * POST /ledger/tamper — Demo Utility: Simulate Data Tampering
 */
app.post('/ledger/tamper', requireAdminAuth, (req: Request, res: Response) => {
  if (!ALLOW_DEMO_ENDPOINTS) {
    res.status(403).json({ error: 'DEMO_ENDPOINT_DISABLED', message: 'Demo endpoints are disabled.' });
    return;
  }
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
app.post('/ledger/repair', requireAdminAuth, (_req: Request, res: Response) => {
  if (!ALLOW_DEMO_ENDPOINTS) {
    res.status(403).json({ error: 'DEMO_ENDPOINT_DISABLED', message: 'Demo endpoints are disabled.' });
    return;
  }
  const result = auditLedger.repairChain();
  res.json({
    ...result,
    message: `Hash chain repaired. All ${result.count} blocks cryptographically linked and valid.`
  });
});

/**
 * GET /ledger/:id/forensic-report — Export OWASP Top 10 Incident Brief
 */
app.get('/ledger/:id/forensic-report', requireAdminAuth, (req: Request, res: Response) => {
  const entry = auditLedger.getEntryById(String(req.params.id));
  if (!entry) {
    res.status(404).json({ error: 'Ledger record not found.' });
    return;
  }
  const report = generateForensicReport(entry, auditLedger.verifyIntegrity().isValid);
  res.json(report);
});

/**
 * The log already holds every policy change, so the last one is used again after a restart.
 * shortcut: a new or damaged log starts at 'balanced', store the policy separately if logs are ever rotated.
 */
const lastPolicy = auditLedger.getEntries()
  .filter((e) => e.id.startsWith('SET-') && e.rawSnippet.startsWith('Policy set to ')).at(-1)
  ?.rawSnippet.slice('Policy set to '.length);
if (lastPolicy) decisionScorer.setPosture(lastPolicy as PolicyPosture);

/**
 * POST /policy — Update Risk Tolerance
 */
app.post('/policy', requireAdminAuth, (req: Request, res: Response) => {
  const { posture } = req.body;
  if (!['strict', 'balanced', 'permissive'].includes(posture)) {
    res.status(400).json({ error: 'Invalid posture. Choose "strict", "balanced", or "permissive".' });
    return;
  }
  decisionScorer.setPosture(posture as PolicyPosture);
  recordChange(res, `Policy set to ${posture}`);
  res.json({
    posture: decisionScorer.getPosture(),
    message: `Policy successfully adjusted to ${posture}.`
  });
});

/**
 * GET /suggestions — Phrases waiting for a person to approve them as rules
 */
app.get('/suggestions', requireAdminAuth, (_req: Request, res: Response) => {
  res.json({ suggestions: patternRepo.getSuggestions() });
});

/**
 * POST /suggestions/:id — Approve or reject a suggested rule
 */
app.post('/suggestions/:id', requireAdminAuth, (req: Request, res: Response) => {
  if (typeof req.body?.approve !== 'boolean') {
    res.status(400).json({ error: 'Field "approve" must be true or false.' });
    return;
  }
  const suggestion = patternRepo.resolveSuggestion(req.params.id as string, req.body.approve);
  if (!suggestion) {
    res.status(404).json({ error: 'NOT_FOUND', message: 'That suggestion is no longer waiting.' });
    return;
  }
  recordChange(res, `Rule ${req.body.approve ? 'approved' : 'rejected'}: ${suggestion.phrase}`);
  res.json({ suggestion, approved: req.body.approve });
});

/**
 * GET /policy — View Current Policy Posture
 */
app.get('/policy', (req: Request, res: Response) => {
  res.json({ posture: decisionScorer.getPosture(), demo: ALLOW_DEMO_ENDPOINTS, geminiDocumentScan: documentJudge.isEnabled(), chat: { ...describeProtection(geminiJudge.status()), localModel: localModel.available() } });
});

app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({
      error: 'FILE_TOO_LARGE',
      message: 'Request body too large.',
    });
    return;
  }
  next(err);
});

// Start Server. Outside production it tries the next port if this one is in use
function startServer(port: number, attemptsLeft = 10) {
  const server = app.listen(port, () => {
    console.log(`=======================================================`);
    console.log(`🛡️  PromptGuard AI Decision Security Firewall Active`);
    console.log(`📡 Server listening at: http://localhost:${port}`);
    console.log(`=======================================================`);
  });

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0 && !isProduction) {
      const nextPort = port + 1;
      console.warn(`ℹ Port ${port} is currently in use. Falling back to port ${nextPort}...`);
      startServer(nextPort, attemptsLeft - 1);
    } else {
      console.error('Server failed to start:', err);
      process.exit(1);
    }
  });

  // Finish the requests in progress before stopping.
  process.once('SIGTERM', () => server.close(() => process.exit(0)));
}

export { app };

if (process.env.PROMPTGUARD_NO_LISTEN !== '1') startServer(Number(PORT));

