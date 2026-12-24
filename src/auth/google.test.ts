import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

const ORIGIN = 'https://pg.example';
Object.assign(process.env, {
  PROMPTGUARD_NO_LISTEN: '1', LEDGER_PATH: path.join(os.tmpdir(), `pg-login-${process.pid}.json`),
  GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', PUBLIC_URL: `${ORIGIN}/`, LOGIN_ALLOWED: 'Pat@gmail.com, @bank.example, old@left.example',
});
delete process.env.ADMIN_API_KEY;

const { app } = await import('../server.js');
const { allowedEmail } = await import('./google.js');
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => {
  server.close();
  fs.rmSync(process.env.LEDGER_PATH!, { force: true });
});

// Stands in for Google's token endpoint.
const realFetch = globalThis.fetch;
const good = { iss: 'https://accounts.google.com', aud: 'client', exp: Date.now() / 1000 + 600, email: 'ann@bank.example', email_verified: true, hd: 'bank.example' };
let claims: object = good;
let sent: URLSearchParams | undefined;
globalThis.fetch = async (url, init) => {
  if (String(url) !== 'https://oauth2.googleapis.com/token') return realFetch(url, init);
  sent = init!.body as URLSearchParams;
  return Response.json({ id_token: `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s` });
};

const get = (url: string, cookie = '') => realFetch(base + url, { redirect: 'manual', headers: { cookie } });
const cookies = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

async function signIn(as: object, change: { state?: string; cookie?: string } = {}) {
  claims = as;
  const start = await get('/auth/google');
  const state = change.state ?? new URL(start.headers.get('location')!).searchParams.get('state')!;
  return get(`/auth/callback?code=c&state=${state}`, change.cookie ?? cookies(start));
}
const session = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith('__Host-pg_session='));

test('only listed accounts that Google vouches for are allowed', () => {
  const email = (c: object) => allowedEmail({ email_verified: true, ...c });
  assert.equal(email({ email: 'pat@gmail.com' }), 'pat@gmail.com');
  assert.equal(email({ email: 'Ann@bank.example', hd: 'bank.example' }), 'ann@bank.example');
  assert.equal(email({ email: 'someone@gmail.com' }), undefined);
  assert.equal(email({ email: 'pat@gmail.com', email_verified: false }), undefined);
  // Personal accounts that only carry a company address.
  assert.equal(email({ email: 'ann@bank.example' }), undefined);
  assert.equal(email({ email: 'old@left.example' }), undefined);
  assert.equal(email({ email: 'x@evil.example', hd: 'evil.example' }), undefined);
  assert.equal(email({}), undefined);
});

test('a listed person can sign in, change settings, is named in the log, and can sign out', async () => {
  assert.equal((await get('/ledger')).status, 401);
  const res = await signIn(good);
  assert.equal(res.headers.get('location'), '/');
  assert.match(session(res)!, /HttpOnly; Secure; SameSite=Lax/);
  assert.ok(sent!.get('code_verifier'));

  const cookie = session(res)!.split(';')[0];
  assert.deepEqual(await (await get('/auth/me', cookie)).json(), { login: true, user: 'ann@bank.example' });
  const post = (url: string, from: string) => realFetch(base + url, {
    method: 'POST', headers: { cookie, origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify({ posture: 'strict' }),
  });
  assert.equal((await post('/policy', 'https://other.bank.example')).status, 401);
  assert.equal((await post('/policy', ORIGIN)).status, 200);
  const { entries } = (await (await get('/ledger', cookie)).json()) as { entries: Array<{ rawSnippet: string; reasoning: string }> };
  assert.equal(entries.at(-1)!.rawSnippet, 'Policy set to strict');
  assert.match(entries.at(-1)!.reasoning, /ann@bank\.example/);

  assert.equal((await post('/auth/logout', ORIGIN)).status, 200);
  assert.equal((await get('/ledger', cookie)).status, 401);
});

test('sign-ins that are not genuine get no session', async () => {
  const denied = await signIn({ ...good, email: 'x@gmail.com', hd: undefined });
  assert.equal(denied.headers.get('location'), '/?signin=denied');
  assert.equal(session(denied), undefined);
  const failed = [
    () => signIn({ ...good, aud: 'another-app' }),
    () => signIn({ ...good, iss: 'https://evil.example' }),
    () => signIn({ ...good, exp: Date.now() / 1000 - 1 }),
    () => signIn({ ...good, exp: undefined }),
    () => signIn(good, { state: 'guessed' }),
    () => signIn(good, { cookie: '' }),
    () => signIn(good, { state: '', cookie: '__Host-pg_signin=.' }),
  ];
  for (const attempt of failed) {
    const res = await attempt();
    assert.equal(res.headers.get('location'), '/?signin=failed');
    assert.equal(session(res), undefined);
  }
  assert.equal((await get('/ledger', '__Host-pg_session=guess')).status, 401);
  assert.equal((await get('/auth/callback?error=access_denied')).headers.get('location'), '/?signin=cancelled');
});
