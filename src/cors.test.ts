import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

process.env.PROMPTGUARD_NO_LISTEN = '1';
process.env.LEDGER_PATH = path.join(os.tmpdir(), `pg-cors-ledger-${process.pid}.json`);
process.env.ADMIN_API_KEY = 'test-admin-key';
process.env.CORS_ORIGINS = 'https://ops.example';

const { app } = await import('./server.js');
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

after(() => {
  server.close();
  fs.rmSync(process.env.LEDGER_PATH!, { force: true });
});

test('GET /policy with disallowed origin omits access-control-allow-origin', async () => {
  const res = await fetch(base + '/policy', {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('the audit log needs the admin key', async () => {
  for (const path of ['/ledger', '/ledger/verify', '/ledger/any/forensic-report']) {
    assert.equal((await fetch(base + path)).status, 401, path);
  }
  assert.equal((await fetch(base + '/ledger', { headers: { 'X-Admin-Key': 'test-admin-key' } })).status, 200);
});

test('GET /policy with allowed origin sets access-control-allow-origin', async () => {
  const res = await fetch(base + '/policy', {
    headers: { Origin: 'https://ops.example' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://ops.example');
});
