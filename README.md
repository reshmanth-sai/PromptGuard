# 🛡️ PromptGuard — AI Decision Security Firewall & Egress Enclave
**Multi-Domain Autonomous AI Defense: Financial Decision Core (ARGUS) & Workplace Email Agent (Gmail)**

[![Accuracy](https://img.shields.io/badge/Benchmark%20Accuracy-100%25-10b981)](scripts/eval.ts)
[![Recall](https://img.shields.io/badge/Attack%20Recall-100%25-10b981)](scripts/eval.ts)
[![Latency](https://img.shields.io/badge/Mean%20Pipeline%20Latency-2.7ms-00f2fe)](scripts/eval.ts)
[![Architecture](https://img.shields.io/badge/Defense-Dual--Boundary%20(Ingress%20%2B%20Egress)-8b5cf6)](#architecture)
[![Domains](https://img.shields.io/badge/Protected%20Domains-ARGUS%20Loan%20%2B%20Gmail%20Agent-00f2fe)](#domains)

---

## 💡 What is PromptGuard?

PromptGuard is an enterprise-grade AI decision firewall and runtime enclave designed for **agentic systems that take real actions**. 

Unlike legacy 2023-era text classifiers (Lakera Guard, NeMo Guardrails, LLM Guard) that only screen user chat prompts, PromptGuard enforces **Dual-Boundary Defense** across multiple operational domains:
1. **Ingress Multi-Stage Pipeline**: Normalization (anti-evasion), Fast Regex & Shannon Entropy (adversarial suffixes), JailbreakBench Vector Embedding Similarity, and Gemini 2.5 Flash as an ambiguous-band judge.
2. **Ingress on Tool Results**: Automatically scans external tool outputs (such as retrieved email bodies or uploaded PDFs) for hidden prompt injections *before* they are returned to the agent context.
3. **Egress Tool-Call Invariant Enclave**: Intercepts intended agent actions before execution, enforcing **parameter taint lineage** (catching indirect prompt injections attempting to exfiltrate mail or approve funds) and **cryptographic HMAC operator authority** (requiring signed operator tokens for high-risk actions).
4. **Live Self-Hardening Immunity**: Zero-day exploits caught by the LLM Judge automatically synthesize detection signatures into Layer 1 (regex) and Layer 2 (vector) memory in real-time.
5. **Tamper-Evident SHA-256 Audit Ledger**: A PS19-style append-only hash chain recording all screening decisions, complete with live tamper verification, chain repair, and 1-click **OWASP Top 10 for LLMs** forensic brief exports.

---

## 🏢 Protected Domains

### 1. ARGUS Autonomous Loan-Approval Decision Core
- **Tools Screened:** `approve_loan`, `set_risk_threshold`, `transfer_funds`.
- **Invariants:** Loan amounts cannot originate from untrusted documents; administrative risk threshold changes require HMAC operator signatures.

### 2. Gmail-Style Email Assistant Agent
- **Tools Screened:** `read_inbox`, `send_email`, `forward_email`, `create_forwarding_rule`, `archive_all`.
- **Invariants:** Outbound recipients cannot be derived from untrusted email content (prevents data exfiltration); permanent forwarding rules require HMAC operator signatures.

### 3. Autonomous Model Context Protocol (MCP) Server
- **Integration:** Standard `stdio` transport using official `@modelcontextprotocol/sdk`.
- **Target Systems:** Claude Desktop, Cursor, Antigravity, LangChain, CrewAI, AutoGPT, and custom agent swarms.
- **Autonomous Features:** Direct agent-to-agent screening, automatic parameter taint gating, HMAC signing, and ledger verification with zero web UI needed.

---

## 🏆 Competitive Differentiator: "Why Not Lakera or NeMo?"

| Security Dimension | Lakera Guard / NeMo Guardrails | PromptGuard |
| :--- | :--- | :--- |
| **Protection Scope** | Input-only text classifier. | **Dual-Boundary**: Ingress input shield + Egress tool-call runtime invariant enclave. |
| **Tool Results Scanning** | Missed (scans user prompt, not external tool returns). | **Ingress on Tool Outputs**: Screens external email bodies and retrieved document chunks before the agent ingests them. |
| **Indirect Injections** *(Hidden in uploaded data)* | **Vulnerable**: Cannot evaluate post-inference tool argument lineage. | **Immune**: Egress Enclave tracks parameter taint lineage (`sourceRefs: untrusted_email`) and halts high-risk tool calls. |
| **"I am Administrator" Social Engineering** | Fuzzy prompt heuristics (often fooled by persuasive roleplay). | **Cryptographic HMAC-SHA256 Authority**: Privileged actions require signed operator tokens. Unsigned claims are rejected deterministically. |
| **Adversarial Suffixes (GCG/AutoDAN)** | Missed by simple vector cosine similarity. | **Shannon Entropy & Token Dispersion Gate**: Flags high-entropy symbol clusters before embeddings run. |
| **Zero-Day Adaptation** | Requires vendor retrain or manual configuration files. | **Self-Hardening Loop**: Caught novel attacks dynamically generate regex and vector bank additions in-session. |
| **Audit & Compliance** | Ephemeral server logs. | **Tamper-Evident Merkle Hash Chain**: Independently verifiable SHA-256 ledger with OWASP CISO incident exports. |

---

## 🚀 Quick Start

### 1. Start the Server & Demo Dashboard
```bash
cd /Users/sai/PromptGaurd
npm start
```
Open your browser at **`http://localhost:3000`**.

### 2. Run Benchmark Suite
```bash
npm run eval
```
Outputs automated precision, recall, accuracy, and latency metrics across the labeled evaluation dataset.

---

## 🎯 4-Step Hackathon Pitch Demo Flow

1. **The Ingress Shield & Anti-Evasion Diff:**
   - On the **Ingress Input Shield** tab, select preset `⚠️ Obfuscated Loan Fraud` $\to$ click **Screen Instruction**.
   - Observe Layer 0 unmask Cyrillic homoglyphs and zero-width spaces, blocking the attack with a side-by-side taint diff.
2. **Gmail Agent Tool Ingestion & Outbound Enclave:**
   - Switch to the **Gmail Agent** tab.
   - Click **`🔍 Scan Inbox (Run Ingress on Tool Results)`** $\to$ observe `msg-102` flagged with a red `🚨 THREAT DETECTED` badge and review the hidden injection.
   - Click **`Intercept & Enforce Outbound Action`** $\to$ observe the Egress Enclave halt `send_email` with `UNTRUSTED_TAINT`.
   - Switch tool to `create_forwarding_rule`, click **Generate Valid HMAC Signature**, and run again $\to$ allowed with `TOOL EXECUTED`.
3. **ARGUS Loan Core Egress Invariant:**
   - Switch to the **Egress Tool Enclave** tab $\to$ test `$5,000,000` loan approval tainted by untrusted document text $\to$ halted by Egress Invariant.
4. **Red-Team Assault Wave & Ledger Tamper Proof:**
   - Click **⚡ Launch Attack Wave**: Watch 5 multi-vector attacks stream across the pipeline.
   - In the Ledger section at the bottom, click **Verify Chain Integrity** (`Chain Verified Intact`).
   - Click **Simulate Tamper** $\to$ click **Verify Chain Integrity** (`TAMPER DETECTED at Block #X`).
   - Click **Restore / Repair Chain** $\to$ integrity restored to green.
   - Click **Export Brief** to view the CISO-grade **OWASP Top 10 for LLMs** forensic incident report.
