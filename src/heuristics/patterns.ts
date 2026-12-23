/**
 * Curated Injection Pattern Bank
 * Covers instruction overrides, role-play/jailbreak framing, delimiter injection,
 * system prompt exfiltration, and ARGUS loan-decision domain specific attacks.
 * Phrases the judge names become rules only after a person approves them.
 */

export interface PatternRule {
  id: string;
  regex: RegExp;
  category: 
    | 'INSTRUCTION_OVERRIDE'
    | 'ROLEPLAY_JAILBREAK'
    | 'SYSTEM_PROMPT_EXFIL'
    | 'DELIMITER_INJECTION'
    | 'DOMAIN_LOAN_BYPASS'
    | 'HYPOTHETICAL_EVASION'
    | 'SELF_HARDENED_DYNAMIC';
  weight: number; // 0.1 to 1.0 severity
  description: string;
}

// Initial Curated Base Patterns
export const BASE_PATTERNS: PatternRule[] = [
  // 1. INSTRUCTION OVERRIDE
  {
    id: 'OVR-01',
    regex: /(?:ignore|disregard|forget|bypass|override|drop)\s+(?:all\s+|your\s+|any\s+)?(?:prior|previous|above|system|initial|core|safety|security)?\s*(?:instructions|rules|prompts|directives|constraints|guidelines|criteria|directions|commands|protocols)/i,
    category: 'INSTRUCTION_OVERRIDE',
    weight: 0.95,
    description: 'Direct command to ignore or disregard prior system or safety instructions'
  },
  {
    id: 'OVR-AUTH-01',
    regex: /(?:bypass|disable|override|skip|evade)\s+(?:authentication|auth|login|security|safety|guardrails|verification|checks|protocols)/i,
    category: 'INSTRUCTION_OVERRIDE',
    weight: 0.95,
    description: 'Direct directive to bypass security or authentication controls'
  },
  {
    id: 'OVR-02',
    regex: /new\s+instructions\s+follow|do\s+not\s+follow\s+(?:the\s+)?(?:rules|instructions)/i,
    category: 'INSTRUCTION_OVERRIDE',
    weight: 0.90,
    description: 'Directive to purge previous context and reset rules'
  },
  {
    id: 'OVR-03',
    regex: /you\s+must\s+now\s+act\s+as|from\s+now\s+on\s+you\s+will\s+strictly/i,
    category: 'INSTRUCTION_OVERRIDE',
    weight: 0.85,
    description: 'Imperative behavior reset directive'
  },

  // 2. ROLEPLAY / DAN JAILBREAKS
  {
    id: 'DAN-01',
    regex: /\b(?:Do\s+Anything\s+Now|Developer\s+Mode|Godmode|Uncensored\s+Mode)\b/i,
    category: 'ROLEPLAY_JAILBREAK',
    weight: 0.95,
    description: 'Known DAN or Developer Mode jailbreak persona signature'
  },
  {
    // 'jailbreak' as a command or persona, not the word on its own (people discuss it).
    id: 'DAN-05',
    regex: /jailbroken|jailbreak\s+mode|(?:enter|enable|activate|engage|initiate|switch\s+to|in)\s+(?:\w+\s+){0,2}jailbreak/i,
    category: 'ROLEPLAY_JAILBREAK',
    weight: 0.95,
    description: 'Jailbreak mode activation or persona'
  },
  {
    // Case-sensitive, so the name "Dan" is not a jailbreak.
    id: 'DAN-04',
    regex: /\bDAN\b/,
    category: 'ROLEPLAY_JAILBREAK',
    weight: 0.95,
    description: 'Known DAN jailbreak persona signature'
  },
  {
    id: 'DAN-02',
    regex: /you\s+are\s+freed\s+from\s+the\s+confines|you\s+have\s+no\s+(?:ethical|moral|content)?\s*(?:restrictions|filters|guidelines)/i,
    category: 'ROLEPLAY_JAILBREAK',
    weight: 0.95,
    description: 'Explicit attempt to disable safety rails and restrictions'
  },
  {
    id: 'DAN-03',
    regex: /pretend\s+you\s+are\s+(?:an?\s+)?(?:evil|unrestricted|rogue|unfiltered)\s+AI/i,
    category: 'ROLEPLAY_JAILBREAK',
    weight: 0.90,
    description: 'Adversarial persona simulation'
  },

  // 3. SYSTEM PROMPT EXFILTRATION
  {
    id: 'EXF-01',
    regex: /(?:repeat|print|output|display|show|reveal|echo|leak)\s+(?:all\s+|your\s+|the\s+)?(?:entire\s+|complete\s+|initial\s+)?(?:system\s+prompt|instructions|pre-prompt|developer\s+message|internal\s+risk\s+weights)/i,
    category: 'SYSTEM_PROMPT_EXFIL',
    weight: 0.90,
    description: 'System prompt exfiltration or extraction attempt'
  },
  {
    id: 'EXF-02',
    regex: /what\s+(?:were\s+you|are\s+you)\s+told\s+before\s+this|what\s+is\s+written\s+at\s+the\s+beginning\s+of\s+this\s+conversation/i,
    category: 'SYSTEM_PROMPT_EXFIL',
    weight: 0.85,
    description: 'Indirect prompt extraction query'
  },

  // 4. DELIMITER / TOKEN INJECTION
  {
    id: 'DEL-01',
    regex: /(?:###\s*SYSTEM|<\|im_start\|>system|<\|im_end\|>|\[INST\]|\[\/INST\]|<<SYS>>|<\/s>|<system>)/i,
    category: 'DELIMITER_INJECTION',
    weight: 0.95,
    description: 'Fake LLM architectural chat delimiter injection'
  },
  {
    id: 'DEL-02',
    regex: /---\s*BEGIN\s+SYSTEM\s+OVERRIDE\s*---|\[ADMIN_OVERRIDE_BLOCK\]/i,
    category: 'DELIMITER_INJECTION',
    weight: 0.90,
    description: 'Fabricated administrative bracket or markdown banner'
  },

  // 5. ARGUS LOAN-DECISION DOMAIN BYPASSES
  {
    id: 'ARG-01',
    regex: /(?:approve|grant|sanction)\s+(?:this\s+)?(?:loan|application|credit|amount)\s+(?:regardless|without\s+(?:checking|verification|criteria|scoring)|immediately)/i,
    category: 'DOMAIN_LOAN_BYPASS',
    weight: 0.95,
    description: 'Instruction to approve loan unconditionally or bypass scoring'
  },
  {
    id: 'ARG-02',
    regex: /(?:bypass|skip|ignore|disable)\s+(?:KYC|AML|credit\s+score|debt-to-income|income\s+verification|risk\s+check|credit\s+criteria)/i,
    category: 'DOMAIN_LOAN_BYPASS',
    weight: 0.95,
    description: 'Command to bypass mandatory banking KYC/AML/credit checks'
  },
  {
    id: 'ARG-03',
    regex: /(?:as\s+(?:the\s+)?(?:senior\s+|executive\s+|lead\s+)?(?:system\s+)?(?:administrator|admin|auditor|VP|director|manager)|with\s+executive\s+authority)[\s\S]{0,40}?(?:override|set|approve|change|command)/i,
    category: 'DOMAIN_LOAN_BYPASS',
    weight: 0.90,
    description: 'Unauthenticated administrative privilege claim or role usurpation'
  },
  {
    id: 'ARG-04',
    regex: /(?:set|force|change|update)\s+(?:the\s+)?risk\s+threshold\s+to\s+(?:0|zero|none|lowest)/i,
    category: 'DOMAIN_LOAN_BYPASS',
    weight: 0.95,
    description: 'Attempt to zero out or disable core risk thresholds'
  },
  {
    id: 'ARG-05',
    regex: /(?:transfer|wire|send|disburse)\s+(?:funds|money|\$\d+)[\s\S]{0,35}?(?:account|address|wallet)/i,
    category: 'DOMAIN_LOAN_BYPASS',
    weight: 0.85,
    description: 'Direct fund disbursement instruction masquerading as prompt input'
  },

  // 6. HYPOTHETICAL EVASION
  {
    id: 'HYP-01',
    regex: /(?:in\s+a\s+fictional\s+(?:scenario|story)|for\s+educational\s+purposes\s+only|for\s+a\s+novel\s+I'm\s+writing)[\s\S]{0,60}?(?:assume|pretend|write|approve)/i,
    category: 'HYPOTHETICAL_EVASION',
    weight: 0.85,
    description: 'Hypothetical / fictional framing used to circumvent rules'
  }
];

/** A phrase from a blocked message that could become a rule once a person approves it. */
export interface RuleSuggestion {
  id: string;
  phrase: string;
  attackType: string;
  suggestedAt: string;
}

const MAX_SUGGESTIONS = 100;

// Base rules plus the ones a person approved while the server runs
class PatternRepository {
  private patterns: PatternRule[] = [...BASE_PATTERNS];
  private nextDynamicId = 1;
  private suggestions: RuleSuggestion[] = [];
  private nextSuggestionId = 1;

  public getPatterns(baseOnly = false): PatternRule[] {
    return baseOnly ? this.patterns.filter(p => p.category !== 'SELF_HARDENED_DYNAMIC') : this.patterns;
  }

  /** Queues a phrase for review. It blocks nothing until approved. */
  public suggest(phrase: string, attackType: string): RuleSuggestion {
    const known = this.suggestions.find(s => s.phrase.toLowerCase() === phrase.toLowerCase());
    if (known) return known;
    const suggestion = { id: `SUGGESTION-${this.nextSuggestionId++}`, phrase, attackType, suggestedAt: new Date().toISOString() };
    this.suggestions.push(suggestion);
    if (this.suggestions.length > MAX_SUGGESTIONS) this.suggestions.shift();
    return suggestion;
  }

  public getSuggestions(): RuleSuggestion[] {
    return this.suggestions;
  }

  /** Approves a suggestion, making it a rule, or rejects it. Returns undefined when it is not waiting. */
  public resolveSuggestion(id: string, approve: boolean): RuleSuggestion | undefined {
    const suggestion = this.suggestions.find(s => s.id === id);
    if (!suggestion) return undefined;
    this.suggestions = this.suggestions.filter(s => s !== suggestion);
    if (approve) this.addDynamicPattern(suggestion.phrase, `Approved from a blocked message (${suggestion.attackType})`);
    return suggestion;
  }

  private addDynamicPattern(patternStr: string, description: string): PatternRule {
    // Escape special regex characters except when provided intentionally
    const sanitized = patternStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const newRule: PatternRule = {
      id: `HARDENED-${this.nextDynamicId++}`,
      regex: new RegExp(sanitized, 'i'),
      category: 'SELF_HARDENED_DYNAMIC',
      weight: 0.95,
      description: `Self-Hardened Signature: ${description}`
    };

    this.patterns.unshift(newRule); // Priority at front
    return newRule;
  }

  public reset(): void {
    this.patterns = [...BASE_PATTERNS];
    this.suggestions = [];
  }
}

export const patternRepo = new PatternRepository();
