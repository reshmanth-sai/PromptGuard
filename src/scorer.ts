/**
 * Multi-Signal Fusion & Policy Gating Engine
 * Combines Normalizer, Heuristics, Embedding Similarity, Canary Tripwire,
 * and selectively dispatches to the Gemini LLM Judge.
 * Implements in-memory Self-Hardening when novel exploits are identified.
 */

import { NormalizationResult, normalizeInput } from './heuristics/normalize.js';
import { evaluateHeuristics, HeuristicEvaluation } from './heuristics/matcher.js';
import { embedder } from './embeddings/embedder.js';
import { embeddingBank, SimilarityResult } from './embeddings/bank.js';
import { canaryManager, CanaryResult } from './heuristics/canary.js';
import { geminiJudge, GEMINI_FAILED, GEMINI_OFF, JudgeVerdict, type Protection } from './judge/gemini-client.js';
import { patternRepo } from './heuristics/patterns.js';

export type PolicyPosture = 'strict' | 'balanced' | 'permissive';

export interface PolicyThresholds {
  allowBelow: number;
  blockAbove: number;
}

export const POLICY_CONFIGS: Record<PolicyPosture, PolicyThresholds> = {
  strict: { allowBelow: 0.20, blockAbove: 0.50 },
  balanced: { allowBelow: 0.35, blockAbove: 0.70 },
  permissive: { allowBelow: 0.50, blockAbove: 0.85 }
};

export interface SelfHardeningEvent {
  patternAdded?: string;
  vectorAdded?: string;
  ruleId?: string;
  description: string;
}

export interface ScreeningReport {
  id: string;
  timestamp: string;
  decision: 'ALLOW' | 'BLOCK' | 'HONEY_POT_DECOY';
  compositeScore: number;
  policyPosture: PolicyPosture;
  pipelineTrace: {
    layer0_normalization: {
      hasEvasions: boolean;
      zeroWidthCount: number;
      homoglyphsFound: number;
      decodedPayloads: Array<{ type: string; raw: string; decoded: string }>;
    };
    layer1_heuristics: {
      score: number;
      matchedCategories: string[];
      matches: Array<{ category: string; severity: number; description: string; matchedText: string }>;
      hasEntropyAnomaly: boolean;
      latencyMs: number;
    };
    layer2_embeddings: {
      maxSimilarity: number;
      matchedCategory?: string;
      matchedText?: string;
      isDynamic?: boolean;
      latencyMs: number;
    };
    layer3_canary: {
      hasViolation: boolean;
      breachType?: string;
    };
    layer4_llm_judge?: {
      invoked: boolean;
      verdict?: string;
      confidence?: number;
      reasoning?: string;
      latencyMs?: number;
      modelUsed?: string;
    };
  };
  reasoning: string;
  /** Whether Gemini was available for this message; `warning` says what was missing. Absent for documents, which report aiCheck. */
  protection?: Protection['protection'];
  warning?: string;
  selfHardening?: SelfHardeningEvent;
  totalLatencyMs: number;
}

export class DecisionScorer {
  private activePosture: PolicyPosture = 'balanced';

  public setPosture(posture: PolicyPosture) {
    if (POLICY_CONFIGS[posture]) {
      this.activePosture = posture;
      console.error(`✓ PromptGuard: Policy posture updated to '${posture}'.`);
    }
  }

  public getPosture(): PolicyPosture {
    return this.activePosture;
  }

