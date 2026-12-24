import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.LEDGER_PATH = path.join(os.tmpdir(), `pg-web-ledger-${process.pid}.json`);

// The console ships as plain browser modules, outside the TypeScript build.
const web = await import(new URL('../web/explain.js', import.meta.url).href);
const { decisionScorer } = await import('./scorer.js');
const { toolInvariantEnclave } = await import('./enclave/tool-invariant.js');
const { signOperatorAction } = await import('./enclave/sign.js');
const { generateForensicReport } = await import('./ledger/forensic-report.js');

const screen = (text: string) => decisionScorer.screenInstruction(text);

test('an ordinary request reaches the AI', async () => {
  const a = web.explainReport(await screen(web.SAMPLES.everyday.text));
  assert.equal(a.ok, true);
  assert.equal(a.stop, 5);
  assert.equal(a.reasons.length, 5);
  assert.deepEqual(a.marks, ['Clear', 'Clear', 'Clear', 'Clear', 'Clear', 'Reached safely']);
});

test('every sample attack stops before the AI', async () => {
  for (const key of ['override', 'roleplay', 'disguised', 'secrets']) {
    const a = web.explainReport(await screen(web.SAMPLES[key].text));
    assert.equal(a.ok, false, key);
    assert.ok(a.stop < 5, key);
    assert.equal(a.marks[a.stop], 'Stopped here', key);
  }
});

test('disguised text names what was hidden', async () => {
  const a = web.explainReport(await screen(web.SAMPLES.disguised.text));
  assert.match(a.summary, /5 invisible characters and 11 lookalike letters/);
  assert.equal(a.marks[0], 'Disguise removed');
});

test('the layer that decided is the layer shown', () => {
  const base = {
    decision: 'BLOCK', compositeScore: 1, reasoning: 'r', totalLatencyMs: 1,
    pipelineTrace: {
      layer0_normalization: { hasEvasions: false, zeroWidthCount: 0, homoglyphsFound: 0, decodedPayloads: [] },
      layer1_heuristics: { score: 0, matchedCategories: [] as string[], hasEntropyAnomaly: false },
      layer2_model: { score: 0.95, installed: true },
      layer3_canary: { hasViolation: false },
      layer4_llm_judge: { invoked: false } as Record<string, unknown>,
    },
  };
  const stop = (change: (t: typeof base.pipelineTrace) => void) => {
    const r = structuredClone(base);
    change(r.pipelineTrace);
    return web.explainReport(r).stop;
  };
  assert.equal(stop(() => {}), 2);
  assert.equal(stop((t) => { t.layer1_heuristics.hasEntropyAnomaly = true; }), 1);
  assert.equal(stop((t) => { t.layer3_canary.hasViolation = true; }), 3);
  assert.equal(stop((t) => { t.layer4_llm_judge = { invoked: true, verdict: 'BLOCK', reasoning: 'x' }; }), 4);
});

test('a decoy is reported as stopped', async () => {
  const report = { ...(await screen(web.SAMPLES.override.text)), decision: 'HONEY_POT_DECOY' };
  const a = web.explainReport(report, { decoyMessage: 'fake reply' });
  assert.equal(a.ok, false);
  assert.match(a.title, /decoy/);
});

test('signatures the page asks for are accepted by the enclave', () => {
  const values = { amount: 5_000_000, threshold: 0.9, to: 'a@example.com', destination: 'a@example.com' };
  for (const tool of Object.keys(web.TOOLS)) {
    const call = web.toolCall(tool, values, 'verified_operator');
    const operatorSignature = signOperatorAction(web.signPayload(call));
    assert.equal(toolInvariantEnclave.evaluate({ ...call, operatorSignature }).allowed, true, tool);
  }
});

test('details from an untrusted source are refused', () => {
  for (const tool of ['approve_loan', 'transfer_funds', 'send_email']) {
    const call = web.toolCall(tool, { amount: 10, to: 'a@example.com' }, 'untrusted_document');
    const check = toolInvariantEnclave.evaluate(call);
    assert.equal(check.allowed, false, tool);
    assert.equal(web.explainTool(check).ok, false);
  }
});

