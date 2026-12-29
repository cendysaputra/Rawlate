"""Source URL normalization (same rules as shared/scan.ts)."""

from __future__ import annotations

import re
from urllib.parse import parse_qsl, quote, quote_plus, urlencode, urlsplit, urlunsplit

import idna

TRACKING_PARAMS = re.compile(
    r"^(utm_\w+|fbclid|gclid|dclid|msclkid|yclid|igshid|mc_cid|mc_eid|_ga|ref_src)$", re.IGNORECASE
)


def normalize_source_url(raw: str) -> str:
    """Same chapter, same key."""
    text = raw.strip()
    try:
        parts = urlsplit(text)
        port = parts.port
    except ValueError:
        return text
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https") or not parts.hostname:
        return text
    host = parts.hostname.lower()
    if not host.isascii():
        host = _punycode(host)
    if ":" in host:  # IPv6
        host = f"[{host}]"
    if port and not ((scheme == "https" and port == 443) or (scheme == "http" and port == 80)):
        host = f"{host}:{port}"
    if parts.username or parts.password:
        userinfo = parts.username or ""
        if parts.password:
            userinfo += f":{parts.password}"
        host = f"{userinfo}@{host}"
    query = sorted(
        ((k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if not TRACKING_PARAMS.match(k)),
        # JS compares strings by UTF-16 code units, which differs from code points above U+FFFF
        key=lambda kv: kv[0].encode("utf-16-be"),
    )
    path = _clean_path(parts.path or "/")
    if len(path) > 1:
        path = path.rstrip("/") or "/"
    # Hash routers keep the hash
    fragment = quote(parts.fragment, safe=_FRAGMENT_SAFE) if re.match(r"^!?/", parts.fragment) else ""
    return urlunsplit((scheme, host, path, urlencode(query, quote_via=_form_quote), fragment))


def _punycode(host: str) -> str:
    """Like URL(): UTS-46 without transitional mapping, so ß stays ß (xn--strae-oqa).

    Python's own "idna" codec is IDNA 2003, which turns straße.de into strasse.de.
    """
    try:
        return idna.encode(host, uts46=True, transitional=False).decode("ascii")
    except idna.IDNAError:
        try:
            return host.encode("idna").decode("ascii")
        except UnicodeError:
            return host


# URL() escapes only these in a fragment: space " < > ` and non-ASCII
_FRAGMENT_SAFE = "".join(chr(c) for c in range(0x21, 0x7F) if chr(c) not in '"<>`')


def _form_quote(v: str, safe: str = "", encoding: str | None = None, errors: str | None = None) -> str:
    """URLSearchParams encoding."""
    return quote_plus(v, safe="*").replace("~", "%7E")


# URL() reads %2e as a dot in a path segment, so "%2e%2e" and ".%2E" mean ".."
_SINGLE_DOT = {".", "%2e"}
_DOUBLE_DOT = {"..", ".%2e", "%2e.", "%2e%2e"}


def _clean_path(path: str) -> str:
    """Resolve ./.. and percent-encode like URL()."""
    # In http(s) URLs a backslash is a path separator for URL()
    path = path.replace("\\", "/")
    if "/." in path or "%2e" in path.lower():
        out: list[str] = []
        segments = path.split("/")[1:]
        for k, seg in enumerate(segments):
            last = k == len(segments) - 1
            low = seg.lower()
            if low in _DOUBLE_DOT:
                if out:
                    out.pop()
            elif low not in _SINGLE_DOT:
                out.append(seg)  # empty segments kept
                continue
            if last:
                out.append("")  # trailing slash
        path = "/" + "/".join(out)
    # Existing escapes kept, like URL()
    return quote(path, safe="/%:@!$&'()*+,;=-._~|[]")
