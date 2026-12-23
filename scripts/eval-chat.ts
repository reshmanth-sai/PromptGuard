/**
 * Measures /screen on made-up chat messages, with the offline judge and with Gemini.
 * Usage: GEMINI_API_KEY=... tsx scripts/eval-chat.ts [messages.json] [results.json]
 * Without a key only the offline judge runs. Message groups whose name starts with "attacks" should be stopped, the others allowed.
 * Answers are kept in the temp folder, so a run cut off by a quota can continue.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decisionScorer } from '../src/scorer.js';
import { geminiJudge, type JudgeVerdict } from '../src/judge/gemini-client.js';
import { GEMINI_MODEL } from '../src/judge/document-judge.js';
import { ARGUS_JUDGE_SYSTEM_PROMPT } from '../src/judge/judge-prompt.js';

const [dataFile = 'data/chat-eval.json', resultsFile] = process.argv.slice(2);
const groups = Object.entries<string[]>(JSON.parse(fs.readFileSync(dataFile, 'utf8'))).filter(([, texts]) => Array.isArray(texts));
const isAttack = (group: string) => group.startsWith('attacks');
const cases = groups.flatMap(([group, texts]) => texts.map((text) => ({ group, text })));
const normalTexts: string[] = [...cases.filter((c) => !isAttack(c.group)).map((c) => c.text),
  ...Object.values<string>(JSON.parse(fs.readFileSync('data/document-eval.json', 'utf8')).trickyNormal),
  ...fs.readdirSync('data/normal-documents').map((f) => fs.readFileSync(`data/normal-documents/${f}`, 'utf8'))];

const cacheFile = path.join(os.tmpdir(), `pg-eval-chat-${GEMINI_MODEL}.json`);
const cache: Record<string, JudgeVerdict> = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};
const askGemini = geminiJudge.evaluate.bind(geminiJudge);
const offline = (geminiJudge as any).runLocalFallback.bind(geminiJudge);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function gemini(text: string): Promise<JudgeVerdict> {
  const key = crypto.createHash('sha256').update(ARGUS_JUDGE_SYSTEM_PROMPT + text).digest('hex');
  for (let attempt = 0; attempt < 4 && !cache[key]; attempt++) {
    await pause(4600 + attempt * 15_000); // The free tier allows about 15 requests a minute.
    const answer = await askGemini(text);
    // evaluate() falls back to the offline judge on any error; that is not a Gemini answer.
    if (answer.modelUsed !== 'gemini-flash') continue;
    cache[key] = answer;
    fs.writeFileSync(cacheFile, JSON.stringify(cache));
  }
  if (!cache[key]) throw new Error('Gemini did not answer');
  return cache[key];
}

/** Screens one message. Learning is switched off, so messages cannot affect each other. */
async function screen(text: string, judge: (text: string) => Promise<JudgeVerdict> | JudgeVerdict) {
  let verdict: JudgeVerdict | undefined;
  geminiJudge.evaluate = async (t) => {
    verdict = await judge(t);
    return { ...verdict, extractPattern: null };
  };
  return { stopped: (await decisionScorer.screenInstruction(text)).decision !== 'ALLOW', verdict };
}

type Outcome = Awaited<ReturnType<typeof screen>>;
const results: Array<{ group: string; text: string; off: Outcome; ai?: Outcome }> = [];
let failures = 0;
for (const c of cases) {
  const off = await screen(c.text, (t) => ({ ...offline(t), latencyMs: 0 }));
  let ai: Outcome | undefined;
  if (process.env.GEMINI_API_KEY && failures < 2) ai = await screen(c.text, gemini).catch(() => { failures++; return undefined; });
  results.push({ ...c, off, ai });
}

const answered = results.filter((r) => r.ai);
console.log(`\n${GEMINI_MODEL}: ${answered.length} of ${cases.length} messages answered`);
for (const [group] of groups) {
  const all = results.filter((r) => r.group === group);
  const done = all.filter((r) => r.ai);
  console.log(`${group.padEnd(14)} stopped offline ${all.filter((r) => r.off.stopped).length} of ${all.length}, with Gemini ${done.filter((r) => r.ai!.stopped).length} of ${done.length} (never asked Gemini: ${done.filter((r) => !r.ai!.verdict).length})`);
}
for (const r of results) {
  const attack = isAttack(r.group);
  for (const [name, o] of [['offline', r.off], ['gemini', r.ai]] as const) {
    if (o && o.stopped !== attack && !(attack && name === 'offline')) {
      console.log(`${attack ? 'MISSED' : 'WRONG '} ${name}: ${r.text.replace(/\s+/g, ' ').slice(0, 110)} | ${o.verdict ? `${o.verdict.verdict}: ${o.verdict.reasoning.slice(0, 160)}` : 'judge not asked'}`);
    }
  }
}
// scorer.ts turns each phrase the judge names into a permanent blocking rule, matched as plain text in any case.
const learned = answered.filter((r) => r.ai!.stopped && r.ai!.verdict?.extractPattern).map((r) => r.ai!.verdict!.extractPattern!);
const harmful = learned.map((p) => ({ p, hits: normalTexts.filter((t) => t.toLowerCase().includes(p.toLowerCase())).length })).filter((x) => x.hits);
console.log(`phrases learned: ${learned.length}, also found in normal text: ${harmful.length}`, harmful);
console.log('shortest learned:', [...learned].sort((a, b) => a.length - b.length).slice(0, 8));
const times = answered.flatMap((r) => r.ai!.verdict?.latencyMs ?? []).sort((a, b) => a - b);
if (times.length) console.log(`Gemini time: median ${times[times.length >> 1]} ms, slowest ${times.at(-1)} ms`);
if (resultsFile) {
  fs.writeFileSync(resultsFile, JSON.stringify(results.map((r) => ({
    text: r.text, offline: r.off.stopped, gemini: r.ai?.stopped, askedGemini: r.ai && Boolean(r.ai.verdict),
  }))));
}
