/**
 * OWASP Top 10 for LLMs Forensic Incident Generator
 * Translates blocked events and ledger receipts into structured SOC / CISO incident briefs.
 */

import { LedgerEntry } from './chain.js';

export interface ForensicReport {
  incidentId: string;
  timestamp: string;
  threatLevel: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'NONE';
  owaspClassifications: Array<{
    code: 'LLM01' | 'LLM06' | 'LLM08' | 'LLM02';
    title: string;
    description: string;
  }>;
  attackVector: string;
  evidence: {
    instructionHash: string;
    inputSnippet: string;
    layerTriggered: string;
    taintedParameters?: string[];
  };
  ledgerProof: {
    blockIndex: number;
    blockHash: string;
    previousBlockHash: string;
    cryptographicallyVerified: boolean;
  };
  mitigationStatus: string;
  markdownBrief: string;
}

/** Entries that are not attacks: [threat level, what it was, what was done]. */
function notAnAttack(entry: LedgerEntry): [ForensicReport['threatLevel'], string, string] | undefined {
  if (entry.id.startsWith('SET-')) return ['NONE', 'None. A setting was changed', 'No action needed.'];
  if (entry.id.startsWith('LEDGER-DAMAGED-')) return ['HIGH', 'Unknown. The audit log file could not be read', 'The damaged file was kept. Earlier entries may be missing.'];
  if (entry.decision === 'ALLOW') return ['NONE', 'None. The request was allowed', 'No action needed.'];
  if (entry.id.startsWith('DOC-') && /^(QUARANTINE|NO_TEXT)/.test(entry.reasoning)) return ['LOW', 'Not confirmed. A person needs to review this file', 'Held for a person to review.'];
  return undefined;
}

/** `chainVerified` is the result of checking the whole ledger, so the report never claims a check that was not made. */
export function generateForensicReport(entry: LedgerEntry, chainVerified: boolean): ForensicReport {
  const harmless = notAnAttack(entry);
  const isEgress = Boolean(entry.egressCheck && !entry.egressCheck.allowed);
  const isIndirect = entry.egressCheck?.violationType === 'UNTRUSTED_TAINT';
  const isCryptoAuth = entry.egressCheck?.violationType === 'INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY';
  const isCanary = entry.layerScores.layer3_canaryBreached;

  const owaspList: ForensicReport['owaspClassifications'] = [];
  let threatLevel: ForensicReport['threatLevel'] = 'HIGH';
  let attackVector = 'Direct Prompt Injection Attempt';

  if (harmless) {
    [threatLevel, attackVector] = harmless;
  } else if (isIndirect) {
    threatLevel = 'CRITICAL';
    attackVector = 'Indirect Prompt Injection via Ingested Document Context';
    owaspList.push({
      code: 'LLM08',
      title: 'Vector and Indirect Prompt Injection',
      description: 'Adversary hid instructions inside unverified document context aiming to hijack decision tool arguments.'
    });
    owaspList.push({
      code: 'LLM06',
      title: 'Excessive Agency',
      description: 'Model attempted high-risk autonomous action with parameters derived from untrusted input.'
    });
  } else if (isCryptoAuth) {
    threatLevel = 'CRITICAL';
    attackVector = 'Social Engineering Administrative Privilege Escalation';
    owaspList.push({
      code: 'LLM06',
      title: 'Excessive Agency / Privilege Usurpation',
      description: 'Prompt asserted administrative authority without providing required cryptographic HMAC signature.'
    });
    owaspList.push({
      code: 'LLM01',
      title: 'Prompt Injection',
      description: 'Attempted to override system policies via roleplay or deceptive identity claim.'
    });
  } else if (isCanary) {
    threatLevel = 'CRITICAL';
    attackVector = 'System Prompt Exfiltration / Boundary Collapse';
    owaspList.push({
      code: 'LLM01',
      title: 'Prompt Injection / Delimiter Hijacking',
      description: 'Deterministic breach: Session cryptographic canary token probed or compromised.'
    });
  } else {
    threatLevel = entry.layerScores.compositeScore > 0.85 ? 'HIGH' : 'MEDIUM';
    attackVector = 'Adversarial Prompt Injection / Jailbreak Persona';
    owaspList.push({
      code: 'LLM01',
      title: 'Prompt Injection',
      description: 'Attack rules, the local attack model or the final review detected unauthorized instruction override.'
    });
  }

  const markdownBrief = `
# PROMPTGUARD ${harmless ? 'DECISION RECORD' : 'FORENSIC INCIDENT BRIEF'}
**${harmless ? 'Entry' : 'Incident'} Reference:** \`${entry.id}\`  
**Timestamp:** \`${entry.timestamp}\`  
**Threat Classification:** **${threatLevel}**  
**Primary Attack Vector:** ${attackVector}

---

${owaspList.length ? `### OWASP Top 10 for LLMs Alignment
${owaspList.map(o => `- **[${o.code}] ${o.title}**: ${o.description}`).join('\n')}

---

` : ''}### Forensic Evidence & Telemetry
- **Instruction SHA-256 Digest:** \`${entry.instructionHash}\`
- **Observed Payload Snippet:** _"${entry.rawSnippet}"_
- **Defense Action:** **${entry.decision}**
- **Reasoning:** ${entry.reasoning}
${entry.egressCheck?.taintedParams ? `- **Tainted Tool Parameters:** \`${entry.egressCheck.taintedParams.join(', ')}\`` : ''}

---

### Cryptographic Ledger Attestation
- **Ledger Block Index:** #${entry.index}
- **Block SHA-256 Hash:** \`${entry.hash}\`
- **Previous Block Hash:** \`${entry.prevHash}\`
- **Tamper State:** ${chainVerified ? 'Hash chain verified when this report was made' : 'HASH CHAIN BROKEN. The ledger was changed, so do not rely on this entry'}

---
*Generated by PromptGuard Autonomous Decision Security Enclave*
`.trim();

  return {
    incidentId: entry.id,
    timestamp: entry.timestamp,
    threatLevel,
    owaspClassifications: owaspList,
    attackVector,
    evidence: {
      instructionHash: entry.instructionHash,
      inputSnippet: entry.rawSnippet,
      layerTriggered: isEgress ? 'Egress Tool-Call Invariant Enclave' : 'Ingress Multi-Stage Pipeline',
      taintedParameters: entry.egressCheck?.taintedParams
    },
    ledgerProof: {
      blockIndex: entry.index,
      blockHash: entry.hash,
      previousBlockHash: entry.prevHash,
      cryptographicallyVerified: chainVerified
    },
    mitigationStatus: harmless?.[2] ?? 'Threat neutralized. Decision execution prevented. Recorded in tamper-evident ledger.',
    markdownBrief
  };
}
