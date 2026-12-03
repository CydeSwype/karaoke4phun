import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeToken, tokenValid, passwordMatches, parseCookies, isAuthed, COOKIE } from '../server/adminAuth.js';

test('accepts only the right password', () => {
  assert.equal(passwordMatches('hunter2', 'hunter2'), true);
  assert.equal(passwordMatches('hunter3', 'hunter2'), false);
  assert.equal(passwordMatches('', ''), false); // no password configured means nobody gets in
});

test('a token is valid until it expires and only for the password that signed it', () => {
  const now = 1_000_000;
  const token = makeToken('pw', now);
  assert.equal(tokenValid(token, 'pw', now + 1000), true);
  assert.equal(tokenValid(token, 'other', now + 1000), false);
  assert.equal(tokenValid(token, 'pw', now + 31 * 86400_000), false);
});

test('tampered or malformed tokens are rejected', () => {
  const token = makeToken('pw', 1000);
  const [exp, sig] = token.split('.');
  assert.equal(tokenValid(`${Number(exp) + 99999999}.${sig}`, 'pw', 1000), false);
  assert.equal(tokenValid('garbage', 'pw', 1000), false);
  assert.equal(tokenValid(undefined, 'pw', 1000), false);
  assert.equal(tokenValid(token, undefined, 1000), false);
});

test('reads the session out of a cookie header', () => {
  const token = makeToken('pw', 1000);
  assert.deepEqual(parseCookies('a=1; b=two'), { a: '1', b: 'two' });
  assert.equal(isAuthed(`x=1; ${COOKIE}=${token}`, 'pw', 2000), true);
  assert.equal(isAuthed('x=1', 'pw', 2000), false);
});
