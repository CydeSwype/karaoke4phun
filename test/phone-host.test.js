import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, call } from './helpers.js';

const once = (s, event) => new Promise((res) => s.once(event, res));
const newParty = (srv, headers = {}) =>
  fetch(`http://localhost:${srv.port}/api/party`, { method: 'POST', headers });

test('a phone can start a party with no TV, run it as host, and a TV joins it later', async () => {
  const srv = await startServer();
  try {
    const res = await newParty(srv);
    assert.equal(res.status, 200);
    const { code, hostKey } = await res.json();
    assert.match(code, /^[A-Z]{4}$/);
    assert.match(hostKey, /^[a-f0-9]{16}$/);

    const phone = srv.connect();
    const joined = await call(phone, 'remote:join', { code, clientId: 'host-phone-1234', name: 'Ian', hostKey });
    assert.equal(joined.ok, true);
    assert.equal(joined.isAdmin, true, 'the key from /api/party makes the phone the host');

    // A guest can join before any TV exists.
    const guest = srv.connect();
    assert.equal((await call(guest, 'remote:join', { code, clientId: 'guest-phone-1234', name: 'Sam' })).isAdmin, false);

    // The Cast receiver (or this phone on a cable) opens the same party with the key, instead of a new one.
    const tv = srv.connect();
    const opened = await call(tv, 'host:open', { code, hostKey });
    assert.equal(opened.ok, true);
    assert.equal(opened.code, code);
  } finally {
    await srv.stop();
  }
});

test('starting parties from phones is refused from other sites and rate limited', async () => {
  const srv = await startServer();
  try {
    assert.equal((await newParty(srv, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await newParty(srv)).status);
    assert.deepEqual(statuses.slice(0, 10), Array(10).fill(200));
    assert.equal(statuses[10], 429, 'the 11th new party in an hour from one address is refused');
  } finally {
    await srv.stop();
  }
});

test('a screen code sends the host phone\'s party to a waiting TV page, once, and only for the host', async () => {
  const srv = await startServer();
  try {
    const { code, hostKey } = await (await newParty(srv)).json();
    const phone = srv.connect();
    await call(phone, 'remote:join', { code, clientId: 'host-phone-1234', name: 'Ian', hostKey });
    const guest = srv.connect();
    await call(guest, 'remote:join', { code, clientId: 'guest-phone-1234', name: 'Sam' });

    const tv = srv.connect();
    await call(tv, 'host:open', {}); // a TV page opens its own party first, as it does today
    const offer = await call(tv, 'screen:offer');
    assert.match(offer.screenCode, /^\d{6}$/);
    assert.equal((await call(tv, 'screen:offer')).screenCode, offer.screenCode, 'one code per TV page');

    assert.equal((await call(guest, 'screen:link', { screenCode: offer.screenCode })).ok, false, 'guests cannot take over a screen');
    const wrong = offer.screenCode === '000000' ? '000001' : '000000';
    assert.equal((await call(phone, 'screen:link', { screenCode: wrong })).ok, false);

    const assigned = once(tv, 'screen:assign');
    const linked = await call(phone, 'screen:link', { screenCode: `${offer.screenCode.slice(0, 3)} ${offer.screenCode.slice(3)}` });
    assert.equal(linked.ok, true, 'spaces in the typed code are fine');
    assert.deepEqual(await assigned, { code, hostKey });
    assert.equal((await call(phone, 'screen:link', { screenCode: offer.screenCode })).ok, false, 'a code works once');

    // The TV then opens the phone's party with the key it was given.
    assert.equal((await call(tv, 'host:open', { code, hostKey })).code, code);
  } finally {
    await srv.stop();
  }
});

test('a TV page can withdraw its screen code, and it goes when the page closes', async () => {
  const srv = await startServer();
  try {
    const { code, hostKey } = await (await newParty(srv)).json();
    const phone = srv.connect();
    await call(phone, 'remote:join', { code, clientId: 'host-phone-1234', name: 'Ian', hostKey });
    const tv = srv.connect();
    const { screenCode } = await call(tv, 'screen:offer');
    await call(tv, 'screen:offer', { off: true });
    assert.equal((await call(phone, 'screen:link', { screenCode })).ok, false);

    const tv2 = srv.connect();
    const second = await call(tv2, 'screen:offer');
    tv2.close();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await call(phone, 'screen:link', { screenCode: second.screenCode })).ok, false);
  } finally {
    await srv.stop();
  }
});
