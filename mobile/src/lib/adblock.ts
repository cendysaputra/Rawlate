// In-app browser ad blocking

/**
 * Ad, pop-under and tracking hosts. A host matches itself and its subdomains.
 * Hand-picked list in the spirit of EasyList: networks that show pop-ups,
 * redirects and banners on comic sites.
 */
export const AD_HOSTS: readonly string[] = [
  // Pop-under and redirect networks
  'popads.net',
  'popcash.net',
  'propellerads.com',
  'propellerclick.com',
  'onclickads.net',
  'onclkds.com',
  'onclicka.com',
  'adsterra.com',
  'adsterratools.com',
  'highperformanceformat.com',
  'profitabledisplaynetwork.com',
  'effectiveratecpm.com',
  'exoclick.com',
  'exosrv.com',
  'exdynsrv.com',
  'realsrv.com',
  'juicyads.com',
  'trafficjunky.net',
  'trafficstars.com',
  'tsyndicate.com',
  'hilltopads.net',
  'hilltopads.com',
  'adcash.com',
  'ad-maven.com',
  'admaven.com',
  'clickadu.com',
  'clickaine.com',
  'monetag.com',
  'galaksion.com',
  'richads.com',
  'pushground.com',
  'evadav.com',
  'rollerads.com',
  'a-ads.com',
  'coinzilla.com',
  'bidvertiser.com',
  'adspyglass.com',
  'popmyads.com',
  'adxpansion.com',
  'pemsrv.com',
  'mnaspm.com',
  'tapioni.com',
  'dolohen.com',
  'acint.net',
  'zeydoo.com',
  'ylliX.net',
  'clickadilla.com',
  'adskeeper.com',
  'adskeeper.co.uk',
  // Banner and display networks
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'amazon-adsystem.com',
  'adnxs.com',
  'taboola.com',
  'outbrain.com',
  'mgid.com',
  'revcontent.com',
  'criteo.com',
  'criteo.net',
  'pubmatic.com',
  'rubiconproject.com',
  'openx.net',
  'adform.net',
  'smartadserver.com',
  'media.net',
  'infolinks.com',
  'zedo.com',
  'yieldmo.com',
  'sharethrough.com',
  'teads.tv',
  'adsco.re',
  'adition.com',
  'servedbyadbutler.com',
  'adbutler.com',
  'admanmedia.com',
  'ezoic.net',
  'ezodn.com',
  'vidoomy.com',
  'aniview.com',
  // Push notification spam
  'pushnami.com',
  'pushwhy.com',
  'notifpush.com',
  'onesignal-ads.com',
].map((h) => h.toLowerCase());

/** Hosts that are never blocked: sign-in and bot checks. */
export const ALLOW_HOSTS: readonly string[] = [
  'challenges.cloudflare.com',
  'hcaptcha.com',
  'recaptcha.net',
  'accounts.google.com',
  'appleid.apple.com',
  'discord.com',
  'facebook.com',
  'twitter.com',
  'x.com',
];

/** Element hiding rules (common ad slots). Kept specific so page art stays. */
export const AD_SELECTORS: readonly string[] = [
  'ins.adsbygoogle',
  '.adsbygoogle',
  '[id^="div-gpt-ad"]',
  '[id^="google_ads_iframe"]',
  '[data-ad-slot]',
  '[data-ad-client]',
  '[data-ad-unit]',
  'amp-ad',
  'amp-embed',
  '.ad-banner',
  '.ad-slot',
  '.ad-wrapper',
  '.ad-container',
  '.ads-banner',
  '.ads-container',
  '.adsbox',
  '.advertisement',
  '.c-ads',
  '.body-top-ads',
  '.body-bottom-ads',
  '.reading-content-ads',
  '.kln',
  '.blox.mlb',
  '.ads-floating',
  '.sticky-ads',
  '.floating-ads',
  '.ad-sticky',
  '#ad-sticky',
  // "ads." as a host label, not the end of "uploads." or "downloads."
  'iframe[src*="//ads."]',
  'iframe[src*=".ads."]',
  'iframe[id^="aswift_"]',
];

