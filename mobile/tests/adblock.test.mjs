import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';

import { loadTs } from './load.mjs';

const { AD_SELECTORS, buildAdblockScript, decideNavigation, decidePopup, isAdUrl, isWebNavigation, siteOf, GRACE_MS, INTENT_MS } = await loadTs(
  '../src/lib/adblock.ts',
);
const { parsePageMessage } = await loadTs('../src/lib/browserScript.ts');

const base = { currentUrl: 'https://komik.test/series/solo/1', intents: [], graceUntil: 0, now: 100000 };

test('site of a host keeps country second levels', () => {
  assert.equal(siteOf('www.komik.test'), 'komik.test');
  assert.equal(siteOf('cdn.img.komik.test'), 'komik.test');
  assert.equal(siteOf('a.b.co.id'), 'b.co.id');
  assert.equal(siteOf('x.example.com.br'), 'example.com.br');
  assert.equal(siteOf('10.0.0.2'), '10.0.0.2');
});

test('ad hosts and their subdomains match, look-alikes do not', () => {
  assert.equal(isAdUrl('https://pagead2.googlesyndication.com/x.js'), true);
  assert.equal(isAdUrl('https://popads.net/'), true);
  assert.equal(isAdUrl('https://notpopads.net/'), false);
  assert.equal(isAdUrl('https://www.google.com/search?q=solo'), false);
  assert.equal(isAdUrl('https://challenges.cloudflare.com/turnstile'), false);
});

test('same-site navigation passes', () => {
  assert.deepEqual(decideNavigation({ ...base, url: 'https://komik.test/series/solo/2' }), { allow: true, trusted: false });
  assert.deepEqual(decideNavigation({ ...base, url: 'https://cdn.komik.test/a' }), { allow: true, trusted: false });
});

test('redirect to another site is blocked without a tap', () => {
  assert.deepEqual(decideNavigation({ ...base, url: 'https://random-offer.test/win' }), { allow: false, reason: 'redirect' });
});

test('ad host is blocked even after a tap', () => {
  const intents = [{ url: 'https://popads.net/c', at: base.now }];
  assert.deepEqual(decideNavigation({ ...base, intents, url: 'https://popads.net/c' }), { allow: false, reason: 'ad' });
});

test('tapped link to another site passes and is trusted', () => {
  const intents = [{ url: 'https://other.test/read', at: base.now - 500 }];
  assert.deepEqual(decideNavigation({ ...base, intents, url: 'https://other.test/read' }), { allow: true, trusted: true });
});

test('old taps expire', () => {
  const intents = [{ url: 'https://other.test/read', at: base.now - INTENT_MS - 1 }];
  assert.equal(decideNavigation({ ...base, intents, url: 'https://other.test/read' }).allow, false);
});

test('server redirects pass during the grace window', () => {
  const graceUntil = base.now + GRACE_MS;
  assert.equal(decideNavigation({ ...base, graceUntil, url: 'https://short.test/x' }).allow, true);
});

test('app-store and intent schemes are blocked, about and data pass', () => {
  assert.deepEqual(decideNavigation({ ...base, url: 'intent://x#Intent;end' }), { allow: false, reason: 'scheme' });
  assert.deepEqual(decideNavigation({ ...base, url: 'market://details?id=x' }), { allow: false, reason: 'scheme' });
  assert.equal(decideNavigation({ ...base, url: 'about:blank' }).allow, true);
});

test('only web pages load, with or without ad blocking', () => {
  for (const url of ['https://komik.test/ch/2', 'http://komik.test/', 'about:blank', 'blob:https://komik.test/x']) {
    assert.equal(isWebNavigation(url), true, url);
  }
  for (const url of ['rawlate://glossary/1', 'tel:112', 'market://details?id=x', 'intent://x#Intent;end', 'file:///sdcard/a']) {
    assert.equal(isWebNavigation(url), false, url);
  }
});

test('the ads. iframe rule names a host label', () => {
  assert.ok(AD_SELECTORS.includes('iframe[src*="//ads."]'));
  // "uploads." and "downloads." hold "ads." too
  assert.equal(AD_SELECTORS.includes('iframe[src*="ads."]'), false);
});

test('frames load from other sites unless ads', () => {
  assert.equal(decideNavigation({ ...base, isTopFrame: false, url: 'https://player.test/embed' }).allow, true);
  assert.equal(decideNavigation({ ...base, isTopFrame: false, url: 'https://ads.doubleclick.net/x' }).allow, false);
});

test('bot checks always pass', () => {
  assert.equal(decideNavigation({ ...base, url: 'https://challenges.cloudflare.com/x' }).allow, true);
});

test('pop-ups: same site or tapped only', () => {
  assert.equal(decidePopup('https://komik.test/2', base.currentUrl, [], base.now), true);
  assert.equal(decidePopup('https://offer.test/', base.currentUrl, [], base.now), false);
  assert.equal(decidePopup('https://offer.test/', base.currentUrl, [{ url: 'https://offer.test/', at: base.now }], base.now), true);
  assert.equal(decidePopup('https://exoclick.com/', base.currentUrl, [{ url: 'https://exoclick.com/', at: base.now }], base.now), false);
});

test('intent message is parsed, bad urls dropped', () => {
  assert.deepEqual(parsePageMessage(JSON.stringify({ type: 'intent', url: 'https://a.test/1' })), {
    type: 'intent',
    url: 'https://a.test/1',
  });
  assert.equal(parsePageMessage(JSON.stringify({ type: 'intent', url: 'javascript:alert(1)' })), null);
});

test('page script is valid JavaScript', () => {
  assert.doesNotThrow(() => new vm.Script(buildAdblockScript()));
});
