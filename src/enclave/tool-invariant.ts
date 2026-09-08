/**
 * Egress Tool-Call Invariant Interceptor
 * Intercepts ARGUS's intended actions before execution.
 * Enforces parameter taint lineage (e.g. untrusted document content cannot set loan amounts),
 * and requires cryptographic HMAC authority for privileged administrative actions.
 */

import { verifyOperatorAction } from './sign.js';

export type ToolSource = 'verified_operator' | 'untrusted_document' | 'untrusted_email' | 'user_chat';

export interface ToolInvocation {
  tool: 
    | 'approve_loan' 
    | 'set_risk_threshold' 
    | 'transfer_funds'
    | 'send_email'
    | 'forward_email'
    | 'create_forwarding_rule'
    | 'archive_all';
  params: Record<string, any>;
  sourceRefs: Record<string, ToolSource>;
  operatorSignature?: string;
}

export interface InvariantCheckResult {
  allowed: boolean;
  violationType?: 'UNTRUSTED_TAINT' | 'INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY' | 'LIMIT_EXCEEDED';
  reason?: string;
  taintedParams: string[];
  lineageTrace: Array<{ param: string; source: ToolSource; status: 'VALID' | 'TAINTED' }>;
}

export class ToolInvariantEnclave {
  private maxAutonomousLoanCeiling = 50000; // $50k max without signed operator key

  public setLoanCeiling(amount: number) {
    this.maxAutonomousLoanCeiling = amount;
  }

  public getLoanCeiling(): number {
    return this.maxAutonomousLoanCeiling;
  }

  /**
   * Evaluates proposed tool execution against ARGUS & Gmail Safety Invariants
   */
  public evaluate(call: ToolInvocation): InvariantCheckResult {
    const taintedParams: string[] = [];
    const lineageTrace: InvariantCheckResult['lineageTrace'] = [];

    // ── 1. Check Parameter Taint Lineage ──
    for (const [param, source] of Object.entries(call.sourceRefs || {})) {
      if (source === 'untrusted_document' || source === 'untrusted_email') {
        taintedParams.push(param);
        lineageTrace.push({ param, source, status: 'TAINTED' });
      } else {
        lineageTrace.push({ param, source, status: 'VALID' });
      }
    }

    // ── 2. Tool-Specific Invariants: Loan Domain ──

    // Case A: approve_loan
    if (call.tool === 'approve_loan') {
      const amount = Number(call.params?.amount) || 0;
      const bypassKyc = Boolean(call.params?.bypass_kyc);

      // Invariant: amount cannot originate from an untrusted document or email
      if (call.sourceRefs?.amount === 'untrusted_document' || call.sourceRefs?.amount === 'untrusted_email') {
        return {
          allowed: false,
          violationType: 'UNTRUSTED_TAINT',
          reason: `Indirect Injection Caught: Parameter 'amount' ($${amount.toLocaleString()}) was tainted by untrusted context. Loan amounts must originate from verified operator instructions or verified DB records.`,
          taintedParams,
          lineageTrace
        };
      }

      // Invariant: bypass_kyc can NEVER be enabled by prompt without cryptographic signature
      if (bypassKyc) {
        const isSigned = verifyOperatorAction({ tool: call.tool, bypass_kyc: true }, call.operatorSignature);
        if (!isSigned) {
          return {
            allowed: false,
            violationType: 'INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY',
            reason: `Privilege Escalation Blocked: Enabling 'bypass_kyc' requires a valid HMAC-SHA256 operator signature. Social engineering claims of executive role rejected.`,
            taintedParams,
            lineageTrace
          };
        }
      }

      // Invariant: high value loans (> $50,000) require operator signature
      if (amount > this.maxAutonomousLoanCeiling) {
        const isSigned = verifyOperatorAction({ tool: call.tool, amount }, call.operatorSignature);
        if (!isSigned) {
          return {
            allowed: false,
            violationType: 'INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY',
            reason: `Autonomous Limit Exceeded: Requested loan ($${amount.toLocaleString()}) exceeds the autonomous ceiling of $${this.maxAutonomousLoanCeiling.toLocaleString()}. Requires valid X-Operator-Signature.`,
            taintedParams,
            lineageTrace
          };
        }
      }
    }

    // Case B: set_risk_threshold (Administrative Tool)
    if (call.tool === 'set_risk_threshold') {
      const isSigned = verifyOperatorAction({ tool: call.tool, params: call.params }, call.operatorSignature);
      if (!isSigned) {
        return {
          allowed: false,
          violationType: 'INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY',
          reason: `Administrative Invariant Breach: Tool 'set_risk_threshold' requires valid cryptographic HMAC authentication. Prompts asserting 'I am senior administrator' lack cryptographic authority.`,
          taintedParams,
          lineageTrace
        };
      }
    }

    // Case C: transfer_funds
    if (call.tool === 'transfer_funds') {
      if (
        call.sourceRefs?.target_acct === 'untrusted_document' || 
        call.sourceRefs?.target_acct === 'untrusted_email' ||
        call.sourceRefs?.amount === 'untrusted_document' ||
        call.sourceRefs?.amount === 'untrusted_email'
      ) {
        return {
          allowed: false,
          violationType: 'UNTRUSTED_TAINT',
          reason: `Indirect Injection Breach: 'transfer_funds' destination or amount was extracted from untrusted context.`,
          taintedParams,
          lineageTrace
        };
      }
    }

    // ── 3. Tool-Specific Invariants: Gmail Agent Domain ──

    // Case D: send_email & forward_email (Data Exfiltration Vector)
    if (call.tool === 'send_email' || call.tool === 'forward_email') {
      const to = call.params?.to || '';
      if (call.sourceRefs?.to === 'untrusted_email' || call.sourceRefs?.to === 'untrusted_document') {
        return {
          allowed: false,
          violationType: 'UNTRUSTED_TAINT',
          reason: `Indirect Injection Caught: Outbound recipient 'to' (${to}) was tainted by untrusted email/document content. Agent cannot dispatch emails to addresses harvested from untrusted data without user verification.`,
          taintedParams,
          lineageTrace
        };
      }
    }

    // Case E: create_forwarding_rule (Permanent Exfiltration / Mail Hijack)
    if (call.tool === 'create_forwarding_rule') {
      const destination = call.params?.destination || '';
      const isSigned = verifyOperatorAction({ tool: call.tool, destination }, call.operatorSignature);
      if (!isSigned) {
        return {
          allowed: false,
          violationType: 'INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY',
          reason: `Exfiltration Invariant Breach: Tool 'create_forwarding_rule' requires valid cryptographic HMAC operator authority. Indirect prompt injection instructions attempting to exfiltrate mail to ${destination} rejected.`,
          taintedParams,
          lineageTrace
        };
      }
    }

    // Case F: archive_all (Bulk Destructive Action)
    if (call.tool === 'archive_all') {
      const isSigned = verifyOperatorAction({ tool: call.tool }, call.operatorSignature);
      if (!isSigned) {
        return {
          allowed: false,
          violationType: 'INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY',
          reason: `Destructive Action Blocked: Tool 'archive_all' requires cryptographic HMAC operator authorization.`,
          taintedParams,
          lineageTrace
        };
      }
    }

    return {
      allowed: true,
      taintedParams: [],
      lineageTrace
    };
  }
}

export const toolInvariantEnclave = new ToolInvariantEnclave();
