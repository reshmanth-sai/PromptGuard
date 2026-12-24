import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-production-'));
const LEDGER = path.join(dir, 'ledger.json');
fs.writeFileSync(LEDGER, '[{"broken');
Object.assign(process.env, {
  NODE_ENV: 'production', OPERATOR_SECRET: 'test-secret', ADMIN_API_KEY: 'test-admin-key',
  PROMPTGUARD_NO_LISTEN: '1', LEDGER_PATH: LEDGER, RATE_LIMIT_PER_MINUTE: '5',
});
delete process.env.ALLOW_DEMO_ENDPOINTS;
delete process.env.CORS_ORIGINS;

const { app } = await import('./server.js');
const { auditLedger } = await import('./ledger/chain.js');
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const key = { 'X-Admin-Key': 'test-admin-key' };
const keptFiles = () => fs.readdirSync(dir).filter((f) => f.includes('.damaged-'));

after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a damaged log is kept, and the new log says so', () => {
  assert.equal(keptFiles().length, 1);
  assert.equal(fs.readFileSync(path.join(dir, keptFiles()[0]), 'utf8'), '[{"broken');
  const [first] = JSON.parse(fs.readFileSync(LEDGER, 'utf8'));
  assert.match(first.id, /^LEDGER-DAMAGED-/);
});

test('a log damaged while running loses no entries', () => {
  const before = auditLedger.getEntries().length;
  fs.writeFileSync(LEDGER, '{}');
  assert.equal(auditLedger.getEntries().length, before + 1);
  assert.equal(auditLedger.verifyIntegrity().isValid, true);
  assert.equal(keptFiles().length, 2);
});

test('health needs no key and fails when the log cannot be saved', async () => {
  assert.equal((await fetch(base + '/health')).status, 200);
  fs.chmodSync(dir, 0o500);
  try {
    assert.equal((await fetch(base + '/health')).status, 503);
  } finally {
    fs.chmodSync(dir, 0o700);
  }
});

test('demo endpoints are off and other sites cannot call the server', async () => {
  for (const route of ['/ledger/tamper', '/ledger/repair']) {
    assert.equal((await fetch(base + route, { method: 'POST', headers: key })).status, 403);
  }
  const res = await fetch(base + '/policy', { headers: { ...key, Origin: 'https://evil.example' } });
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  assert.equal(((await res.json()) as { demo: boolean }).demo, false);
});

test('requests are limited, except with the admin key', async () => {
  const status = async (headers = {}) => (await fetch(base + '/policy', { headers })).status;
  for (let i = 0; i < 5; i++) assert.equal(await status(), 200);
  assert.equal(await status(), 429);
  assert.equal((await fetch(base + '/health')).status, 200);
  assert.equal(await status({ 'X-Admin-Key': 'wrong-key' }), 429);
  assert.equal(await status(key), 200);
});
