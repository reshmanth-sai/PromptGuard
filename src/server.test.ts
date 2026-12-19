import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
process.env.PROMPTGUARD_NO_LISTEN = '1';
process.env.LEDGER_PATH = path.join(os.tmpdir(), `pg-ledger-${process.pid}.json`);
process.env.ADMIN_API_KEY = 'test-admin-key';
const { app } = await import('./server.js');
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  fs.rmSync(process.env.LEDGER_PATH!, { force: true });
});

test('GET /policy returns the current posture', async () => {
  const res = await fetch(base + '/policy');
  assert.equal(res.status, 200);
  const body = (await res.json()) as { posture: string };
  assert.equal(body.posture, 'balanced');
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
