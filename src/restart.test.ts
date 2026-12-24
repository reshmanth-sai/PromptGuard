import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-restart-'));
Object.assign(process.env, { PROMPTGUARD_NO_LISTEN: '1', LEDGER_PATH: path.join(dir, 'ledger.json') });

const { auditLedger } = await import('./ledger/chain.js');
const record = (id: string, rawText: string) => auditLedger.recordDecision({
  id, rawText, decision: 'ALLOW', reasoning: 'r',
  layerScores: { layer0_evasionPenalty: 0, layer1_heuristicScore: 0, layer3_canaryBreached: false, compositeScore: 0 },
});
record('SET-1', 'Policy set to permissive');
record('SET-2', 'Policy set to strict');
record('SET-3', 'Rule approved: something');
record('REQ-4', 'Policy set to permissive');

const { app } = await import('./server.js');
const server = app.listen(0);
after(() => {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a restart keeps the last chosen policy, and a message cannot imitate one', async () => {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/policy`);
  assert.equal(((await res.json()) as { posture: string }).posture, 'strict');
});
