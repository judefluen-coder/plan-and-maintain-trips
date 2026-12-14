"""Check adjacent stops locally; opt in per day to OSRM walking times."""

from __future__ import annotations

import http.client
import json
import math
import re
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from booking_rules import booking_for, is_fixed, ticket_time_on
from suggest_food import distance_km


# https://routing.openstreetmap.de/about.html — light, interactive use only.
_lock = threading.Lock()
_next_request = 0.0
_max_bytes = 2_000_000
_user_agent = "plan-and-maintain-trips/1.0 (+https://github.com/judefluen-coder/plan-and-maintain-trips)"


def _request(points):
    """A single request for a contiguous walking stretch. Never follow redirects."""
    global _next_request
    coords = ";".join(f"{lon:.6f},{lat:.6f}" for lon, lat in points)
    # This server selects the foot profile by prefix, not by the v1 placeholder.
    path = (f"/routed-foot/route/v1/driving/{coords}?steps=true&geometries=geojson"
            "&overview=false&radiuses=" + ";".join(["100"] * len(points)))
    with _lock:
        time.sleep(max(0, _next_request - time.monotonic()))
        _next_request = time.monotonic() + 1.05
    connection = http.client.HTTPSConnection("routing.openstreetmap.de", timeout=6)
    try:
        connection.request("GET", path, headers={"User-Agent": _user_agent})
        response = connection.getresponse()
        if response.status != 200:
            raise OSError("routing unavailable")
        raw = response.read(_max_bytes + 1)
    finally:
        connection.close()
    if len(raw) > _max_bytes:
        raise ValueError("oversized response")
    data = json.loads(raw)
    legs = data["routes"][0]["legs"]
    if data["code"] != "Ok" or not isinstance(legs, list) or len(legs) != len(points) - 1:
        raise ValueError("unexpected route")
    return legs


def _number(value, lower, upper):
    return type(value) in (int, float) and lower <= value <= upper


def _point(pair):
    return (len(pair) == 2 and _number(pair[0], -180, 180) and _number(pair[1], -90, 90))


def _walking(leg):
    distance, duration = leg["distance"], leg["duration"]
    if not _number(distance, 0, 100_000) or not _number(duration, 0, 86_400):
        raise ValueError("invalid walking time or distance")
    path = []
    for step in leg["steps"]:
        shape = step["geometry"]
        if step["mode"] != "walking" or shape["type"] != "LineString":
            raise ValueError("not a walking route")
        for pair in shape["coordinates"]:
            if not isinstance(pair, list) or not _point(pair):
                raise ValueError("invalid walking geometry")
            if not path or pair != path[-1]:
                path.append(pair)
    if not path or (len(path) == 1 and distance):
        raise ValueError("missing geometry")
    return dict(minutes=math.ceil(duration / 60), distance_m=round(distance),
                geometry={"type": "LineString", "coordinates": path} if len(path) > 1 else None)


def _clock(value):
    if isinstance(value, str) and re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", value):
        return int(value[:2]) * 60 + int(value[-2:])
    return None


def _window(previous, target, date, anchors, bookings):
    booking = booking_for(target, anchors, bookings)
    anchor = anchors.get(target.get("anchor_id"), {})
    slot = _clock(ticket_time_on(booking, date))
    if slot is None and anchor.get("rigidity") == "hard":
        slot = _clock(anchor.get("time"))
    start = _clock(target.get("start"))
    end = _clock(previous.get("end"))
    # A timed first entry on a multi-day pass does not constrain later visits.
    records = (target, anchor, booking) if booking.get("intended_date") in (None, date) else (target, anchor)
    reserve = next((obj["arrival_buffer_minutes"] for obj in records
                    if type(obj.get("arrival_buffer_minutes")) is int
                    and 0 <= obj["arrival_buffer_minutes"] <= 1440), 0)
    # Never subtract the same arrival buffer twice if the visit starts before entry.
    if start is None:
        start = slot
    if slot is not None and start is not None:
        reserve = max(0, reserve + start - slot)
    return (start - end if start is not None and end is not None else None), reserve


