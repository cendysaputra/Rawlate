"""Source URL normalization (same rules as shared/scan.ts)."""

from __future__ import annotations

import re
import posixpath
from urllib.parse import parse_qsl, quote, quote_plus, urlencode, urlsplit, urlunsplit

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
    try:
        host = host.encode("idna").decode("ascii")  # like URL(): punycode
    except UnicodeError:
        pass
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
        key=lambda kv: kv[0],
    )
    path = _clean_path(parts.path or "/")
    if len(path) > 1:
        path = path.rstrip("/") or "/"
    # Hash routers keep the hash
    fragment = parts.fragment if re.match(r"^!?/", parts.fragment) else ""
    return urlunsplit((scheme, host, path, urlencode(query, quote_via=_form_quote), fragment))


def _form_quote(v: str, safe: str = "", encoding: str | None = None, errors: str | None = None) -> str:
    """URLSearchParams encoding."""
    return quote_plus(v, safe="*").replace("~", "%7E")


def _clean_path(path: str) -> str:
    """Resolve ./.. and percent-encode like URL()."""
    if "/." in path:
        trailing = path.endswith(("/", "/.", "/.."))
        path = posixpath.normpath(path)
        if path.startswith("//"):
            path = "/" + path.lstrip("/")
        if trailing and path != "/":
            path += "/"
    # Existing escapes kept, like URL()
    return quote(path, safe="/%:@!$&'()*+,;=-._~|[]")
