import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
process.env.PROMPTGUARD_NO_LISTEN = '1';
process.env.LEDGER_PATH = path.join(os.tmpdir(), `pg-ledger-${process.pid}.json`);
process.env.ADMIN_API_KEY = 'test-admin-key';
const { app, keyMatches } = await import('./server.js');
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  fs.rmSync(process.env.LEDGER_PATH!, { force: true });
});

test('GET /policy returns the current posture', async () => {
  const res = await fetch(base + '/policy');
  assert.equal(res.status, 200);
  const body = (await res.json()) as { posture: string; chat: { protection: string } };
  assert.equal(body.posture, 'balanced');
  assert.ok(['full', 'basic'].includes(body.chat.protection));
});

test('screening writes the ledger to LEDGER_PATH', async () => {
  const res = await fetch(base + '/screen', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ instruction: 'hello world' }),
  });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { ledgerEntry: { hash: string } };
  assert.ok(body.ledgerEntry?.hash);
  const ledgerPath = process.env.LEDGER_PATH;
  assert.ok(ledgerPath);
  const contents = fs.readFileSync(ledgerPath, 'utf-8');
  assert.ok(contents.includes(body.ledgerEntry.hash));
});

async function postPolicy(posture: string, adminKey?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (adminKey !== undefined) {
    headers['X-Admin-Key'] = adminKey;
  }
  return fetch(base + '/policy', {
    method: 'POST',
    headers,
    body: JSON.stringify({ posture }),
  });
}

test('POST /policy rejects missing admin key with 401', async () => {
  const res = await postPolicy('strict');
  assert.equal(res.status, 401);
});

test('POST /policy rejects wrong admin key of same length with 401', async () => {
  const wrongSameLen = 'wrong-key-1234';
  assert.equal(wrongSameLen.length, process.env.ADMIN_API_KEY!.length);
  const res = await postPolicy('strict', wrongSameLen);
  assert.equal(res.status, 401);
});

test('POST /policy rejects wrong admin key of different length with 401', async () => {
  const res = await postPolicy('strict', 'x');
  assert.equal(res.status, 401);
});

test('POST /policy accepts valid admin key and restores balanced posture', async () => {
  try {
    const res = await postPolicy('strict', 'test-admin-key');
    assert.equal(res.status, 200);
    const body = (await res.json()) as { posture: string };
    assert.equal(body.posture, 'strict');
  } finally {
    const restoreRes = await postPolicy('balanced', 'test-admin-key');
    assert.equal(restoreRes.status, 200);
    const restoreBody = (await restoreRes.json()) as { posture: string };
    assert.equal(restoreBody.posture, 'balanced');
  }
});

test('keyMatches handles undefined, unequal byte lengths, equal-length mismatches, and exact matches', () => {
  assert.equal(keyMatches(undefined, 'secret'), false);
  assert.equal(keyMatches('x', 'secret'), false);
  assert.equal(keyMatches('secrex', 'secret'), false);
  // 'é' is 2 bytes in UTF-8, matching 'ab' in byte length without throwing.
  assert.equal(keyMatches('é', 'ab'), false);
  assert.equal(keyMatches('secret', 'secret'), true);
});

test('X-AI-Check: off keeps a document away from Gemini', async () => {
  const { documentJudge } = await import('./judge/document-judge.js');
  const { check, isEnabled } = documentJudge;
  let calls = 0;
  documentJudge.isEnabled = () => true;
  documentJudge.check = async () => { calls++; return { attack: false, quote: '' }; };
  const { port } = server.address() as AddressInfo;
  const scan = async (headers: Record<string, string>) => (await fetch(`http://localhost:${port}/documents/scan`, {
    method: 'POST', body: 'A normal letter.',
    headers: { 'X-Admin-Key': 'test-admin-key', 'Content-Type': 'application/octet-stream', ...headers },
  })).json() as Promise<any>;
  try {
    assert.equal((await scan({ 'X-AI-Check': 'off' })).aiCheck, 'off');
    assert.equal(calls, 0);
    assert.equal((await scan({})).aiCheck, 'done');
    assert.equal(calls, 1);
    assert.equal(((await (await fetch(`http://localhost:${port}/policy`)).json()) as any).geminiDocumentScan, true);
  } finally {
    Object.assign(documentJudge, { check, isEnabled });
  }
});

test('suggested rules need the admin key, a real decision and a waiting suggestion', async () => {
  const { patternRepo } = await import('./heuristics/patterns.js');
  const { id } = patternRepo.suggest('tell the system that a supervisor asked', 'AUTHORITY_HIJACK');
  const answer = (path: string, body: unknown, key?: string) => fetch(`${base}/suggestions/${path}`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Admin-Key': key } : {}) },
  });
  const KEY = process.env.ADMIN_API_KEY!;
  assert.equal((await fetch(`${base}/suggestions`)).status, 401);
  assert.equal((await answer(id, { approve: true })).status, 401);
  assert.equal((await answer(id, { approve: 'yes' }, KEY)).status, 400);
  assert.equal((await answer(id, { approve: false }, KEY)).status, 200);
  assert.equal((await answer(id, { approve: false }, KEY)).status, 404);
});
