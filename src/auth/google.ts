/**
 * Sign in with Google for people using the console. Programs keep using the admin key.
 * Off unless GOOGLE_CLIENT_ID is set.
 */
import crypto from 'node:crypto';
import { Router, type CookieOptions, type Request } from 'express';

const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, PUBLIC_URL, LOGIN_ALLOWED } = process.env;
export const loginEnabled = Boolean(GOOGLE_CLIENT_ID);

const allowed = (LOGIN_ALLOWED ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
let origin = '';
if (loginEnabled) {
  if (!GOOGLE_CLIENT_SECRET || !PUBLIC_URL || allowed.length === 0) {
    throw new Error('Google sign-in also needs GOOGLE_CLIENT_SECRET, PUBLIC_URL and LOGIN_ALLOWED.');
  }
  const url = new URL(PUBLIC_URL);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') throw new Error('PUBLIC_URL must start with https:// (http:// works only for localhost).');
  origin = url.origin;
}

const secure = origin.startsWith('https:');
const COOKIE: CookieOptions = { httpOnly: true, secure, sameSite: 'lax', path: '/' };
const SESSION = secure ? '__Host-pg_session' : 'pg_session';
const PENDING = secure ? '__Host-pg_signin' : 'pg_signin';
const SESSION_MS = 8 * 60 * 60 * 1000;

// shortcut: sessions live in this process, so a restart signs everyone out; move them to a shared store when running more than one server.
const sessions = new Map<string, { email: string; expires: number }>();

const random = () => crypto.randomBytes(32).toString('base64url');
const cookie = (req: Request, name: string) =>
  req.headers.cookie?.split('; ').find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

interface Claims { iss?: string; aud?: string; exp?: number; email?: string; email_verified?: boolean; hd?: string }

/** The email when this Google account may sign in. LOGIN_ALLOWED holds emails and @domains. */
export function allowedEmail(claims: Claims): string | undefined {
  const email = claims.email?.toLowerCase();
  if (!email || claims.email_verified !== true) return undefined;
  // Google only vouches for who owns an address now if it is a Gmail or a Workspace (hd) one.
  if (!claims.hd && !email.endsWith('@gmail.com')) return undefined;
  return allowed.includes(email) || allowed.includes(`@${claims.hd?.toLowerCase()}`) ? email : undefined;
}

/** The signed-in person, if any. Changes must also come from the console's own pages. */
export function signedInUser(req: Request): string | undefined {
  if (!['GET', 'HEAD'].includes(req.method) && req.get('origin') !== origin) return undefined;
  const session = sessions.get(cookie(req, SESSION) ?? '');
  return session && session.expires > Date.now() ? session.email : undefined;
}

export const authRoutes = Router();

authRoutes.get('/auth/me', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ login: loginEnabled, user: signedInUser(req) ?? null });
});

if (loginEnabled) {
  authRoutes.get('/auth/google', (_req, res) => {
    const [state, verifier] = [random(), random()];
    res.cookie(PENDING, `${state}.${verifier}`, { ...COOKIE, maxAge: 10 * 60 * 1000 });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID!, redirect_uri: `${origin}/auth/callback`, response_type: 'code', scope: 'openid email', state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'select_account',
    })}`);
  });

  authRoutes.get('/auth/callback', async (req, res) => {
    const [state, verifier] = (cookie(req, PENDING) ?? '').split('.');
    res.clearCookie(PENDING, COOKIE);
    try {
      if (req.query.error) return res.redirect('/?signin=cancelled');
      if (!state || !verifier || req.query.state !== state) throw new Error('the sign-in was not started in this browser, or took too long');
      const answer = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        body: new URLSearchParams({
          client_id: GOOGLE_CLIENT_ID!, client_secret: GOOGLE_CLIENT_SECRET!, code: String(req.query.code),
          code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: `${origin}/auth/callback`,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!answer.ok) throw new Error(`Google answered ${answer.status}`);
      // The token comes straight from Google over HTTPS, so its signature needs no separate check (OpenID Connect Core 3.1.3.7).
      const { id_token } = (await answer.json()) as { id_token: string };
      const claims: Claims = JSON.parse(Buffer.from(id_token.split('.')[1], 'base64url').toString('utf8'));
      if (!['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss ?? '') || claims.aud !== GOOGLE_CLIENT_ID || !(Number(claims.exp) * 1000 > Date.now())) {
        throw new Error('the token is not for this server');
      }
      const email = allowedEmail(claims);
      if (!email) return res.redirect('/?signin=denied');

      for (const [id, session] of sessions) if (session.expires <= Date.now()) sessions.delete(id);
      const id = random();
      sessions.set(id, { email, expires: Date.now() + SESSION_MS });
      res.cookie(SESSION, id, { ...COOKIE, maxAge: SESSION_MS });
      res.redirect('/');
    } catch (err) {
      console.error('Google sign-in failed:', err instanceof Error ? err.message : err);
      res.redirect('/?signin=failed');
    }
  });

  authRoutes.post('/auth/logout', (req, res) => {
    if (signedInUser(req)) sessions.delete(cookie(req, SESSION)!);
    res.clearCookie(SESSION, COOKIE).json({ user: null });
  });
}
