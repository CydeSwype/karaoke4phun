import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// The host phone's TV setup advice is a plain browser script; run it in a sandbox.
const source = readFileSync(new URL('../public/tv-setup.js', import.meta.url), 'utf8');
const { TvSetup } = vm.runInNewContext(`${source}; ({ TvSetup })`);

const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';

test('iPhones and iPads are told casting is not possible, and pointed at the other ways', () => {
  for (const [ua, touch] of [[IPHONE, 5], [IPAD, 5]]) {
    const a = TvSetup.castAdvice({ ua, maxTouchPoints: touch, castReady: false, waited: true });
    assert.equal(a.canCast, false);
    assert.match(a.note, /can't cast/);
  }
  assert.equal(TvSetup.isApple({ ua: IPAD, maxTouchPoints: 0 }), false, 'a real Mac is not an iPad');
});

test('Chrome on Android casts; other browsers are told to use Chrome once the check has had time', () => {
  assert.equal(TvSetup.castAdvice({ ua: ANDROID_CHROME, castReady: true, devicesFound: true }).canCast, true);
  const none = TvSetup.castAdvice({ ua: ANDROID_CHROME, castReady: true, devicesFound: false });
  assert.equal(none.canCast, true, 'the picker can still search');
  assert.match(none.note, /same Wi-Fi/);
  assert.match(TvSetup.castAdvice({ ua: ANDROID_CHROME, castReady: false }).note, /Checking/);
  assert.match(TvSetup.castAdvice({ ua: ANDROID_CHROME, castReady: false, waited: true }).note, /Chrome on Android/);
});

test('while casting it names the device and offers no second cast', () => {
  const a = TvSetup.castAdvice({ ua: ANDROID_CHROME, castReady: true, devicesFound: true, casting: true, device: 'Living room TV' });
  assert.equal(a.canCast, false);
  assert.equal(a.casting, true);
  assert.match(a.note, /Living room TV/);
});

test('screen codes accept spaces and dashes and reject anything else', () => {
  assert.equal(TvSetup.screenCode('123 456'), '123456');
  assert.equal(TvSetup.screenCode('123-456'), '123456');
  assert.equal(TvSetup.screenCode('12345'), null);
  assert.equal(TvSetup.screenCode('ABCD'), null);
  assert.equal(TvSetup.screenCode(undefined), null);
});