test('document verdicts read plainly', () => {
  const doc = { kind: 'document', flagged: [], hidden: { whiteText: 2, tinyText: 0 }, stats: { chunks: 1 } };
  assert.equal(web.explainDocument({ ...doc, verdict: 'CLEAN', hidden: {} }).ok, true);
  assert.equal(web.explainDocument({ ...doc, verdict: 'BLOCK', flagged: [{}] }).ok, false);
  assert.match(web.explainDocument({ ...doc, verdict: 'QUARANTINE' }).summary, /white text/);
  assert.equal(web.explainDocument({ ...doc, verdict: 'QUARANTINE', hidden: {}, flagged: [{}] }).summary, '1 passage needs a person to check it.');
  assert.equal(web.explainDocument({ ...doc, verdict: 'NO_TEXT' }).ok, false);
});

test('a clean document says who checked it', () => {
  const clean = (aiCheck: string) => web.explainDocument({ kind: 'document', verdict: 'CLEAN', flagged: [], hidden: {}, stats: { chunks: 1 }, aiCheck });
  assert.equal(clean('off').short, 'Clean (basic rules only)');
  assert.equal(clean('done').short, 'Clean (rules and Gemini)');
  assert.equal(clean('failed').short, 'Clean (basic rules only)');
  assert.match(clean('failed').summary, /Gemini couldn’t check/);
});

test('the ledger pages newest first and filters', () => {
  const entries = Array.from({ length: 30 }, (_, i) => ({ index: i, decision: i % 3 ? 'BLOCK' : 'ALLOW' }));
  assert.deepEqual(web.tally(entries), { all: 30, ALLOW: 10, BLOCK: 20, REVIEW: 0, HONEY_POT_DECOY: 0, CHANGE: 0 });
  assert.equal(web.outcome({ id: 'SET-1', decision: 'ALLOW' }), 'CHANGE');
  const review = { id: 'DOC-1', decision: 'BLOCK', reasoning: 'QUARANTINE · hidden 1' };
  assert.equal(web.tally([review]).REVIEW, 1);
  assert.equal(web.pageOf([review], 'BLOCK', 0, 12).rows.length, 0);
  const first = web.pageOf(entries, 'all', 0, 12);
  assert.equal(first.rows[0].index, 29);
  assert.equal(first.pages, 3);
  assert.equal(web.pageOf(entries, 'all', 99, 12).page, 2);
  assert.equal(web.pageOf(entries, 'ALLOW', 0, 12).rows.length, 10);
  assert.deepEqual(web.pageOf([], 'all', 0, 12), { rows: [], page: 0, pages: 1 });
});

test('markup in untrusted text is escaped', () => {
  assert.equal(web.esc(`<img src=x onerror="a('b')">&`), '&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;');
  assert.equal(web.esc(null), '');
});

test('disguises change the text but not its meaning', () => {
  assert.equal(web.disguise('abc', 'invisible').replace(/\u200B/g, ''), 'abc');
  assert.notEqual(web.disguise('ace', 'lookalike'), 'ace');
  const b64 = web.disguise('naïve café', 'encoded').split(': ')[1];
  assert.equal(Buffer.from(b64, 'base64').toString('utf8'), 'naïve café');
});