/** Second-level labels used under country codes (co.id, com.br). */
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'ac', 'go', 'or', 'web', 'my', 'sch', 'gov', 'edu', 'ne', 'biz']);

export function hostOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.hostname ? u.hostname.toLowerCase().replace(/\.$/, '') : null;
  } catch {
    return null;
  }
}

/** Registrable domain, near enough. */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/^www\./, '');
  if (/^[\d.]+$/.test(h) || h.includes(':')) return h; // IP
  const parts = h.split('.');
  if (parts.length <= 2) return h;
  const sld = parts[parts.length - 2];
  const take = parts[parts.length - 1].length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2;
  return parts.slice(-take).join('.');
}

function matchesList(host: string, list: readonly string[]): boolean {
  return list.some((d) => host === d || host.endsWith(`.${d}`));
}

export function isAdHost(host: string): boolean {
  const h = host.toLowerCase();
  return !matchesList(h, ALLOW_HOSTS) && matchesList(h, AD_HOSTS);
}

export function isAdUrl(url: string): boolean {
  const host = hostOf(url);
  return !!host && isAdHost(host);
}

export function sameSite(a: string, b: string): boolean {
  const x = hostOf(a);
  const y = hostOf(b);
  return !!x && !!y && siteOf(x) === siteOf(y);
}

/** What the user asked for: a tapped link, a form, the address bar. */
export interface NavIntent {
  url: string;
  at: number;
}

export interface NavCheck {
  url: string;
  /** Page on screen now */
  currentUrl: string | null;
  /** False only for frames (iOS); Android sends nothing */
  isTopFrame?: boolean;
  intents: NavIntent[];
  /** A user navigation is still loading (server redirects) */
  graceUntil: number;
  now: number;
}

export type NavDecision =
  | { allow: true; trusted: boolean }
  | { allow: false; reason: 'ad' | 'scheme' | 'redirect' };

/** How long a tap stays valid. */
export const INTENT_MS = 4000;
/** Redirect window after a user navigation. */
export const GRACE_MS = 10000;

const PASS_SCHEMES = /^(about|data|blob|javascript):/i;

/** A navigation the in-app browser may load: web pages and in-page schemes, never another app's. */
export function isWebNavigation(url: string): boolean {
  return PASS_SCHEMES.test(url) || /^https?:\/\//i.test(url);
}

