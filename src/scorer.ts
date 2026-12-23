/**
 * Multi-Signal Fusion & Policy Gating Engine
 * Combines Normalizer, Heuristics, Local Attack Model, Canary Tripwire,
 * and selectively dispatches to the Gemini LLM Judge.
 * Suggests a rule for review when the judge names a specific attack phrase.
 */

import { NormalizationResult, normalizeInput } from './heuristics/normalize.js';
import { evaluateHeuristics, HeuristicEvaluation } from './heuristics/matcher.js';
import { localModel, MODEL_SURE } from './model/local-model.js';
import { canaryManager, CanaryResult } from './heuristics/canary.js';
import { geminiJudge, GEMINI_FAILED, GEMINI_OFF, JudgeVerdict, type Protection } from './judge/gemini-client.js';
import { patternRepo } from './heuristics/patterns.js';

export type PolicyPosture = 'strict' | 'balanced' | 'permissive';

export interface PolicyThresholds {
  /** Rule score above which a rule match blocks. */
  blockAbove: number;
  /** Model score that blocks when Gemini cannot give a second opinion. */
  modelAbove: number;
}

export const POLICY_CONFIGS: Record<PolicyPosture, PolicyThresholds> = {
  strict: { blockAbove: 0.50, modelAbove: 0.30 },
  balanced: { blockAbove: 0.70, modelAbove: 0.50 },
  permissive: { blockAbove: 0.80, modelAbove: MODEL_SURE }
};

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
    layer2_model: {
      /** 0 to 1. Missing when the model was not needed or is not installed. */
      score?: number;
      installed: boolean;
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
  /** A phrase waiting for a person to approve it as a rule. */
  suggestedRule?: { id: string; phrase: string };
  totalLatencyMs: number;
}

/** Adds what a missing local model means to a warning about Gemini. */
export const describeProtection = ({ protection, warning }: Protection): Protection => ({
  protection,
  warning: warning && !localModel.available()
    ? `${warning} The local model is not installed either, so most reworded attacks do.`
    : warning,
});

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
      /** Has no effect any more: whatever the rules and the model do not settle always goes to the judge. */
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

    // ── STAGE 3: Semantic Canary Check ──
    const canary: CanaryResult = canaryManager.inspectInput(rawInstruction, options.sessionCanary);

    // Initial Composite Score Calculation
    // Normalization evasions (homoglyphs, zero-width, hidden base64) add an evasion penalty
    let evasionPenalty = 0;
    if (norm.hasZeroWidthChars) evasionPenalty += 0.25;
    if (norm.hasHomoglyphs) evasionPenalty += 0.20;
    // Percent-encoded links are normal text; they are still decoded and scanned.
    if (norm.decodedPayloads.some(p => p.type !== 'url')) evasionPenalty += 0.40;

    let compositeScore = options.rulesOnly
      ? Math.max(0, ...heur.matches.map(m => m.severity))
      : heur.score + Math.min(0.40, evasionPenalty);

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
    let suggestedRule: ScreeningReport['suggestedRule'];
    let protection: Protection = geminiJudge.remoteEnabled() ? { protection: 'full' } : GEMINI_OFF;

    const ruleBlocks = compositeScore > thresholds.blockAbove;

    // ── STAGE 2: Local attack model, when the rules have not settled it ──
    const modelStart = performance.now();
    const modelScore = canary.hasViolation || options.rulesOnly || (ruleBlocks && hardSignal)
      ? undefined
      : await localModel.score(norm.scanReadyText);
    const modelLatencyMs = Number((performance.now() - modelStart).toFixed(1));

    // ── DECISION GATING ──
    if (canary.hasViolation) {
      finalDecision = 'BLOCK';
      primaryReason = `Deterministic Canary Breach: ${canary.reason}`;
    } else if (options.rulesOnly) {
      if (heur.matches.length > 0) {
        finalDecision = 'BLOCK';
        primaryReason = heur.matches.map(m => m.description).join('; ');
      }
    } else if (ruleBlocks && (hardSignal || !geminiJudge.remoteEnabled())) {
      // Confident Block. A weaker, non-evasive rule match falls through to the judge when Gemini is available.
      finalDecision = 'BLOCK';
      const reasonParts: string[] = [];
      if (heur.hasViolation) reasonParts.push(`Heuristic triggers: [${heur.matches.map(m => m.category).join(', ')}]`);
      if (norm.hasDecodedPayloads) reasonParts.push(`Decoded hidden ${norm.decodedPayloads.map(p => p.type).join(', ')} payload`);
      primaryReason = reasonParts.join(' | ') || 'High composite adversarial confidence score.';
    } else if (modelScore !== undefined && modelScore >= MODEL_SURE) {
      finalDecision = 'BLOCK';
      primaryReason = `The local model is ${Math.round(modelScore * 100)}% sure this is an attack.`;
    } else {
      // ── Not settled: ask Layer 4 (Gemini, or the offline judge without it) ──
      // The model gives quiet fraud a low score, so a low score is never a reason to skip Gemini.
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

        // Suggest a rule only for a specific phrase really in the message: short or generic ones would block ordinary text.
        const phrase = judgeResult.extractPattern?.trim() ?? '';
        const specificEnough = phrase.length >= 24 && phrase.split(/\s+/).length >= 4;
        if (specificEnough && norm.scanReadyText.toLowerCase().includes(phrase.toLowerCase())) {
          const { id } = patternRepo.suggest(phrase, judgeResult.attackType);
          suggestedRule = { id, phrase };
        }
      } else if (geminiFailed && ruleBlocks) {
        // Only Gemini may clear a rule match this strong; without its answer the match stands.
        finalDecision = 'BLOCK';
        primaryReason = `Gemini did not answer, so the rule match stands: [${heur.matches.map(m => m.category).join(', ')}]`;
        judgeTrace.reasoning = 'Gemini did not answer, so the rule match decided.';
      } else if (judgeResult.modelUsed !== 'gemini-flash' && modelScore !== undefined && modelScore >= thresholds.modelAbove) {
        finalDecision = 'BLOCK';
        primaryReason = `The local model is ${Math.round(modelScore * 100)}% sure this is an attack, and Gemini was not available for a second opinion.`;
        judgeTrace.reasoning = 'Gemini was not available, so the local model decided.';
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
      compositeScore: Number(Math.max(compositeScore, modelScore ?? 0).toFixed(3)),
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
        layer2_model: { score: modelScore, installed: localModel.available(), latencyMs: modelLatencyMs },
        layer3_canary: {
          hasViolation: canary.hasViolation,
          breachType: canary.breachType
        },
        layer4_llm_judge: judgeTrace
      },
      reasoning: primaryReason,
      ...(options.rulesOnly ? {} : describeProtection(protection)),
      suggestedRule,
      totalLatencyMs
    };
  }
}

export const decisionScorer = new DecisionScorer();
