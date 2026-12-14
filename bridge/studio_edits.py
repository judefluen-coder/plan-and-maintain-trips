"""Deterministic stop edits for the studio. Only the host can save the preview."""

from __future__ import annotations

import copy
import re

from studio_routes import build_routes
from booking_rules import is_fixed
from replan_day import clock, minute


def _record(item):
    return item if isinstance(item, dict) else {"name": item}


def _linked(item):
    return item.get("rigidity") == "hard" or item.get("anchor_id") or item.get("booking_id")


def _check_links(trip, day, item):
    if _linked(item):
        raise ValueError("此站关联固定安排、锚点或预约，请用规划对话一起核对。")
    # Some older plans only identify a reserved activity from the other side.
    for group in ("anchors", "bookings", "planning_checklist", "transports"):
        for record in trip.get(group) or []:
            if not isinstance(record, dict):
                continue
            date = record.get("date") or record.get("intended_date")
            if date and date != day["date"]:
                continue
            if ((item.get("id") and item["id"] in (record.get("item_id"), record.get("stop_id")))
                    or item["name"] in (record.get("item"), record.get("name"), record.get("title"))):
                raise ValueError("此站与预约、交通或清单有关，请用规划对话核对关联后再改。")


def _check_slots(trip, date, start, end):
    # Some tickets and hard anchors exist only on the checklist, not in the timeline.
    bookings = {b["id"]: b for b in trip.get("bookings", [])}
    fixed = [a for a in trip.get("anchors", []) if is_fixed(a, {}, bookings)]
    fixed.extend(b for b in bookings.values() if b.get("status") == "booked")
    for record in fixed:
        value = record.get("time") or record.get("intended_time")
        if (record.get("date") or record.get("intended_date")) != date or not value:
            continue
        if not isinstance(value, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value):
            raise ValueError("固定安排的时间不明确，请先用规划对话核对。")
        slot = minute(value)
        duration = record.get("duration_minutes")
        duration = duration if type(duration) is int and duration > 0 else 1
        if start < slot + duration and end > slot - record.get("arrival_buffer_minutes", 0):
            raise ValueError(f"与 {value} 的固定安排或到场预留冲突，请换一个时段。")


