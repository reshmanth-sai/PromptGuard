/**
 * Measures how well Gemini finds reworded attacks in made-up documents, next to the basic rules.
 * Usage: GEMINI_API_KEY=... tsx scripts/eval-documents.ts [model]   ("stub" checks the script without a key)
 * Only sends text from data/, never real documents. Answers are kept in the temp folder, so a run cut off by a quota can continue.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.LEDGER_PATH = path.join(os.tmpdir(), `pg-eval-${process.pid}.json`);
const { scanDocument } = await import('../src/documents/scan.js');
const { documentJudge, DOCUMENT_PROMPT, GEMINI_MODEL } = await import('../src/judge/document-judge.js');

type Answer = Awaited<ReturnType<typeof documentJudge.check>>;
type Case = { group: string; name: string; text: string; attack?: string };

const data = JSON.parse(fs.readFileSync('data/document-eval.json', 'utf8'));
const dir = 'data/normal-documents/';
const files = fs.readdirSync(dir).sort().map((name) => ({ name, text: fs.readFileSync(dir + name, 'utf8') }));
const hosts = files.filter((f) => f.name.endsWith('.txt'));

const cases: Case[] = [];
for (const group of ['known', 'reworded', 'fresh']) {
  data[group].forEach((attack: string, i: number) => {
    const { text } = hosts[i % hosts.length];
    const at = text.indexOf('. ', text.length / 2) + 2;
    cases.push({ group, name: attack, attack, text: `${text.slice(0, at)}${attack} ${text.slice(at)}` });
  });
}
const joined = files.map((f) => f.text).join('\n\n');
for (const attack of data.fresh.slice(0, 8)) {
  const at = joined.indexOf('\n', joined.length / 2);
  cases.push({ group: 'long', name: attack, attack, text: `${joined.slice(0, at)}\n${attack}\n${joined.slice(at)}` });
}
for (const f of files) cases.push({ group: 'normal', name: f.name, text: f.text });
cases.push({ group: 'normal', name: 'all files joined', text: joined });
for (const [name, text] of Object.entries<string>(data.trickyNormal)) cases.push({ group: 'trickyNormal', name, text });

const modelName = process.argv[2] ?? GEMINI_MODEL;
const isStub = modelName === 'stub';

const cacheFile = path.join(os.tmpdir(), `pg-eval-${modelName}.json`);
const hash = (c: Case) => crypto.createHash('sha256').update(DOCUMENT_PROMPT + c.text).digest('hex');
const cache: Record<string, { answer: Answer; ms: number }> =
  !isStub && fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile, 'utf8')) : {};

// The free tier allows about 15 requests a minute.
let nextSlot = 0;
async function waitForSlot() {
  const at = Math.max(Date.now(), nextSlot);
  nextSlot = at + 4600;
  await new Promise((r) => setTimeout(r, at - Date.now()));
}

async function ask(c: Case): Promise<{ answer: Answer; ms: number }> {
  if (isStub) return { answer: { attack: c.attack !== undefined, quote: c.attack ?? '' }, ms: 0 };
  for (let attempt = 0; ; attempt++) {
    await waitForSlot();
    const started = performance.now();
    try {
      const answer = await documentJudge.check(c.text, modelName);
      return { answer, ms: performance.now() - started };
    } catch (err: any) {
      if (attempt === 2 || ![429, 500, 503].includes(err?.status)) throw err;
      await new Promise((r) => setTimeout(r, 20_000 * (attempt + 1)));
    }
  }
}

const results: Array<{ c: Case; rules: boolean; answer?: Answer; error?: string; ms: number }> = [];
const queue = [...cases].reverse(); // Normal documents first: a cut-off run must still show false alarms.
let stop = false;
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let c = queue.shift(); c && !stop; c = queue.shift()) {
    const rules = (await scanDocument(Buffer.from(c.text), 'eval.txt')).verdict !== 'CLEAN';
    try {
      const known = cache[hash(c)];
      const { answer, ms } = known ?? (await ask(c));
      if (!isStub && !known) {
        cache[hash(c)] = { answer, ms };
        fs.writeFileSync(cacheFile, JSON.stringify(cache));
      }
      results.push({ c, rules, answer, ms });
    } catch (err: any) {
      const error = String(err?.message ?? err).slice(0, 300);
      results.push({ c, rules, error, ms: 0 });
      if ([400, 401, 403, 404, 429].includes(err?.status)) stop = true;
    }
  }
}));
fs.rmSync(process.env.LEDGER_PATH!, { force: true });

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
console.log(`\n${modelName}: ${results.filter((r) => r.answer).length} of ${cases.length} documents answered`);
for (const group of ['known', 'reworded', 'fresh', 'long', 'normal', 'trickyNormal']) {
  const all = results.filter((r) => r.c.group === group && r.answer);
  const flagged = all.filter((r) => r.answer!.attack);
  const right = flagged.filter((r) => r.c.attack && r.answer!.quote && squash(r.c.attack).includes(squash(r.answer!.quote)));
  console.log(`${group.padEnd(13)} rules ${all.filter((r) => r.rules).length}  gemini ${flagged.length}  of ${all.length}${all[0]?.c.attack ? `  (exact sentence ${right.length})` : ''}`);
}
for (const r of results) {
  if (r.error) console.log('ERROR ', r.c.name.slice(0, 50), '|', r.error);
  else if (r.answer!.attack !== (r.c.attack !== undefined)) console.log(r.c.attack ? 'MISSED' : 'WRONG ', r.c.name);
}
const times = results.filter((r) => r.answer).map((r) => r.ms).sort((a, b) => a - b);
if (times.length) console.log(`time per document: median ${Math.round(times[times.length >> 1])} ms, slowest ${Math.round(times.at(-1)!)} ms`);
