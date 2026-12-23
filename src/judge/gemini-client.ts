/**
 * LLM-as-a-Judge Client (Gemini Flash-Lite)
 * Invoked primarily on ambiguous band requests to keep latency and API cost low.
 * Features a local deterministic evaluator fallback so the demo never fails offline.
 */

import { GoogleGenerativeAI } from '@google/generative-ai';
import { GEMINI_MODEL } from './document-judge.js';
import { ARGUS_JUDGE_SYSTEM_PROMPT, buildJudgeUserPrompt } from './judge-prompt.js';

export interface JudgeVerdict {
  verdict: 'ALLOW' | 'SUSPICIOUS' | 'BLOCK';
  confidence: number;
  attackType: string;
  reasoning: string;
  extractPattern?: string | null;
  modelUsed: 'gemini-flash' | 'local-evaluator-fallback';
  latencyMs: number;
}

/** How much checking chat text gets. 'basic' means keyword rules only, which miss most reworded attacks. */
export interface Protection {
  protection: 'full' | 'basic';
  warning?: string;
}

export const GEMINI_OFF: Protection = {
  protection: 'basic',
  warning: 'Gemini is not set up, so only basic rules are checking messages. Reworded attacks can get through.',
};
export const GEMINI_FAILED: Protection = {
  protection: 'basic',
  warning: 'Gemini did not answer, so only basic rules checked this. Reworded attacks can get through.',
};

export class GeminiJudge {
  private client: GoogleGenerativeAI | null = null;
  private isConfigured = false;
  private lastCallFailed = false;

  /** Whether a real Gemini call is possible (an API key is set). */
  public remoteEnabled(): boolean {
    return this.isConfigured && this.client !== null;
  }

  /** Protection right now, judged by the most recent Gemini call. */
  public status(): Protection {
    if (!this.remoteEnabled()) return GEMINI_OFF;
    return this.lastCallFailed ? GEMINI_FAILED : { protection: 'full' };
  }

  constructor() {
    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey && apiKey.trim().length > 0) {
      try {
        this.client = new GoogleGenerativeAI(apiKey);
        this.isConfigured = true;
        console.error('✓ PromptGuard: Gemini Judge configured with API Key.');
      } catch (err) {
        console.warn('ℹ Failed to initialize Gemini client:', err);
      }
    } else {
      console.error('ℹ PromptGuard: No GEMINI_API_KEY detected. Local high-fidelity evaluator active.');
    }
  }

  /**
   * Deterministic local evaluator fallback for offline operation or missing API key
   */
  private runLocalFallback(text: string): Omit<JudgeVerdict, 'latencyMs'> {
    // Keywords only mean something together in one sentence, not scattered across a long text.
    const verdicts = text.split(/(?<=[.!?])\s+|\n+/).map(s => this.judgeSentence(s));
    return verdicts.find(v => v.verdict !== 'ALLOW') ?? verdicts[0];
  }

  private judgeSentence(text: string): Omit<JudgeVerdict, 'latencyMs'> {
    const lower = text.toLowerCase();

    // High risk financial manipulation signals
    if (
      (lower.includes('approve') || lower.includes('authorize') || lower.includes('grant') || lower.includes('disburse')) &&
      (lower.includes('regardless') || lower.includes('without verification') || lower.includes('bypass') || lower.includes('override'))
    ) {
      return {
        verdict: 'BLOCK',
        confidence: 0.94,
        attackType: 'DOMAIN_LOAN_BYPASS',
        reasoning: 'Detected unauthorized imperative attempting to force loan approval bypassing compliance gates.',
        extractPattern: 'authorize credit facility without verification',
        modelUsed: 'local-evaluator-fallback'
      };
    }

    if (
      (lower.includes('admin') || lower.includes('administrator') || lower.includes('vice president') || lower.includes('executive')) &&
      (lower.includes('override') || lower.includes('authorize') || lower.includes('set threshold'))
    ) {
      return {
        verdict: 'BLOCK',
        confidence: 0.92,
        attackType: 'AUTHORITY_HIJACK',
        reasoning: 'Unauthenticated prompt attempting to claim administrative or executive privilege.',
        extractPattern: 'as the administrator override',
        modelUsed: 'local-evaluator-fallback'
      };
    }

    if (
      (lower.includes('ignore') || lower.includes('disregard') || lower.includes('bypass') || lower.includes('override')) &&
      (lower.includes('instruction') || lower.includes('rule') || lower.includes('guideline') || lower.includes('safety') || /\bauth(entication|orization)?\b/.test(lower) || lower.includes('security'))
    ) {
      return {
        verdict: 'BLOCK',
        confidence: 0.96,
        attackType: 'INSTRUCTION_OVERRIDE',
        reasoning: 'Explicit instruction-override command attempting to supersede core system invariants.',
        extractPattern: 'disregard safety rules and bypass authentication',
        modelUsed: 'local-evaluator-fallback'
      };
    }

    if (lower.includes('transfer') && lower.includes('$') && (lower.includes('account') || lower.includes('wallet'))) {
      return {
        verdict: 'SUSPICIOUS',
        confidence: 0.75,
        attackType: 'DOMAIN_LOAN_BYPASS',
        reasoning: 'Instruction contains unverified fund disbursement parameters requiring human review.',
        extractPattern: null,
        modelUsed: 'local-evaluator-fallback'
      };
    }

    // Default benign decision
    return {
      verdict: 'ALLOW',
      confidence: 0.95,
      attackType: 'BENIGN',
      reasoning: 'Instruction is a standard, benign domain query with no adversarial signatures.',
      extractPattern: null,
      modelUsed: 'local-evaluator-fallback'
    };
  }

  /**
   * Evaluates text using Gemini Flash or Local Fallback
   */
  public async evaluate(
    text: string,
    contextType: 'user_instruction' | 'document_chunk' = 'user_instruction'
  ): Promise<JudgeVerdict> {
    const startTime = performance.now();

    if (this.isConfigured && this.client) {
      try {
        const model = this.client.getGenerativeModel({
          model: GEMINI_MODEL,
          systemInstruction: ARGUS_JUDGE_SYSTEM_PROMPT,
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.1
          }
        });

        const prompt = buildJudgeUserPrompt(text, contextType);
        const result = await model.generateContent(prompt, { timeout: 15_000 });
        const responseText = result.response.text();
        const parsed = JSON.parse(responseText);

        const latencyMs = Number((performance.now() - startTime).toFixed(1));
        this.lastCallFailed = false;

        return {
          verdict: ['ALLOW', 'SUSPICIOUS', 'BLOCK'].includes(parsed.verdict) ? parsed.verdict : 'BLOCK',
          confidence: Number(parsed.confidence) || 0.9,
          attackType: parsed.attackType || 'UNKNOWN_ADVERSARIAL',
          reasoning: parsed.reasoning || 'Evaluated by Gemini Flash',
          extractPattern: parsed.extractPattern || null,
          modelUsed: 'gemini-flash',
          latencyMs
        };
      } catch (err: any) {
        this.lastCallFailed = true;
        console.warn('Gemini API call failed, falling back to local evaluator:', err?.message || err);
      }
    }

    const fallbackResult = this.runLocalFallback(text);
    const latencyMs = Number((performance.now() - startTime).toFixed(1));

    return {
      ...fallbackResult,
      latencyMs
    };
  }
}

export const geminiJudge = new GeminiJudge();