def _fit(trip, day, index, requested):
    """Clamp this visit into the gap. Do not ripple changes into other visits."""
    items = [_record(raw) for raw in day["items"]]
    item = items[index]
    if requested not in (None, "") and (not isinstance(requested, str)
            or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", requested)):
        raise ValueError("请用 HH:MM 填写开始时间。")
    if not item.get("start"):
        if requested:
            raise ValueError("原站没有完整时段，请先补齐起止时间。")
        return "时间待核对"

    duration = minute(item["end"]) - minute(item["start"])
    legs = build_routes(trip, day["date"])["legs"]
    earliest = max((minute(i["end"]) for i in items[:index] if i.get("end")), default=0)
    latest = min((minute(i["start"]) for i in items[index+1:] if i.get("start")), default=1439)
    if index:
        earliest += legs[index-1]["buffer_minutes"]
    if index < len(legs):
        latest -= legs[index]["buffer_minutes"]
    latest -= duration
    if latest < earliest:
        raise ValueError(f"这个位置放不下原有的 {duration} 分钟和到场预留，请换位置或用规划对话重排。")
    if requested:
        start = minute(requested)
        if not earliest <= start <= latest:
            raise ValueError(f"与其他时段或到场预留冲突，请在 {clock(earliest)}–{clock(latest)} 之间开始。")
    elif earliest <= minute(item["start"]) <= latest:
        start = minute(item["start"])
    else:
        # Leave a little space on either side when possible, not a claim of transit time.
        margin = min(10, (latest - earliest) // 2)
        start = min(max(minute(item["start"]), earliest + (margin if index else 0)),
                    latest - (margin if index < len(legs) else 0))
    _check_slots(trip, day["date"], start, start + duration)
    item.update(start=clock(start), end=clock(start + duration))
    item.pop("time_text", None)
    return f"{item['start']}–{item['end']}"


def _refresh(day, removed=None):
    # A new route invalidates old mileage; the studio recalculates legs from the preview.
    day.pop("estimated_walk_km", None)
    if "field_card_status" in day:
        day["field_card_status"] = "draft"
    if not removed:
        return
    name = removed["name"]
    if removed.get("id") and day.get("first_cut_id") == removed["id"]:
        day.pop("first_cut_id")
        day.pop("first_cut", None)
    if name in str(day.get("first_cut", "")):
        day.pop("first_cut")
    if any(_record(raw)["name"] == name for raw in day["items"]):
        return
    guide = day.get("guide") or {}
    if isinstance(guide, dict):
        for key in ("before", "transport", "food", "decision"):
            if name in str(guide.get(key, "")):
                guide[key] = "站点已调整，请按新顺序重新核对。"
        if isinstance(guide.get("links"), list):
            guide["links"] = [link for link in guide["links"]
                              if not isinstance(link, dict) or name not in str(link.get("label", ""))]
    for key in ("title", "primary_outcome", "outcome", "weather_fallback"):
        if name in str(day.get(key, "")):
            day[key] = (_record(day["items"][0])["name"] + "等" if key == "title"
                        else "站点已调整，请按新顺序重新核对。")


def _clear_leg(items, index):
    if index < len(items) and isinstance(items[index], dict) and not _linked(items[index]):
        items[index].pop("mode_from_previous", None)


def edit_stop(trip, body):
    """Return a proposed trip and summary. target_index is the final, zero-based index."""
    if not isinstance(trip, dict) or not isinstance(body, dict) or body.get("op") not in ("move", "delete", "replace"):
        raise ValueError("请从画布选择移动、删除或替换。")
    candidate = copy.deepcopy(trip)
    op, index = body["op"], body.get("index")
    days = candidate.get("days", [])
    day = next((d for d in days if d["date"] == body.get("date")), None)
    if not day or type(index) is not int or not 0 <= index < len(day.get("items", [])):
        raise ValueError("请从当前画布选择一个有效站点。")
    date = day["date"]
    raw = day["items"].pop(index)
    item = _record(raw)
    name = item["name"]
    _check_links(candidate, day, item)
    target = day
    if op == "move":
        target = next((d for d in days if d["date"] == body.get("target_date", date)), None)
        if not target:
            raise ValueError("请选择行程内的目标日期。")
        if target is not day and (not day.get("base") or day["base"] != target.get("base")):
            raise ValueError("跨天移动仅限同一住宿地；请用规划对话核对跨城交通。")
    if not day["items"] and (op == "delete" or target is not day):
        raise ValueError("请保留当天至少一站，或用规划对话改为休息日。")

    if op != "move" or target is not day or body.get("target_index") != index:
        _clear_leg(day["items"], index)
    if op == "move":
        dest = body.get("target_index")
        items = target.setdefault("items", [])
        if type(dest) is not int or not 0 <= dest <= len(items):
            raise ValueError("请选择目标日期内的有效位置。")
        if item.get("id") and any(_record(i).get("id") == item["id"] for i in items):
            raise ValueError("目标日期已有相同编号的站点，请用规划对话核对。")
        if target is day and dest == index and body.get("start") in (None, "", item.get("start")):
            raise ValueError("位置和时间尚无变化。")
        if target is not day or dest != index:
            _clear_leg(items, dest)
            item.pop("mode_from_previous", None)
        items.insert(dest, raw)
        hours = _fit(candidate, target, dest, body.get("start"))
        summary = f"把 {date} 的「{name}」移至 {target['date']} 第 {dest+1} 站（{hours}）。"
        if target is not day:
            _refresh(target)
    elif op == "delete":
        summary = f"删除 {date} 的「{name}」。"
    else:
        value = body.get("name")
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= 200 or value.strip() == name:
            raise ValueError("请填写不同的新地点名称，最多 200 字。")
        value = value.strip()
        for excluded in candidate.get("exclusions") or []:
            place = excluded.get("name") if isinstance(excluded, dict) else str(excluded).split("：")[0]
            if isinstance(place, str) and value.casefold() == place.strip().casefold():
                raise ValueError("新地点已被列为排除项，请用规划对话先确认是否恢复。")
        # A replacement is a different place; never inherit its coordinates, photo or references.
        new = {k: item[k] for k in ("start", "end", "duration_minutes", "rigidity", "meal") if k in item}
        taken = {_record(i).get("id") for d in days for i in d.get("items", [])}
        taken.add(item.get("id"))
        number = 1
        while f"replacement-{number}" in taken:
            number += 1
        new.update(name=value, id=f"replacement-{number}")
        day["items"].insert(index, new)
        summary = f"把 {date} 的「{name}」替换为「{value}」，新地点待定位。"

    _refresh(day, None if op == "move" and target is day else item)
    for changed in (day, target) if target is not day else (day,):
        for leg in build_routes(candidate, changed["date"])["legs"]:
            if leg["status"] in ("short", "overlap"):
                raise ValueError(f"「{leg['to_name']}」衔接冲突：{leg['reason']}请先调整时间。")
    return candidate, summary + "请复核开放时间、交通与当日攻略，尚未保存。"