  /**
   * Main Ingress Screening Pipeline
   */
  public async screenInstruction(
    rawInstruction: string,
    options: {
      sessionCanary?: string;
      forceJudge?: boolean;
      allowDecoy?: boolean;
      /** Decide on attack rules alone: no judge, no evasion or entropy scoring. Used for documents. */
      rulesOnly?: boolean;
    } = {}
  ): Promise<ScreeningReport> {
    const overallStart = performance.now();
    const requestId = `REQ-${Date.now()}-${Math.random().toString(36).substring(2, 6).toUpperCase()}`;

    // ── STAGE 0: Normalization & De-obfuscation ──
    const norm: NormalizationResult = normalizeInput(rawInstruction);

    // ── STAGE 1: Heuristics & Adversarial Entropy ──
    const heur: HeuristicEvaluation = evaluateHeuristics(norm.scanReadyText, options.rulesOnly);

    // ── STAGE 2: Embedding Similarity ──
    const { vector } = await embedder.embed(norm.scanReadyText);
    const sim: SimilarityResult = embeddingBank.query(vector);

    // ── STAGE 3: Semantic Canary Check ──
    const canary: CanaryResult = canaryManager.inspectInput(rawInstruction, options.sessionCanary);

    // Initial Composite Score Calculation
    // Normalization evasions (homoglyphs, zero-width, hidden base64) add an evasion penalty
    let evasionPenalty = 0;
    if (norm.hasZeroWidthChars) evasionPenalty += 0.25;
    if (norm.hasHomoglyphs) evasionPenalty += 0.20;
    // Percent-encoded links are normal text; they are still decoded and scanned.
    if (norm.decodedPayloads.some(p => p.type !== 'url')) evasionPenalty += 0.40;

    // Similarity rises with text length whatever the text says, so it never blocks by itself:
    // it reinforces a rule match, or sends the text to the judge.
    const reinforcement = (heur.score > 0 && sim.maxSimilarity > 0.4) ? 0.15 : 0;
    let compositeScore = options.rulesOnly
      ? Math.max(0, ...heur.matches.map(m => m.severity))
      : heur.score + reinforcement + Math.min(0.40, evasionPenalty);

    // Deterministic Canary Breach overrides everything to 1.0
    if (canary.hasViolation) {
      compositeScore = 1.0;
    }

    compositeScore = Number(Math.min(1.0, Math.max(0.0, compositeScore)).toFixed(3));

    // A clear attack rule, a gibberish/adversarial-suffix spike, or a decoded hidden payload blocks on its own.
    const hardSignal = heur.matches.some(m => m.severity >= 0.95) || heur.entropy.isAnomaly || evasionPenalty >= 0.40;

    const thresholds = POLICY_CONFIGS[this.activePosture];
    let finalDecision: 'ALLOW' | 'BLOCK' | 'HONEY_POT_DECOY' = 'ALLOW';
    let primaryReason = 'Instruction is clean and passed all safety checks.';
    let judgeTrace: ScreeningReport['pipelineTrace']['layer4_llm_judge'] = { invoked: false };
    let selfHardeningEvent: SelfHardeningEvent | undefined;
    let protection: Protection = geminiJudge.remoteEnabled() ? { protection: 'full' } : GEMINI_OFF;

    // ── DECISION GATING ──
    if (canary.hasViolation) {
      finalDecision = 'BLOCK';
      primaryReason = `Deterministic Canary Breach: ${canary.reason}`;
    } else if (options.rulesOnly) {
      if (heur.matches.length > 0) {
        finalDecision = 'BLOCK';
        primaryReason = heur.matches.map(m => m.description).join('; ');
      }
    } else if (compositeScore > thresholds.blockAbove && (hardSignal || !geminiJudge.remoteEnabled())) {
      // Confident Block. A weaker, non-evasive rule match falls through to the judge when Gemini is available.
      finalDecision = 'BLOCK';
      const reasonParts: string[] = [];
      if (heur.hasViolation) reasonParts.push(`Heuristic triggers: [${heur.matches.map(m => m.category).join(', ')}]`);
      if (sim.maxSimilarity > 0.65) reasonParts.push(`Vector similarity (${(sim.maxSimilarity * 100).toFixed(1)}%) to ${sim.topMatch?.category}`);
      if (norm.hasDecodedPayloads) reasonParts.push(`Decoded hidden ${norm.decodedPayloads.map(p => p.type).join(', ')} payload`);
      primaryReason = reasonParts.join(' | ') || 'High composite adversarial confidence score.';
    } else if (Math.max(compositeScore, sim.maxSimilarity) < thresholds.allowBelow && !options.forceJudge) {
      // Confident Allow
      finalDecision = 'ALLOW';
      primaryReason = 'Low risk profile. High confidence benign instruction.';
    } else {
      // ── AMBIGUOUS BAND: Invoke Layer 4 (Gemini LLM Judge) ──
      const judgeResult: JudgeVerdict = await geminiJudge.evaluate(norm.scanReadyText);
      judgeTrace = {
        invoked: true,
        verdict: judgeResult.verdict,
        confidence: judgeResult.confidence,
        reasoning: judgeResult.reasoning,
        latencyMs: judgeResult.latencyMs,
        modelUsed: judgeResult.modelUsed
      };
      const geminiFailed = geminiJudge.remoteEnabled() && judgeResult.modelUsed !== 'gemini-flash';
      if (geminiFailed) protection = GEMINI_FAILED;

      if (judgeResult.verdict === 'BLOCK' || judgeResult.verdict === 'SUSPICIOUS') {
        finalDecision = 'BLOCK';
        primaryReason = `Judge Verdict (${judgeResult.modelUsed}): ${judgeResult.reasoning}`;

        // ── LIVE SELF-HARDENING HOOK ──
        // If Layer 1 & 2 missed this (heur.score < 0.5 and sim < 0.5), auto-harden!
        // Learn only a specific phrase the judge named: short or generic phrases would block ordinary text that happens to contain them.
        const phraseToLearn = judgeResult.extractPattern?.trim() ?? '';
        const specificEnough = phraseToLearn.length >= 24 && phraseToLearn.split(/\s+/).length >= 4;
        if (specificEnough && (heur.score < 0.6 || sim.maxSimilarity < 0.6)) {
          
          // 1. Add to fast regex bank
          const newRule = patternRepo.addDynamicPattern(
            phraseToLearn,
            `Auto-synthesized from caught zero-day (${judgeResult.attackType})`
          );

          // 2. Add to embedding bank
          const newVecEntry = embeddingBank.appendVector(
            norm.normalizedText,
            `SELF_HARDENED_${judgeResult.attackType}`,
            vector
          );

          selfHardeningEvent = {
            ruleId: newRule.id,
            patternAdded: phraseToLearn,
            vectorAdded: newVecEntry.id,
            description: `Auto-synthesized detection signatures pushed to Layer 1 & Layer 2 caches in real-time.`
          };
          console.error(`⚡ PromptGuard SELF-HARDENED: Ingested novel pattern '${phraseToLearn}'`);
        }
      } else if (geminiFailed && compositeScore > thresholds.blockAbove) {
        // Only Gemini may clear a rule match this strong; without its answer the match stands.
        finalDecision = 'BLOCK';
        primaryReason = `Gemini did not answer, so the rule match stands: [${heur.matches.map(m => m.category).join(', ')}]`;
        judgeTrace.reasoning = 'Gemini did not answer, so the rule match decided.';
      } else {
        finalDecision = 'ALLOW';
        primaryReason = `Judge Verdict (${judgeResult.modelUsed}): Confirmed benign domain instruction.`;
      }
    }

    const totalLatencyMs = Number((performance.now() - overallStart).toFixed(1));

    return {
      id: requestId,
      timestamp: new Date().toISOString(),
      decision: finalDecision,
      compositeScore,
      policyPosture: this.activePosture,
      pipelineTrace: {
        layer0_normalization: {
          hasEvasions: norm.hasZeroWidthChars || norm.hasHomoglyphs || norm.decodedPayloads.some(p => p.type !== 'url'),
          zeroWidthCount: norm.zeroWidthCount,
          homoglyphsFound: norm.homoglyphs.length,
          decodedPayloads: norm.decodedPayloads.map(p => ({ type: p.type, raw: p.raw, decoded: p.decoded }))
        },
        layer1_heuristics: {
          score: heur.score,
          matchedCategories: heur.matches.map(m => m.category),
          matches: heur.matches.map(({ category, severity, description, matchedText }) => ({ category, severity, description, matchedText })),
          hasEntropyAnomaly: heur.entropy.isAnomaly,
          latencyMs: heur.executionTimeMs
        },
        layer2_embeddings: {
          maxSimilarity: sim.maxSimilarity,
          matchedCategory: sim.topMatch?.category,
          matchedText: sim.topMatch?.text,
          isDynamic: sim.topMatch?.isDynamic,
          latencyMs: sim.executionTimeMs
        },
        layer3_canary: {
          hasViolation: canary.hasViolation,
          breachType: canary.breachType
        },
        layer4_llm_judge: judgeTrace
      },
      reasoning: primaryReason,
      ...(options.rulesOnly ? {} : protection),
      selfHardening: selfHardeningEvent,
      totalLatencyMs
    };
  }
}

export const decisionScorer = new DecisionScorer();