/** Decide one navigation while blocking is on. */
export function decideNavigation(check: NavCheck): NavDecision {
  const { url, currentUrl, now } = check;
  if (PASS_SCHEMES.test(url)) return { allow: true, trusted: false };
  if (!/^https?:\/\//i.test(url)) return { allow: false, reason: 'scheme' }; // intent://, market://
  const host = hostOf(url);
  if (!host) return { allow: false, reason: 'redirect' };
  if (isAdHost(host)) return { allow: false, reason: 'ad' };
  if (check.isTopFrame === false) return { allow: true, trusted: false };
  if (matchesList(host, ALLOW_HOSTS)) return { allow: true, trusted: false };
  // User intent first
  const tapped = check.intents.some((i) => now - i.at <= INTENT_MS && (i.url === url || sameSite(i.url, url)));
  if (tapped) return { allow: true, trusted: true };
  if (!currentUrl || sameSite(currentUrl, url)) return { allow: true, trusted: false };
  if (now <= check.graceUntil) return { allow: true, trusted: false };
  return { allow: false, reason: 'redirect' };
}

/** Pop-ups (target=_blank, window.open): same site or tapped only. */
export function decidePopup(url: string, currentUrl: string | null, intents: NavIntent[], now: number): boolean {
  if (!/^https?:\/\//i.test(url) || isAdUrl(url)) return false;
  if (currentUrl && sameSite(currentUrl, url)) return true;
  return intents.some((i) => now - i.at <= INTENT_MS && (i.url === url || sameSite(i.url, url)));
}

/**
 * Page script, injected before content loads. Hides ad slots, stops ad
 * scripts and frames from loading, reports link taps as navigation intents.
 * It never touches fetch or images, so scanning and translating stay as is.
 */
export function buildAdblockScript(): string {
  const hosts = JSON.stringify(AD_HOSTS);
  const allow = JSON.stringify(ALLOW_HOSTS);
  const css = JSON.stringify(`${AD_SELECTORS.join(',')}{display:none!important;visibility:hidden!important;}`);
  return `(function () {
  if (window.__rawlateAdblock) return;
  window.__rawlateAdblock = true;
  var HOSTS = ${hosts};
  var ALLOW = ${allow};
  var post = window.ReactNativeWebView && window.ReactNativeWebView.postMessage.bind(window.ReactNativeWebView);
  function inList(h, list) {
    for (var i = 0; i < list.length; i++) { var d = list[i]; if (h === d || h.slice(-d.length - 1) === '.' + d) return true; }
    return false;
  }
  function isAd(src) {
    if (!src || typeof src !== 'string') return false;
    try { var h = new URL(src, location.href).hostname.toLowerCase(); return !inList(h, ALLOW) && inList(h, HOSTS); }
    catch (e) { return false; }
  }
  function intent(url) {
    if (!post || !url) return;
    try { url = new URL(url, location.href).href; } catch (e) { return; }
    if (!/^https?:/i.test(url)) return;
    post(JSON.stringify({ type: 'intent', url: url }));
  }
  // Hide ad slots
  function addStyle() {
    var root = document.head || document.documentElement;
    if (!root) return false;
    var s = document.createElement('style');
    s.setAttribute('data-rawlate', 'adblock');
    s.textContent = ${css};
    root.appendChild(s);
    return true;
  }
  if (!addStyle()) document.addEventListener('DOMContentLoaded', addStyle);
  // Block ad scripts and frames
  function bad(node) {
    if (!node || node.nodeType !== 1) return false;
    var tag = node.tagName;
    if (tag === 'SCRIPT' || tag === 'IFRAME') return isAd(node.getAttribute('src'));
    return false;
  }
  ['appendChild', 'insertBefore'].forEach(function (name) {
    var orig = Node.prototype[name];
    Node.prototype[name] = function (node) {
      if (bad(node)) return node;
      return orig.apply(this, arguments);
    };
  });
  function sweep(node) {
    if (bad(node)) {
      if (node.tagName === 'SCRIPT') node.type = 'javascript/blocked';
      if (node.parentNode) node.parentNode.removeChild(node);
      return;
    }
    // Banner links to ad hosts
    if (node.nodeType === 1 && node.tagName === 'A' && isAd(node.getAttribute('href'))) {
      node.style.setProperty('display', 'none', 'important');
    }
  }
  try {
    new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var added = records[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          var n = added[j];
          sweep(n);
          if (n.nodeType === 1 && n.querySelectorAll) {
            var inner = n.querySelectorAll('script[src],iframe[src],a[href]');
            for (var k = 0; k < inner.length; k++) sweep(inner[k]);
          }
        }
      }
    }).observe(document.documentElement || document, { childList: true, subtree: true });
  } catch (e) {}
  // Pop-ups to other sites
  var open = window.open;
  window.open = function (url) {
    try {
      var target = new URL(String(url || ''), location.href);
      if (isAd(target.href)) return null;
      if (target.hostname && target.hostname !== location.hostname && !window.__rawlateTapped) return null;
    } catch (e) { return null; }
    return open.apply(window, arguments);
  };
  // Tapped links and forms
  document.addEventListener('click', function (e) {
    var el = e.target;
    while (el && el.tagName !== 'A') el = el.parentElement;
    if (el && el.href && !isAd(el.href)) {
      intent(el.href);
      window.__rawlateTapped = true;
      setTimeout(function () { window.__rawlateTapped = false; }, 1000);
    }
  }, true);
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f && f.action) intent(f.action);
  }, true);
})(); true;`;
}
