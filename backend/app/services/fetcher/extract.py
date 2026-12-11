"""Chapter images from raw HTML.

Port of extractImageUrlsFromHtml / pickStaticImages / isJunkImage in shared/scan.ts.
Same fixtures: shared/fixtures/html.
"""

from __future__ import annotations

import math
import re
from urllib.parse import urljoin, urlsplit

LAZY_ATTRS = (
    "data-src",
    "data-lazy-src",
    "data-original",
    "data-url",
    "data-lazy",
    "data-echo",
    "data-cfsrc",
    "data-pagespeed-lazy-src",
    "data-wpfc-original-src",
)

JUNK_RE = re.compile(
    r"(^|[\W_])(logo|icon|favicon|avatar|banner|ads?|advert\w*|sponsor\w*|promo|thumb(nail)?s?|emoji|badge|button"
    r"|gravatar|discord|patreon|ko-?fi|paypal|facebook|twitter|social)([\W_]|$)",
    re.IGNORECASE,
)
JUNK_DIR_RE = re.compile(
    r"^(ads?|adverts?|advertising|banners?|icons?|logos?|avatars?|emojis?|badges?|buttons?|sponsors?|promos?"
    r"|thumbs?|thumbnails?|social)$",
    re.IGNORECASE,
)
JUNK_HOST_RE = re.compile(
    r"(doubleclick|googlesyndication|adservice|adnxs|exoclick|juicyads|popads|propellerads|mgid)\.", re.IGNORECASE
)
IMG_TAG_RE = re.compile(r"<img\b[^>]*>", re.IGNORECASE)
ATTR_RE = re.compile(r"""([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""")
SCRIPT_OPEN_RE = re.compile(r"<script\b[^>]*>", re.IGNORECASE)
SCRIPT_IMG_RE = re.compile(
    r"""https?:\\?/\\?/(?:[^"'\s<>\\]|\\/)+?\.(?:jpe?g|png|webp|avif)(?:\?[^"'\s<>\\]*)?""", re.IGNORECASE
)
PLACEHOLDER_RE = re.compile(
    r"(^data:|\.svg(\?|$)|\.gif(\?|$)|(^|/)(blank|loading|lazy|placeholder|spacer|pixel)[\w-]*\.\w+(\?|$))",
    re.IGNORECASE,
)
TITLE_RE = re.compile(r"<title[^>]*>([^<]*)</title>", re.IGNORECASE)


def is_junk_image(src: str, hint: str = "") -> bool:
    """Ad, logo or icon."""
    path = src
    try:
        parts = urlsplit(src)
        if parts.scheme in ("http", "https"):
            if JUNK_HOST_RE.search(parts.netloc + "."):
                return True
            path = parts.path
    except ValueError:
        pass
    *folders, file = path.split("/")
    return bool(JUNK_RE.search(file) or any(JUNK_DIR_RE.match(f) for f in folders) or JUNK_RE.search(hint))


def lazy_value_ok(attr: str, v: str) -> bool:
    """Lazy attribute value is an image address."""
    if not v or re.search(r"\s", v.strip()) or "{" in v:
        return False
    if attr in ("data-url", "data-lazy"):  # generic names
        return bool(re.search(r"\.(jpe?g|png|webp|avif|gif)(\?|#|$)", v, re.IGNORECASE))
    return bool(re.search(r"[/.]", v))


def _decode(v: str) -> str:
    v = v.replace("&amp;", "&").replace("&quot;", '"')
    v = re.sub(r"&#0*39;|&apos;", "'", v)
    return v.replace("&lt;", "<").replace("&gt;", ">")


def _attrs(tag: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for m in ATTR_RE.finditer(tag[4:]):
        key = m.group(1).lower()
        if key not in out:
            value = next((g for g in (m.group(2), m.group(3), m.group(4)) if g is not None), "")
            out[key] = _decode(value).strip()
    return out


def _srcset_entries(s: str) -> list[tuple[str, str]]:
    """URL and descriptor pairs; commas inside URLs (data:) kept."""
    out: list[tuple[str, str]] = []
    pos, n = 0, len(s)
    while pos < n:
        while pos < n and (s[pos].isspace() or s[pos] == ","):
            pos += 1
        if pos >= n:
            break
        end = pos
        while end < n and not s[end].isspace():
            end += 1
        url, pos, desc = s[pos:end], end, ""
        if url.endswith(","):
            url = url.rstrip(",")
        else:
            comma = s.find(",", pos)
            stop = n if comma < 0 else comma
            desc, pos = s[pos:stop].strip(), stop + 1
        if url:
            out.append((url, (desc.split() or ["1x"])[0]))
    return out


def best_from_srcset(srcset: str) -> str | None:
    """Largest srcset entry."""
    best: str | None = None
    size = -1.0
    for url, desc in _srcset_entries(srcset):
        num = re.match(r"[+-]?\d*\.?\d+", desc)  # like parseFloat
        n = (float(num.group(0)) if num else float("nan")) * (1 if desc.endswith("w") else 1000)
        if math.isnan(n):  # never wins
            continue
        if n > size:
            size, best = n, url
    return best


def _absolute(url: str, base: str) -> str | None:
    try:
        u = urljoin(base, url)
    except ValueError:
        return None
    return u if u.lower().startswith(("http://", "https://")) else None


def extract_image_urls(html: str, base_url: str) -> list[str]:
    """Image URLs in raw HTML, in order."""
    seen: set[str] = set()
    out: list[str] = []

    def add(raw: str | None) -> bool:
        if not raw or PLACEHOLDER_RE.search(raw):
            return False
        abs_url = _absolute(raw, base_url)
        if not abs_url or PLACEHOLDER_RE.search(abs_url):
            return False
        if abs_url not in seen:
            seen.add(abs_url)
            out.append(abs_url)
        return True

    for tag in IMG_TAG_RE.findall(html):
        a = _attrs(tag)
        options = [a.get(k) if lazy_value_ok(k, a.get(k) or "") else None for k in LAZY_ATTRS]
        options += [
            best_from_srcset(a["data-srcset"]) if a.get("data-srcset") else None,
            best_from_srcset(a["srcset"]) if a.get("srcset") else None,
            a.get("src"),
        ]
        for o in options:
            if add(o):
                break
    for body in script_bodies(html):
        for m in SCRIPT_IMG_RE.finditer(body):
            add(m.group(0).replace("\\/", "/"))
    return out


def script_bodies(html: str) -> list[str]:
    """Inline script texts; linear time."""
    lower = html.lower()
    out: list[str] = []
    pos = 0
    while (m := SCRIPT_OPEN_RE.search(html, pos)) is not None:
        end = lower.find("</script", m.end())
        if end < 0:
            break  # unclosed: stop
        out.append(html[m.end() : end])
        pos = end + 8
    return out


def pick_static_images(urls: list[str]) -> list[str]:
    """Largest same-folder group, in order."""
    groups: dict[str, list[str]] = {}
    for u in urls:
        if is_junk_image(u):
            continue
        path = re.split(r"[?#]", u, maxsplit=1)[0]
        groups.setdefault(path[: path.rfind("/") + 1], []).append(u)
    best: list[str] = []
    for group in groups.values():
        if len(group) > len(best):
            best = group
    return best if len(best) >= 2 else []


def page_title(html: str) -> str:
    m = TITLE_RE.search(html)
    return _decode(m.group(1)).strip()[:200] if m else ""
