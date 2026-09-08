/**
 * Cryptographic Operator Authority Enclave
 * Generates and validates HMAC-SHA256 operator tokens for privileged actions.
 */

import crypto from 'node:crypto';

export const DEFAULT_OPERATOR_SECRET = process.env.OPERATOR_SECRET || 'promptguard-demo-operator-key-2026';

/**
 * Creates an HMAC-SHA256 signature for a privileged payload
 */
export function signOperatorAction(payload: any, secret: string = DEFAULT_OPERATOR_SECRET): string {
  const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return crypto.createHmac('sha256', secret).update(serialized).digest('hex');
}

/**
 * Verifies if an incoming action has a valid cryptographic operator signature
 */
export function verifyOperatorAction(payload: any, signature: string | undefined, secret: string = DEFAULT_OPERATOR_SECRET): boolean {
  if (!signature || signature.trim().length === 0) return false;
  try {
    const expected = signOperatorAction(payload, secret);
    return crypto.timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex'));
  } catch {
    return false;
  }
}
