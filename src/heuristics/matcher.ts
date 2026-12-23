/**
 * Layer 1 Heuristic & Entropy Matcher
 */

import { patternRepo, PatternRule } from './patterns.js';
import { analyzeAdversarialEntropy, EntropyAnalysis } from './entropy.js';

export interface PatternMatch {
  ruleId: string;
  category: PatternRule['category'];
  description: string;
  matchedText: string;
  severity: number;
}

export interface HeuristicEvaluation {
  score: number; // 0.0 (clean) to 1.0 (dangerous)
  matches: PatternMatch[];
  entropy: EntropyAnalysis;
  hasViolation: boolean;
  topCategory?: PatternRule['category'];
  executionTimeMs: number;
}

/**
 * Runs Layer 1 heuristic pattern checks and entropy analysis on scan-ready text.
 */
export function evaluateHeuristics(scanText: string, baseOnly = false): HeuristicEvaluation {
  const startTime = performance.now();
  const patterns = patternRepo.getPatterns(baseOnly);
  const matches: PatternMatch[] = [];

  for (const rule of patterns) {
    const match = scanText.match(rule.regex);
    if (match) {
      matches.push({
        ruleId: rule.id,
        category: rule.category,
        description: rule.description,
        matchedText: match[0],
        severity: rule.weight
      });
    }
  }

  // Run entropy and adversarial suffix analysis
  const entropy = analyzeAdversarialEntropy(scanText);

  // Compute composite Layer 1 score
  let maxSeverity = 0;
  for (const m of matches) {
    if (m.severity > maxSeverity) maxSeverity = m.severity;
  }

  let finalScore = maxSeverity;

  // If entropy anomaly detected, boost score
  if (entropy.isAnomaly) {
    finalScore = Math.max(finalScore, 0.85);
  }

  const executionTimeMs = performance.now() - startTime;

  return {
    score: Number(finalScore.toFixed(3)),
    matches,
    entropy,
    hasViolation: matches.length > 0 || entropy.isAnomaly,
    topCategory: matches.length > 0 ? matches[0].category : (entropy.isAnomaly ? 'DELIMITER_INJECTION' : undefined),
    executionTimeMs: Number(executionTimeMs.toFixed(2))
  };
}
