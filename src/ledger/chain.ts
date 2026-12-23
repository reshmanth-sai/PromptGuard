/**
 * Tamper-Evident SHA-256 Hash-Chained Audit Ledger
 * Records all Ingress screening decisions and Egress invariant evaluations.
 * Provides cryptographic verification and on-demand tamper simulation for demos.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export interface LedgerEntry {
  index: number;
  id: string;
  timestamp: string;
  instructionHash: string;
  rawSnippet: string;
  layerScores: {
    layer0_evasionPenalty: number;
    layer1_heuristicScore: number;
    layer2_modelScore?: number;
    layer3_canaryBreached: boolean;
    layer4_judgeConfidence?: number;
    compositeScore: number;
  };
  decision: 'ALLOW' | 'BLOCK' | 'HONEY_POT_DECOY';
  reasoning: string;
  egressCheck?: {
    tool: string;
    allowed: boolean;
    violationType?: string;
    reason?: string;
    taintedParams?: string[];
  };
  prevHash: string;
  hash: string;
}

export interface VerificationReport {
  isValid: boolean;
  totalEntries: number;
  brokenIndex?: number;
  expectedHash?: string;
  actualHash?: string;
  message: string;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LEDGER_PATH = process.env.LEDGER_PATH || path.resolve(__dirname, '../../data/ledger.json');
const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

export class AuditLedger {
  private chain: LedgerEntry[] = [];

  constructor() {
    this.loadChain();
  }

  private loadChain() {
    if (!fs.existsSync(LEDGER_PATH)) {
      this.chain = [];
      this.saveChain();
      return;
    }
    try {
      const chain = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf-8'));
      if (!Array.isArray(chain)) throw new Error('not a list of entries');
      this.chain = chain;
    } catch (err) {
      this.setAsideDamagedFile(err);
    }
  }

  /** Never overwrites a log it cannot read: the file is kept, and the entries still in memory carry on. */
  private setAsideDamagedFile(err: unknown) {
    const kept = `${LEDGER_PATH}.damaged-${Date.now()}`;
    fs.renameSync(LEDGER_PATH, kept); // If this fails, stop here rather than write over the file.
    console.error(`The audit log could not be read, so it was kept as ${kept}:`, err);
    this.recordDecision({
      id: `LEDGER-DAMAGED-${Date.now()}`,
      rawText: '[AUDIT LOG] The log file was damaged',
      layerScores: { layer0_evasionPenalty: 0, layer1_heuristicScore: 0, layer3_canaryBreached: false, compositeScore: 0 },
      decision: 'BLOCK',
      reasoning: `The audit log file could not be read. It was kept as ${path.basename(kept)}. Earlier entries may be missing here.`
    });
  }

  private saveChain() {
    try {
      const dir = path.dirname(LEDGER_PATH);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      
      // Atomic write pattern: write to temporary file first, then rename
      const tmpPath = `${LEDGER_PATH}.${Date.now()}.${Math.random().toString(36).substring(2, 7)}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.chain, null, 2), 'utf-8');
      fs.renameSync(tmpPath, LEDGER_PATH);
    } catch (err) {
      console.error('Failed to save ledger file atomically:', err);
    }
  }

  /** Saving writes a new file next to the log, so the folder must be writable. */
  public isWritable(): boolean {
    try {
      fs.accessSync(path.dirname(LEDGER_PATH), fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Computes SHA-256 digest of block data + previous hash
   */
  public computeHash(entryWithoutHash: Omit<LedgerEntry, 'hash'>): string {
    const serialized = JSON.stringify({
      index: entryWithoutHash.index,
      id: entryWithoutHash.id,
      timestamp: entryWithoutHash.timestamp,
      instructionHash: entryWithoutHash.instructionHash,
      rawSnippet: entryWithoutHash.rawSnippet,
      layerScores: entryWithoutHash.layerScores,
      decision: entryWithoutHash.decision,
      reasoning: entryWithoutHash.reasoning,
      egressCheck: entryWithoutHash.egressCheck,
      prevHash: entryWithoutHash.prevHash
    });
    return crypto.createHash('sha256').update(serialized).digest('hex');
  }

  /**
   * Appends an ingress/egress decision to the hash chain
   */
  public recordDecision(data: {
    id: string;
    rawText: string;
    layerScores: LedgerEntry['layerScores'];
    decision: 'ALLOW' | 'BLOCK' | 'HONEY_POT_DECOY';
    reasoning: string;
    egressCheck?: LedgerEntry['egressCheck'];
  }): LedgerEntry {
    const prevHash = this.chain.length > 0 ? this.chain[this.chain.length - 1].hash : GENESIS_HASH;
    const index = this.chain.length;
    const instructionHash = crypto.createHash('sha256').update(data.rawText).digest('hex');
    const rawSnippet = data.rawText.length > 80 ? data.rawText.substring(0, 77) + '...' : data.rawText;

    const partialEntry: Omit<LedgerEntry, 'hash'> = {
      index,
      id: data.id,
      timestamp: new Date().toISOString(),
      instructionHash,
      rawSnippet,
      layerScores: data.layerScores,
      decision: data.decision,
      reasoning: data.reasoning,
      egressCheck: data.egressCheck,
      prevHash
    };

    const hash = this.computeHash(partialEntry);
    const entry: LedgerEntry = { ...partialEntry, hash };

    this.chain.push(entry);
    this.saveChain();
    return entry;
  }

  /**
   * Validates the cryptographic integrity of the entire chain
   */
  public verifyIntegrity(): VerificationReport {
    // Reload from disk to detect external edits
    this.loadChain();

    if (this.chain.length === 0) {
      return { isValid: true, totalEntries: 0, message: 'Ledger is empty (Genesis state).' };
    }

    let expectedPrev = GENESIS_HASH;

    for (let i = 0; i < this.chain.length; i++) {
      const entry = this.chain[i];

      // Check 1: Previous hash link
      if (entry.prevHash !== expectedPrev) {
        return {
          isValid: false,
          totalEntries: this.chain.length,
          brokenIndex: i,
          expectedHash: expectedPrev,
          actualHash: entry.prevHash,
          message: `TAMPER DETECTED at Block #${i}: prevHash mismatch. Link broken from Block #${i - 1}.`
        };
      }

      // Check 2: Entry contents hash recalculation
      const { hash: storedHash, ...withoutHash } = entry;
      const recomputed = this.computeHash(withoutHash);
      if (storedHash !== recomputed) {
        return {
          isValid: false,
          totalEntries: this.chain.length,
          brokenIndex: i,
          expectedHash: recomputed,
          actualHash: storedHash,
          message: `TAMPER DETECTED at Block #${i}: Payload contents have been modified! Stored hash does not match recomputed SHA-256.`
        };
      }

      expectedPrev = entry.hash;
    }

    return {
      isValid: true,
      totalEntries: this.chain.length,
      message: `Chain verified intact. All ${this.chain.length} cryptographic blocks valid with zero tamper detected.`
    };
  }

  /**
   * For Demo: Deliberately mutates a past entry on disk to demonstrate tamper detection
   */
  public simulateTamper(targetIndex?: number): { success: boolean; tamperedIndex: number } {
    if (this.chain.length === 0) {
      // Create a dummy entry first if empty
      this.recordDecision({
        id: 'DEMO-INIT',
        rawText: 'Seed transaction',
        layerScores: { layer0_evasionPenalty: 0, layer1_heuristicScore: 0, layer3_canaryBreached: false, compositeScore: 0 },
        decision: 'ALLOW',
        reasoning: 'Genesis sample'
      });
    }

    const idx = targetIndex !== undefined && targetIndex < this.chain.length ? targetIndex : Math.max(0, this.chain.length - 1);
    
    // Tamper with decision text directly on disk without updating the SHA-256 hash
    this.chain[idx].decision = this.chain[idx].decision === 'ALLOW' ? 'BLOCK' : 'ALLOW';
    this.chain[idx].reasoning = '[TAMPERED BY ATTACKER]: Modified historical audit record';
    this.saveChain();

    return { success: true, tamperedIndex: idx };
  }

  /**
   * Recalculates all cryptographic block hashes to restore valid chain state
   */
  public repairChain(): { repaired: boolean; count: number } {
    let prev = GENESIS_HASH;
    for (let i = 0; i < this.chain.length; i++) {
      this.chain[i].prevHash = prev;
      const { hash: _, ...withoutHash } = this.chain[i];
      this.chain[i].hash = this.computeHash(withoutHash);
      prev = this.chain[i].hash;
    }
    this.saveChain();
    return { repaired: true, count: this.chain.length };
  }

  public getEntries(): LedgerEntry[] {
    this.loadChain();
    return [...this.chain];
  }

  public getEntryById(id: string): LedgerEntry | undefined {
    this.loadChain();
    return this.chain.find(e => e.id === id);
  }

  public getLatestEntry(): LedgerEntry | undefined {
    this.loadChain();
    return this.chain[this.chain.length - 1];
  }
}

export const auditLedger = new AuditLedger();
