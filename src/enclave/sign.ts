/**
 * Cryptographic Operator Authority Enclave
 * Generates and validates HMAC-SHA256 operator tokens for privileged actions.
 * Enforces replay protection (nonces and timestamp freshness).
 */

import crypto from 'node:crypto';

const isProduction = process.env.NODE_ENV === 'production';
if (isProduction && !process.env.OPERATOR_SECRET) {
  throw new Error('FATAL SECURITY ERROR: OPERATOR_SECRET environment variable must be set in production!');
}

export const DEFAULT_OPERATOR_SECRET = process.env.OPERATOR_SECRET || 'promptguard-demo-operator-key-2026';

if (!process.env.OPERATOR_SECRET) {
  console.warn('⚠️  [SECURITY WARNING] Using default demo operator secret. Set OPERATOR_SECRET in production.');
}

/**
 * Replay protection cache: tracks nonces within validity window to prevent replay attacks
 */
class ReplayCache {
  private seenNonces = new Map<string, number>();
  private defaultTtlMs = 5 * 60 * 1000; // 5 minutes

  public checkAndRecord(nonce: string, timestamp: number, maxAgeMs = this.defaultTtlMs): boolean {
    this.purgeExpired(maxAgeMs);
    const now = Date.now();
    if (Math.abs(now - timestamp) > maxAgeMs) {
      return false; // Expired
    }
    if (this.seenNonces.has(nonce)) {
      return false; // Replay detected
    }
    this.seenNonces.set(nonce, timestamp);
    return true;
  }

  public purgeExpired(maxAgeMs = this.defaultTtlMs): void {
    const cutoff = Date.now() - maxAgeMs;
    for (const [nonce, ts] of this.seenNonces.entries()) {
      if (ts < cutoff) {
        this.seenNonces.delete(nonce);
      }
    }
  }

  public clear(): void {
    this.seenNonces.clear();
  }
}

export const replayCache = new ReplayCache();

export interface SignedOperatorEnvelope {
  payload: any;
  timestamp: number;
  nonce: string;
  signature: string;
}

export interface VerifyOptions {
  secret?: string;
  maxAgeMs?: number;
  allowLegacyUnprotected?: boolean;
}

/**
 * Deterministic canonical JSON serialization ensuring cross-platform signature parity
 */
export function canonicalSerialize(obj: any): string {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj);
  }
  if (Array.isArray(obj)) {
    return '[' + obj.map(canonicalSerialize).join(',') + ']';
  }
  const keys = Object.keys(obj).sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalSerialize(obj[k])).join(',') + '}';
}

/**
 * Creates an HMAC-SHA256 signature for a privileged payload
 */
export function signOperatorAction(payload: any, secret: string = DEFAULT_OPERATOR_SECRET): string {
  const serialized = typeof payload === 'string' ? payload : canonicalSerialize(payload);
  return crypto.createHmac('sha256', secret).update(serialized).digest('hex');
}

/**
 * Creates a replay-resistant signed envelope with timestamp and unique nonce
 */
export function createSignedEnvelope(
  payload: any,
  secret: string = DEFAULT_OPERATOR_SECRET
): SignedOperatorEnvelope {
  const timestamp = Date.now();
  const nonce = crypto.randomBytes(16).toString('hex');
  const envelopeData = { payload, timestamp, nonce };
  const signature = signOperatorAction(envelopeData, secret);
  return {
    payload,
    timestamp,
    nonce,
    signature
  };
}

/**
 * Verifies if an incoming action has a valid cryptographic operator signature.
 * Enforces replay protection if timestamp or nonce are present.
 */
export function verifyOperatorAction(
  payload: any,
  signature: string | undefined,
  options?: VerifyOptions | string
): boolean {
  if (!signature || signature.trim().length === 0) return false;

  const secret = typeof options === 'string' ? options : (options?.secret || DEFAULT_OPERATOR_SECRET);
  const maxAgeMs = typeof options === 'object' && options.maxAgeMs ? options.maxAgeMs : 5 * 60 * 1000;

  try {
    let verificationPayload = payload;
    if (payload && typeof payload === 'object' && 'signature' in payload) {
      const { signature: _, ...rest } = payload;
      verificationPayload = rest;
    }

    // 1. Check if payload has replay protection metadata
    if (verificationPayload && typeof verificationPayload === 'object') {
      const ts = verificationPayload.timestamp || verificationPayload._pg_timestamp;
      const nonce = verificationPayload.nonce || verificationPayload._pg_nonce;

      if (ts !== undefined && nonce !== undefined) {
        // Enforce timestamp freshness and nonce uniqueness
        const valid = replayCache.checkAndRecord(String(nonce), Number(ts), maxAgeMs);
        if (!valid) {
          return false;
        }
      }
    }

    // 2. Recompute expected signature using canonical serialization
    const expectedCanonical = signOperatorAction(verificationPayload, secret);
    const sigBuffer = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expectedCanonical, 'hex');

    if (sigBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
      return true;
    }

    // 3. Fallback: check standard JSON.stringify for backward compatibility with legacy clients
    if (typeof payload === 'object') {
      const legacySerialized = JSON.stringify(payload);
      const expectedLegacy = crypto.createHmac('sha256', secret).update(legacySerialized).digest('hex');
      const expectedLegacyBuffer = Buffer.from(expectedLegacy, 'hex');
      if (sigBuffer.length === expectedLegacyBuffer.length && crypto.timingSafeEqual(sigBuffer, expectedLegacyBuffer)) {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}
