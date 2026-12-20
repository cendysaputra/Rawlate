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
# One junk word, and words that only describe it ("banner-top", "logo-dark")
JUNK_WORD_RE = re.compile(
    r"^(logo|icon|favicon|avatar|banner|ads?|advert\w*|sponsor\w*|promo|thumb(nail)?s?|emoji|badge|button"
    r"|gravatar|discord|patreon|kofi|paypal|facebook|twitter|social)$",
    re.IGNORECASE,
)
JUNK_QUALIFIER_RE = re.compile(
    r"^(top|bottom|left|right|side|header|footer|small|large|big|mobile|desktop|dark|light|new|img|image)$",
    re.IGNORECASE,
)
FILE_EXT_RE = re.compile(r"\.[a-z0-9]+$", re.IGNORECASE)
JUNK_DIR_RE = re.compile(
    r"^(ads?|adverts?|advertising|banners?|icons?|logos?|avatars?|emojis?|badges?|buttons?|sponsors?|promos?"
    r"|thumbs?|thumbnails?|social)$",
    re.IGNORECASE,
)
JUNK_HOST_RE = re.compile(
    r"(doubleclick|googlesyndication|adservice|adnxs|exoclick|juicyads|popads|propellerads|mgid)\.", re.IGNORECASE
)
# Tag starts; the tag ends at the next ">" (same as <img\b[^>]*>, but linear on unclosed tags)
IMG_START_RE = re.compile(r"<img\b", re.IGNORECASE)
SCRIPT_START_RE = re.compile(r"<script\b", re.IGNORECASE)
ATTR_RE = re.compile(r"""([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))""")
ATTR_NAME_RUN_RE = re.compile(r"[^\s=/>]+")
SCRIPT_IMG_RE = re.compile(
    r"""https?:\\?/\\?/(?:[^"'\s<>\\]|\\/)+?\.(?:jpe?g|png|webp|avif)(?:\?[^"'\s<>\\]*)?""", re.IGNORECASE
)
# Pieces of SCRIPT_IMG_RE, to skip non-matching URLs in linear time
SCRIPT_URL_START_RE = re.compile(r"https?:\\?/\\?/", re.IGNORECASE)
SCRIPT_URL_RUN_RE = re.compile(r"""(?:[^"'\s<>\\]|\\/)*""")
IMAGE_EXT_RE = re.compile(r"\.(?:jpe?g|png|webp|avif)", re.IGNORECASE)
PLACEHOLDER_RE = re.compile(
    r"(^data:|\.svg(\?|$)|\.gif(\?|$)|(^|/)(blank|loading|lazy|placeholder|spacer|pixel)[\w-]*\.\w+(\?|$))",
    re.IGNORECASE,
)
# <title[^>]*>([^<]*)</title>, matched in linear time by page_title
TITLE_START_RE = re.compile(r"<title", re.IGNORECASE)
TITLE_END_RE = re.compile(r"</title>", re.IGNORECASE)


def is_junk_file(file: str) -> bool:
    """File named like junk: its last word is a junk word ("site-logo.png").

    A title that only starts with one ("ad-astra-001.jpg") is a page.
    """
    stem = re.sub(r"ko-fi", "kofi", FILE_EXT_RE.sub("", file), flags=re.IGNORECASE)
    words = [w for w in re.split(r"[^a-zA-Z]+", stem) if len(w) > 1 and not JUNK_QUALIFIER_RE.match(w)]
    return bool(words) and bool(JUNK_WORD_RE.match(words[-1]))


def is_junk_image(src: str, hint: str = "") -> bool:
    """Ad, logo or icon. `hint` is the element's id and class, never its alt text."""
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
    return bool(is_junk_file(file) or any(JUNK_DIR_RE.match(f) for f in folders) or JUNK_RE.search(hint))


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


def _attr_matches(s: str) -> list[re.Match[str]]:
    """Same matches as ATTR_RE.finditer(s), in linear time.

    A match can only start at the first unconsumed character of a run of name
    characters (every later start in the run reaches the same run end, so it
    fails the same way); runs that fail are skipped whole.
    """
    out: list[re.Match[str]] = []
    pos = 0
    while (run := ATTR_NAME_RUN_RE.search(s, pos)) is not None:
        m = ATTR_RE.match(s, run.start())
        if m is None:
            pos = run.end()
        else:
            out.append(m)
            pos = m.end()
    return out


def _attrs(tag: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for m in _attr_matches(tag[4:]):
        key = m.group(1).lower()
        if key not in out:
            value = next((g for g in (m.group(2), m.group(3), m.group(4)) if g is not None), "")
            out[key] = _decode(value).strip()
    return out


def _tags(html: str, start_re: re.Pattern[str]) -> list[tuple[int, int]]:
    """(start, end) of each <name\b[^>]*> tag, like finditer, in linear time."""
    out: list[tuple[int, int]] = []
    pos = 0
    while (m := start_re.search(html, pos)) is not None:
        end = html.find(">", m.end())
        if end < 0:
            break  # unclosed: no later tag can close either
        out.append((m.start(), end + 1))
        pos = end + 1
    return out


def script_image_urls(body: str) -> list[str]:
    """Same matches as SCRIPT_IMG_RE.finditer(body), in linear time."""
    out: list[str] = []
    pos = 0
    while (m := SCRIPT_URL_START_RE.search(body, pos)) is not None:
        rest = m.end()
        run_end = SCRIPT_URL_RUN_RE.match(body, rest).end()  # type: ignore[union-attr]  # * always matches
        first = rest + (2 if body.startswith("\\/", rest) else 1)  # after the first URL character
        if first > run_end or IMAGE_EXT_RE.search(body, first, run_end) is None:
            pos = run_end  # later starts inside this run fail too
            continue
        full = SCRIPT_IMG_RE.match(body, m.start())
        if full is None:  # not reached
            pos = m.start() + 1
            continue
        out.append(full.group(0))
        pos = full.end()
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

    for start, end in _tags(html, IMG_START_RE):
        a = _attrs(html[start:end])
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
        for url in script_image_urls(body):
            add(url.replace("\\/", "/"))
    return out


def script_bodies(html: str) -> list[str]:
    """Inline script texts; linear time."""
    lower = html.lower()
    out: list[str] = []
    pos = 0
    while (m := SCRIPT_START_RE.search(html, pos)) is not None:
        gt = html.find(">", m.end())
        if gt < 0:
            break  # unclosed tag: stop
        end = lower.find("</script", gt + 1)
        if end < 0:
            break  # unclosed: stop
        out.append(html[gt + 1 : end])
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
    """First <title[^>]*>([^<]*)</title> match, in linear time."""
    pos = 0
    gt = text_end = -1
    while (m := TITLE_START_RE.search(html, pos)) is not None:
        if gt < m.end():  # first ">" after this start (shared by starts before it)
            gt = html.find(">", m.end())
            if gt < 0:
                return ""
            text_end = html.find("<", gt + 1)
        if text_end < 0:
            return ""
        if TITLE_END_RE.match(html, text_end):
            return _decode(html[gt + 1 : text_end]).strip()[:200]
        pos = m.start() + 1
    return ""
