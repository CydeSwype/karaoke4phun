import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// Password login for the admin page. The session is a signed, expiring cookie, so there is no session store to lose
// on a restart. The signing key is derived from the password: changing ADMIN_PASSWORD signs everyone out.

export const COOKIE = 'kf_admin';
export const SESSION_DAYS = 30;

const sha = (s) => createHash('sha256').update(String(s)).digest();
const signingKey = (password) => sha(`karaokefun-admin|${password}`);

/** Constant-time password check (hashes first so lengths match). */
export function passwordMatches(input, expected) {
  if (!expected) return false;
  return timingSafeEqual(sha(input), sha(expected));
}

export function makeToken(password, now = Date.now()) {
  const exp = now + SESSION_DAYS * 86400_000;
  const sig = createHmac('sha256', signingKey(password)).update(String(exp)).digest('base64url');
  return `${exp}.${sig}`;
}

export function tokenValid(token, password, now = Date.now()) {
  if (!password || typeof token !== 'string') return false;
  const [exp, sig] = token.split('.');
  if (!/^\d+$/.test(exp ?? '') || Number(exp) < now || !sig) return false;
  const want = createHmac('sha256', signingKey(password)).update(exp).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export const isAuthed = (cookieHeader, password, now) => tokenValid(parseCookies(cookieHeader)[COOKIE], password, now);
