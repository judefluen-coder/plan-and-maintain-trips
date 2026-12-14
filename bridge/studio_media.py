"""Optional landmark lookup. Query Wikimedia metadata only; never fetch an image."""

from __future__ import annotations

import html
import http.client
import json
import re
import sys
import unicodedata
from pathlib import Path
from urllib.parse import quote, unquote, urlencode, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from suggest_food import distance_km


_languages = frozenset("en zh ja ko fr de es it nl pt ru vi th id ms tr ar pl el sv da fi no cs hu he hi".split())
_commons = "commons.wikimedia.org"
_max_bytes = 256_000
_user_agent = "plan-and-maintain-trips/1.0 (+https://github.com/judefluen-coder/plan-and-maintain-trips)"
_private = re.compile(r"h[oô]tel|hostel|lodging|accommodation|airbnb|private|酒店|住宿|民宿|旅館|旅馆|住址|私人|ホテル",
                      re.I)


def _query(host, **params):
    """GET only the fixed Action API. http.client never follows a redirect."""
    path = "/w/api.php?" + urlencode(dict(action="query", format="json", formatversion=2, **params))
    connection = http.client.HTTPSConnection(host, timeout=5)
    try:
        connection.request("GET", path, headers={"User-Agent": _user_agent})
        response = connection.getresponse()
        if response.status != 200:
            raise OSError("metadata unavailable")
        raw = response.read(_max_bytes + 1)
    finally:
        connection.close()
    if len(raw) > _max_bytes:
        raise ValueError("oversized metadata")
    return json.loads(raw)["query"]["pages"]


def _located(point):
    lat, lon = point.get("lat"), point.get("lon")
    return (type(lat) in (float, int) and -90 <= lat <= 90
            and type(lon) in (float, int) and -180 <= lon <= 180 and (lat, lon) != (0, 0))


def _article(value):
    match = re.fullmatch(r"([a-z]{2,3}):(.+)|https://([a-z]{2,3})\.wikipedia\.org/wiki/(.+)", value)
    if not match:
        raise ValueError("not a Wikipedia reference")
    lang = match[1] or match[3]
    title = match[2] or unquote(match[4], errors="strict")
    if lang not in _languages or _private.search(title) or not re.fullmatch(r"[\w .,'’()·・（）&–-]{2,120}", title):
        raise ValueError("unsupported language or article")
    return lang, title


def _key(value):
    return "".join(c for c in unicodedata.normalize("NFKC", value).casefold() if c.isalnum())


def _landmark(item):
    # An explicit reference keeps even the coarse coordinates on this device.
    if item.get("wikipedia") not in (None, ""):
        lang, name = _article(item["wikipedia"])
        params = dict(titles=name)
    else:
        lang, name = "en", item["name"]
        params = dict(generator="geosearch", ggscoord=f"{item['lat']:.3f}|{item['lon']:.3f}",
                      ggsradius=400, ggslimit=10, lllang="zh", lllimit=10)
    key = _key(name)
    if len(key) < 2 or key.isdigit():
        return None
    props = "coordinates|pageimages" if "titles" in params else "coordinates|pageimages|langlinks"
    pages = _query(f"{lang}.wikipedia.org", prop=props, piprop="name", pilicense="free", **params)
    matches = []
    for page in pages:
        if (page.get("ns") != 0 or not page.get("coordinates")
                or not re.fullmatch(r"[^<>\x00-\x1f]{1,240}", page["title"])):
            continue
        point = page["coordinates"][0]
        if (point.get("primary") is not True or point.get("globe") != "earth"
                or not _located(point) or distance_km(item, point) > 0.3):
            continue
        # Never choose the closest article alone: it could be the shop next door.
        titles = [page["title"]]
        if "titles" not in params:
            titles.extend(link["title"] for link in page.get("langlinks", []))
        if any(_key(title) == key for title in titles):
            matches.append(page)
    return matches[0] if len(matches) == 1 else None


def _credit(metadata, field):
    # Commons extmetadata contains HTML. Return text only, never links or markup.
    raw = metadata.get(field, {}).get("value", "")
    if len(raw) > 4096:
        raise ValueError("oversized credit")
    text = " ".join(html.unescape(re.sub(r"<[^>]*>", " ", raw)).split())
    if len(text) > 240 or "<" in text or ">" in text:
        raise ValueError("invalid credit")
    return text


def _photo(page):
    filename = page["pageimage"].replace(" ", "_")
    if not re.fullmatch(r"[^/:|?#\\\x00-\x1f]{1,240}\.jpe?g", filename, re.I):
        return None
    files = _query(_commons, prop="imageinfo", titles="File:" + filename,
                   iiprop="url|mime|extmetadata", iiurlwidth=960,
                   iiextmetadatafilter="Attribution|Artist|LicenseShortName")
    info = files[0]["imageinfo"][0]
    thumb = urlsplit(info["thumburl"])
    if (info["mime"] != "image/jpeg" or thumb.scheme != "https"
            or thumb.netloc not in ("upload.wikimedia.org", "thumb.wikimedia.org")):
        return None
    # Both Wikimedia hosts serve the same Commons thumbnails. Drop tracking parameters.
    path = unquote(thumb.path, errors="strict")
    if not re.fullmatch(r"/wikipedia/commons/thumb/[a-f0-9]/[a-f0-9]{2}/([^/]+)/\d{2,4}px-\1", path):
        return None
    if path.split("/")[-2] != filename:
        return None
    metadata = info["extmetadata"]
    author = _credit(metadata, "Attribution") or _credit(metadata, "Artist")
    license_name = _credit(metadata, "LicenseShortName")
    if not author or not re.fullmatch(r"CC BY(?:-SA)? \d\.\d|CC0(?: 1\.0)?|Public domain", license_name):
        return None
    return dict(url="https://upload.wikimedia.org" + quote(path), title=page["title"],
                source="https://commons.wikimedia.org/wiki/File:" + quote(filename),
                credit=f"{author} · {license_name}")


def lookup_photo(item: dict) -> dict | None:
    """Resolve one public stop after opt-in. Any failure leaves the stop without a photo."""
    if not isinstance(item, dict) or not _located(item) or item.get("private"):
        return None
    if any(_private.search(str(item.get(k, ""))) for k in ("id", "name", "kind", "type", "category", "icon")):
        return None
    try:
        page = _landmark(item)
        return _photo(page) if page else None
    except (OSError, http.client.HTTPException, ValueError, KeyError, IndexError,
            TypeError, AttributeError, RecursionError):
        return None
