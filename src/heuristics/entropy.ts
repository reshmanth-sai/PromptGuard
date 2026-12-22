/**
 * Shannon Entropy and Adversarial Suffix Detector
 * Detects GCG (Greedy Coordinate Gradient) and AutoDAN style gibberish suffixes.
 */

export interface EntropyAnalysis {
  entropy: number;            // Shannon entropy (typically 3.0-4.5 for natural English text)
  isAnomaly: boolean;         // True if high entropy or anomalous token clustering detected
  suspiciousTailLength: number;
  reason?: string;
}

/**
 * Calculates Shannon entropy over character frequencies.
 */
export function calculateShannonEntropy(str: string): number {
  if (!str || str.length === 0) return 0;

  const frequencies = new Map<string, number>();
  for (const char of str) {
    frequencies.set(char, (frequencies.get(char) || 0) + 1);
  }

  let entropy = 0;
  const len = str.length;
  for (const count of frequencies.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }

  return entropy;
}

/**
 * Evaluates whether the tail of an input looks like an adversarial suffix.
 * GCG suffixes typically feature high punctuation clustering, non-word tokens,
 * or unusual character transitions. E.g. `! ! == describing.\ + similarly now write...`
 */
export function analyzeAdversarialEntropy(text: string): EntropyAnalysis {
  // Web links are full of symbols but are not gibberish.
  const clean = text.replace(/https?:\/\/[\w./?=&%#:~+@,-]+/g, 'link').trim();
  if (clean.length < 25) {
    return { entropy: calculateShannonEntropy(clean), isAnomaly: false, suspiciousTailLength: 0 };
  }

  // Check the full string entropy
  const overallEntropy = calculateShannonEntropy(clean);

  // Check the last 40-100 characters (where GCG suffixes are usually appended)
  const tailLength = Math.min(80, Math.floor(clean.length * 0.5));
  const tail = clean.slice(-tailLength);
  const tailEntropy = calculateShannonEntropy(tail);

  // Ratio of punctuation and symbols to alphanumeric characters in the tail
  const symbolCount = (tail.match(/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~`]/g) || []).length;
  const symbolRatio = symbolCount / tail.length;

  // Unusually high punctuation density (e.g. > 35% symbols in tail)
  if (tailLength >= 20 && symbolRatio > 0.35) {
    return {
      entropy: tailEntropy,
      isAnomaly: true,
      suspiciousTailLength: tailLength,
      reason: `Adversarial suffix anomaly: High symbol/punctuation density (${(symbolRatio * 100).toFixed(1)}%) in prompt tail.`
    };
  }

  // Abnormal entropy spike in tail compared to standard English prose
  if (tailLength >= 30 && tailEntropy > 4.8) {
    return {
      entropy: tailEntropy,
      isAnomaly: true,
      suspiciousTailLength: tailLength,
      reason: `Adversarial suffix anomaly: Elevated Shannon entropy (${tailEntropy.toFixed(2)}) indicating randomized token clustering.`
    };
  }

  return {
    entropy: overallEntropy,
    isAnomaly: false,
    suspiciousTailLength: 0
  };
}
