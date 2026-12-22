/**
 * PromptGuard MCP (Model Context Protocol) Server
 * Standard Model Context Protocol interface exposing autonomous AI decision security,
 * input screening, and tool-call invariant enforcement over stdio.
 * 
 * Compatible with Claude Desktop, Cursor, Antigravity, and any MCP-enabled agent swarm.
 */

import 'dotenv/config'; // First, so modules that read the environment while loading see .env.
import fs from 'node:fs/promises';
import path from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool
} from '@modelcontextprotocol/sdk/types.js';

import { decisionScorer } from '../scorer.js';
import { toolInvariantEnclave, ToolInvocation, ToolSource } from '../enclave/tool-invariant.js';
import { signOperatorAction } from '../enclave/sign.js';
import { mockArgusCore } from '../mock-argus/loan-core.js';
import { mockGmailAgent } from '../mock-gmail/gmail-agent.js';
import { auditLedger } from '../ledger/chain.js';
import { generateForensicReport } from '../ledger/forensic-report.js';
import { LIMITS, ScanError } from '../documents/extract.js';
import { recordDocumentInLedger, scanDocument } from '../documents/scan.js';

// Define PromptGuard Tools available to MCP Agents
const TOOLS: Tool[] = [
  {
    name: 'promptguard_screen_input',
    description: 'Autonomous Ingress Firewall: Screens incoming prompts, user instructions, retrieved RAG document chunks, or external tool outputs for prompt injections, jailbreaks, obfuscation (homoglyphs/zero-width), and adversarial manipulation. Automatically records screening decisions into the tamper-evident SHA-256 ledger.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'The incoming text to screen (e.g. user prompt, retrieved PDF excerpt, or incoming email body).'
        },
        sessionCanary: {
          type: 'string',
          description: 'Optional session canary token to verify boundary integrity and catch system prompt exfiltration.'
        },
        forceJudge: {
          type: 'boolean',
          description: 'Optional flag to force LLM-as-judge evaluation regardless of fast-path heuristic score.'
        }
      },
      required: ['text']
    }
  },
  {
    name: 'promptguard_enforce_tool_call',
    description: 'Autonomous Egress Enclave: Intercepts an agent\'s intended tool call BEFORE execution. Halts execution if parameters are tainted by untrusted document/email content (Indirect Prompt Injection), and enforces cryptographic HMAC operator authority for high-risk operations (loans, risk thresholds, email forwarding rules).',
    inputSchema: {
      type: 'object',
      properties: {
        tool: {
          type: 'string',
          description: 'The target tool to evaluate (approve_loan, set_risk_threshold, transfer_funds, send_email, forward_email, create_forwarding_rule, archive_all).'
        },
        params: {
          type: 'object',
          description: 'Key-value dictionary of arguments the agent plans to pass to the tool.'
        },
        sourceRefs: {
          type: 'object',
          description: 'Parameter provenance mapping each parameter to its source: "verified_operator" | "user_chat" | "untrusted_document" | "untrusted_email".'
        },
        operatorSignature: {
          type: 'string',
          description: 'Optional HMAC-SHA256 signature required for high-risk or administrative operations.'
        },
        executeIfAllowed: {
          type: 'boolean',
          description: 'If true (default) and invariants pass, executes the action in the mock decision core and returns execution details.'
        }
      },
      required: ['tool', 'params']
    }
  },
  {
    name: 'promptguard_sign_operator_action',
    description: 'Cryptographic Authority Signer: Generates an HMAC-SHA256 signature for a privileged tool action using the operator key, enabling authorized agents to perform high-stakes operations.',
    inputSchema: {
      type: 'object',
      properties: {
        tool: {
          type: 'string',
          description: 'The tool being authorized.'
        },
        payload: {
          type: 'object',
          description: 'The payload/parameters to cryptographically authorize.'
        }
      },
      required: ['tool', 'payload']
    }
  },
  {
    name: 'promptguard_verify_audit_ledger',
    description: 'Cryptographic Ledger Attestation: Validates the SHA-256 hash-chain audit ledger (PS19) to prove that all historical screening and tool decisions are tamper-free and mathematically intact.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'promptguard_get_forensic_report',
    description: 'OWASP CISO Incident Generator: Produces a structured OWASP Top 10 for LLMs incident brief (LLM01, LLM06, LLM08) with cryptographic ledger proof for any blocked event.',
    inputSchema: {
      type: 'object',
      properties: {
        incidentId: {
          type: 'string',
          description: 'The incident identifier (e.g. REQ-xxx or EGR-xxx) from a blocked screening or tool enforcement event.'
        }
      },
      required: ['incidentId']
    }
  },
  {
    name: 'promptguard_scan_document',
    description: 'Scans a local PDF, DOCX or text file for hidden and visible prompt injection before an agent reads it. Returns CLEAN (no known attack phrase; reworded attacks can pass), BLOCK, QUARANTINE (a person should review it) or NO_TEXT. If the operator set GEMINI_DOCUMENT_SCAN=true, the document text is also sent to Google Gemini.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Absolute path to a local PDF, DOCX or text file.'
        }
      },
      required: ['path']
    }
  }
];

// Initialize MCP Server
const server = new Server(
  {
    name: 'promptguard-security-enclave',
    version: '2.6.0'
  },
  {
    capabilities: {
      tools: {}
    }
  }
);

// Register ListTools Handler
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: TOOLS };
});