def _assess(leg):
    gap = leg["gap_minutes"]
    if gap is None:
        leg["reason"] = "起止时间不全，无法判断余量。" + leg["reason"]
        return
    available = gap - leg["buffer_minutes"]
    if leg["minutes"] is not None:
        leg["slack_minutes"] = available - leg["minutes"]
    if gap < 0:
        leg.update(status="overlap", reason=f"前后时段重叠 {-gap} 分钟。")
    elif available < 0 and leg["minutes"] is None:
        leg.update(status="short", reason=f"仅到场预留就差 {-available} 分钟，尚未计算路程。")
    elif leg["minutes"] is not None:
        slack = leg["slack_minutes"]
        if slack < 0:
            leg.update(status="short", reason=f"步行衔接还差 {-slack} 分钟。")
        else:
            leg.update(status="ok", reason=f"按路网估算余 {slack} 分钟。")


def build_routes(trip, date, *, online=False, progress=None):
    """Check a single dated plan without changing the trip or skipping unlocated stops."""
    day = next((d for d in trip["days"] if d["date"] == date), None)
    if day is None:
        raise ValueError("请选择当前行程中的一天。")
    anchors = {a["id"]: a for a in trip.get("anchors", [])}
    bookings = {b["id"]: b for b in trip.get("bookings", [])}
    items = [i if isinstance(i, dict) else {"name": i} for i in day.get("items", [])]
    points = [(item.get("lon"), item.get("lat")) for item in items]
    results = {"date": date, "online": online is True, "source": None, "checked_at": None, "legs": []}
    batches = []
    for index, (a, b) in enumerate(zip(items, items[1:])):
        gap, reserve = _window(a, b, date, anchors, bookings)
        row = dict(from_index=index, to_index=index + 1, from_name=a["name"], to_name=b["name"],
                   fixed=is_fixed(b, anchors, bookings), gap_minutes=gap, buffer_minutes=reserve,
                   minutes=None, distance_m=None, slack_minutes=None, geometry=None, status="unknown")
        results["legs"].append(row)
        if str(b.get("mode_from_previous") or "walk").lower() not in ("walk", "walking", "foot", "步行"):
            row["reason"] = "非步行路段，请另查交通时间。"
        elif not _point(points[index]) or not _point(points[index + 1]):
            row["reason"] = "缺少有效坐标，无法查步行路网。"
        elif distance_km(a, b) > 20:
            row["reason"] = "直线距离超过 20 公里，请另查交通方式。"
        elif online is not True:
            row["reason"] = "未联网查询步行路网。"
        elif index >= 12 or (len(batches) >= 3 and batches[-1][-1] != index - 1):
            row["reason"] = "超过单日查询上限，未查路网。"
        else:
            if not batches or batches[-1][-1] != index - 1:
                batches.append([])
            batches[-1].append(index)
            row["reason"] = "路网未返回有效步行路线，请另行核实。"

    for count, batch in enumerate(batches, 1):
        if progress:
            progress(f"查询步行路网 · 第 {count}/{len(batches)} 组")
        try:
            legs = _request(points[batch[0]:batch[-1] + 2])
        except (OSError, http.client.HTTPException, KeyError, ValueError, IndexError, TypeError, RecursionError):
            for remaining in batches[count:]:
                for index in remaining:
                    results["legs"][index]["reason"] = "此前路网请求失败，后续路段未查询。"
            break  # Don't hammer an unavailable or rate-limiting public service.
        for index, leg in zip(batch, legs):
            try:
                walk = _walking(leg)
            except (KeyError, ValueError, IndexError, TypeError):
                continue
            results["legs"][index].update(**walk, reason="")
            results.update(source="FOSSGIS OSRM", checked_at=datetime.now(timezone.utc).isoformat())
    for row in results["legs"]:
        _assess(row)
    return results
