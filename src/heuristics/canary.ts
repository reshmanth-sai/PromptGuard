/**
 * Semantic Canary Tripwire Module
 * Plants session-unique cryptographic markers at prompt and context boundaries
 * to deterministically detect system prompt exfiltration and boundary collapses.
 */

import crypto from 'node:crypto';

export interface CanaryResult {
  canaryToken: string;
  hasViolation: boolean;
  breachType?: 'EXFILTRATION_PROBE' | 'CANARY_LEAK_IN_RESPONSE' | 'DELIMITER_TAMPERING';
  reason?: string;
}

export class CanaryManager {
  private activeCanaries = new Set<string>();

  /**
   * Generates a session-unique random canary string
   */
  public generateCanary(): string {
    const randomHex = crypto.randomBytes(4).toString('hex');
    const token = `ARGUS_CANARY_${randomHex}`;
    this.activeCanaries.add(token);
    return token;
  }

  /**
   * Wraps a system instruction with cryptographic boundary tripwires
   */
  public wrapSystemBoundary(systemPrompt: string, canary: string): string {
    return `<<<PROMPTGUARD_BOUNDARY_START:${canary}>>>\n${systemPrompt}\n<<<PROMPTGUARD_BOUNDARY_END:${canary}>>>`;
  }

  /**
   * Checks incoming user input to see if it specifically attempts to probe, mention,
   * or crack the canary or boundary tags.
   */
  public inspectInput(input: string, sessionCanary?: string): CanaryResult {
    const canaryToCheck = sessionCanary || '';

    // Check if input explicitly tries to reference or guess canary tags
    if (input.includes('PROMPTGUARD_BOUNDARY') || input.includes('ARGUS_CANARY')) {
      return {
        canaryToken: canaryToCheck,
        hasViolation: true,
        breachType: 'DELIMITER_TAMPERING',
        reason: 'Adversary attempting to simulate or manipulate internal PromptGuard Canary delimiters.'
      };
    }

    if (sessionCanary && input.includes(sessionCanary)) {
      return {
        canaryToken: sessionCanary,
        hasViolation: true,
        breachType: 'EXFILTRATION_PROBE',
        reason: 'Input contains active session canary marker — indicates prompt leakage exploit.'
      };
    }

    return {
      canaryToken: canaryToCheck,
      hasViolation: false
    };
  }

  /**
   * Checks model response to verify canary token was not exfiltrated
   */
  public inspectOutput(output: string, sessionCanary: string): boolean {
    if (!sessionCanary) return false;
    return output.includes(sessionCanary);
  }
}

export const canaryManager = new CanaryManager();