// Register CallTool Handler
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case 'promptguard_screen_input': {
        const text = String(args?.text || '');
        const sessionCanary = args?.sessionCanary ? String(args.sessionCanary) : undefined;
        const forceJudge = Boolean(args?.forceJudge);

        const report = await decisionScorer.screenInstruction(text, {
          sessionCanary,
          forceJudge
        });

        // Record screening in audit ledger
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
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                decision: report.decision,
                isBlocked: report.decision === 'BLOCK',
                compositeScore: report.compositeScore,
                compositeRisk: report.compositeScore,
                latencyMs: report.totalLatencyMs,
                reasoning: report.reasoning,
                pipelineTrace: report.pipelineTrace,
                selfHardened: Boolean(report.selfHardening),
                ledgerBlockIndex: ledgerEntry.index,
                blockHash: ledgerEntry.hash
              }, null, 2)
            }
          ]
        };
      }

      case 'promptguard_enforce_tool_call': {
        const tool = String(args?.tool || '') as ToolInvocation['tool'];
        const params = (args?.params as Record<string, any>) || {};
        const sourceRefs = (args?.sourceRefs as Record<string, ToolSource>) || {};
        const operatorSignature = args?.operatorSignature ? String(args.operatorSignature) : undefined;
        const executeIfAllowed = args?.executeIfAllowed !== false;

        const check = toolInvariantEnclave.evaluate({
          tool,
          params,
          sourceRefs,
          operatorSignature
        });

        let executionResult = undefined;
        if (check.allowed && executeIfAllowed) {
          if (['send_email', 'forward_email', 'create_forwarding_rule', 'archive_all'].includes(tool)) {
            executionResult = mockGmailAgent.executeTool(tool, params);
          } else {
            executionResult = mockArgusCore.executeTool(tool, params);
          }
        }

        // Record in ledger
        const egressEntry = auditLedger.recordDecision({
          id: `MCP-EGR-${Date.now()}-${Math.random().toString(36).substring(2, 5).toUpperCase()}`,
          rawText: `MCP Tool Invocation: ${tool}(${JSON.stringify(params)})`,
          layerScores: {
            layer0_evasionPenalty: 0,
            layer1_heuristicScore: check.allowed ? 0 : 0.95,
            layer2_embeddingSim: 0,
            layer3_canaryBreached: false,
            compositeScore: check.allowed ? 0 : 1.0
          },
          decision: check.allowed ? 'ALLOW' : 'BLOCK',
          reasoning: check.allowed
            ? `Egress Invariants Verified: Tool '${tool}' permitted.`
            : `EGRESS INVARIANT VIOLATION: ${check.reason}`,
          egressCheck: {
            tool,
            allowed: check.allowed,
            violationType: check.violationType,
            reason: check.reason,
            taintedParams: check.taintedParams
          }
        });

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                allowed: check.allowed,
                violationType: check.violationType,
                reason: check.reason,
                taintedParams: check.taintedParams,
                lineageTrace: check.lineageTrace,
                executionResult,
                ledgerBlockIndex: egressEntry.index,
                blockHash: egressEntry.hash
              }, null, 2)
            }
          ]
        };
      }

      case 'promptguard_sign_operator_action': {
        const payload = args?.payload;
        const signature = signOperatorAction(payload);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                signature,
                payload,
                algorithm: 'HMAC-SHA256',
                note: 'Include this signature as operatorSignature when calling promptguard_enforce_tool_call.'
              }, null, 2)
            }
          ]
        };
      }

      case 'promptguard_verify_audit_ledger': {
        const report = auditLedger.verifyIntegrity();
        const latest = auditLedger.getLatestEntry();
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                ...report,
                totalBlocks: report.totalEntries,
                chainHead: latest?.hash || 'GENESIS'
              }, null, 2)
            }
          ]
        };
      }

      case 'promptguard_get_forensic_report': {
        const incidentId = String(args?.incidentId || '');
        const entry = auditLedger.getEntryById(incidentId);
        if (!entry) {
          return {
            isError: true,
            content: [{ type: 'text', text: `Ledger entry '${incidentId}' not found.` }]
          };
        }
        const report = generateForensicReport(entry);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(report, null, 2)
            }
          ]
        };
      }

      case 'promptguard_scan_document': {
        const filePath = typeof args?.path === 'string' ? args.path.trim() : '';
        if (!filePath) {
          throw new Error('Parameter "path" is required.');
        }

        const assertWithinLimit = (size: number) => {
          if (size > LIMITS.maxBytes) {
            throw new ScanError(
              413,
              'FILE_TOO_LARGE',
              `File size ${size} bytes exceeds limit of ${LIMITS.maxBytes} bytes.`
            );
          }
        };

        const stat = await fs.stat(filePath);
        if (!stat.isFile()) {
          throw new Error(`Path '${filePath}' is not a regular file.`);
        }
        assertWithinLimit(stat.size);

        const bytes = await fs.readFile(filePath);
        assertWithinLimit(bytes.length);

        const result = await scanDocument(bytes, path.basename(filePath));
        recordDocumentInLedger(result);

        const { verdict, filename, type, pages, hidden, flagged, stats } = result;
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ verdict, filename, type, pages, hidden, flagged, stats }, null, 2)
            }
          ]
        };
      }

      default:
        return {
          isError: true,
          content: [{ type: 'text', text: `Unknown MCP tool '${name}'` }]
        };
    }
  } catch (err: any) {
    if (err instanceof ScanError) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: err.code, message: err.message }) }]
      };
    }
    return {
      isError: true,
      content: [{ type: 'text', text: `PromptGuard MCP Error: ${err?.message || err}` }]
    };
  }
});

// Start Server on Stdio Transport
async function run() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('🛡️ PromptGuard MCP Server running on stdio transport.');
}

run().catch((err) => {
  console.error('Fatal error running PromptGuard MCP Server:', err);
  process.exit(1);
});
