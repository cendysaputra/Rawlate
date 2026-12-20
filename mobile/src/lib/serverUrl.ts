/** Server address checks. */

/** Host of an http(s) URL, lowercase, without brackets, port or trailing dot. */
export function urlHost(url: string): string {
  const rest = url.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  let authority = rest.split(/[/?#]/, 1)[0];
  authority = authority.slice(authority.lastIndexOf('@') + 1);
  const close = authority.indexOf(']');
  const host = authority.startsWith('[') ? authority.slice(1, close < 0 ? undefined : close) : authority.split(':', 1)[0];
  return host.toLowerCase().replace(/\.$/, '');
}

function ipv4(host: string): number[] | null {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return null;
  const nums = parts.map(Number);
  return nums.every((n) => n <= 255) ? nums : null;
}

/** Loopback, LAN, link-local or VPN (Tailscale) address: traffic stays on the user's own network. */
export function isLocalHost(host: string): boolean {
  if (!host) return false;
  const v4 = ipv4(host);
  if (v4) {
    const [a, b] = v4;
    return (
      a === 127 ||
      a === 10 ||
      a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127) // CGNAT range, used by Tailscale
    );
  }
  if (host.includes(':')) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(host);
    if (mapped) return isLocalHost(mapped[1]);
    // IPv6: loopback, unique local (fc00::/7, incl. Tailscale), link-local (fe80::/10)
    return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  }
  if (!host.includes('.')) return true; // single-label LAN name, e.g. "my-pc" or "localhost"
  return /\.(localhost|local|lan|home\.arpa|internal|ts\.net)$/.test(host);
}

/** http:// address outside the user's own network: the API key would travel unencrypted. */
export function isInsecureRemoteUrl(url: string): boolean {
  return /^http:\/\//i.test(url.trim()) && !isLocalHost(urlHost(url));
}