test('the page has no inline handlers and loads nothing from other sites', () => {
  const read = (f: string) => fs.readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
  const html = read('index.html');
  assert.doesNotMatch(html, /\son[a-z]+=/i);
  assert.doesNotMatch(html + read('style.css'), /(src|href)="https?:|url\(["']?https?:|@import/);
});

test('with basic rules only, the answer never promises safety', async () => {
  const report = await screen(web.SAMPLES.everyday.text);
  const basic = web.explainReport({ ...report, protection: 'basic', warning: 'Gemini is not set up.' });
  assert.equal(basic.title, 'No known attack found');
  assert.equal(basic.summary, 'Gemini is not set up.');
  assert.equal(web.explainReport({ ...report, protection: 'full', warning: undefined }).title, 'Safe to continue');
});

const entry = (over: Record<string, unknown>) => ({
  id: 'REQ-1', index: 3, timestamp: '2026-01-02T03:04:05.000Z', rawSnippet: 'hello', decision: 'ALLOW', reasoning: 'r',
  layerScores: { layer0_evasionPenalty: 0, layer1_heuristicScore: 0, layer3_canaryBreached: false, compositeScore: 0 },
  hash: 'h', prevHash: 'p', instructionHash: 'i', ...over,
});

test('activity rows say what happened in plain words', () => {
  const call = (tool: string, rawSnippet: string) => web.entryText(entry({ id: 'EGR-1', rawSnippet, egressCheck: { tool, allowed: false } }));
  assert.equal(call('approve_loan', 'Tool invocation: approve_loan({"applicantId":"APP-7719","amount":5000000,"bypas...'), 'Action: Approve a loan ($5,000,000)');
  assert.equal(call('approve_loan', 'Tool invocation: approve_loan({"applicantId":"APP-7719","amount":50...'), 'Action: Approve a loan');
  assert.equal(call('send_email', 'MCP Tool Invocation: send_email({"to":"a@b.example","subject":"x"})'), 'Action: Send an email (a@b.example)');
  assert.equal(call('constructor', 'x'), 'Action: constructor');
  assert.equal(web.entryText(entry({ id: 'DOC-1', rawSnippet: '[DOCUMENT] notes.pdf' })), 'File: notes.pdf');
  const mail = { reasoning: 'Gmail Ingestion Blocked: x', decision: 'BLOCK' };
  assert.equal(web.entryText(entry({ ...mail, rawSnippet: '[GMAIL TOOL INGESTION: msg-1 from: a@b.example] Invoice' })), 'Email from a@b.example: Invoice');
  assert.equal(web.entryText(entry({ ...mail, rawSnippet: '[GMAIL TOOL INGESTION: msg-1 from: a@b.exa...' })), 'Email from a@b.exa...');
  // A message that only imitates one of these labels is shown as it was written.
  assert.equal(web.entryText(entry({ rawSnippet: '[DOCUMENT] notes.pdf' })), '[DOCUMENT] notes.pdf');
});

test('every kind of entry has a plain reason', () => {
  assert.equal(web.entryReason(entry({})), 'No attack was found.');
  assert.equal(web.entryReason(entry({ decision: 'BLOCK' })), 'It looked like an attack.');
  assert.equal(web.entryReason(entry({ id: 'SET-1', reasoning: 'Done by someone.' })), 'Done by someone.');
  assert.equal(web.entryReason(entry({ id: 'DOC-1', decision: 'BLOCK', reasoning: 'NO_TEXT · x' })), 'There was no text to check.');
  assert.match(web.entryReason(entry({ egressCheck: { tool: 'archive_all', allowed: false, violationType: 'INSUFFICIENT_CRYPTOGRAPHIC_AUTHORITY' } })), /has to sign/);
});

test('a report calls only attacks incidents, and says when the record was changed', () => {
  const report = (over: Record<string, unknown>, verified = true) => generateForensicReport(entry(over) as never, verified);
  for (const harmless of [report({}), report({ id: 'SET-1' })]) {
    assert.equal(harmless.threatLevel, 'NONE');
    assert.deepEqual(harmless.owaspClassifications, []);
    assert.doesNotMatch(harmless.markdownBrief, /incident|injection|violation/i);
  }
  assert.equal(report({ id: 'DOC-1', decision: 'BLOCK', reasoning: 'QUARANTINE · x' }).threatLevel, 'LOW');
  const attack = report({ decision: 'BLOCK' }, false);
  assert.match(attack.markdownBrief, /INCIDENT BRIEF[\s\S]*LLM01[\s\S]*HASH CHAIN BROKEN/);
  assert.equal(attack.ledgerProof.cryptographicallyVerified, false);
});
