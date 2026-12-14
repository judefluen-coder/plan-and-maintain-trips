"""Generate one scoped alternative without saving it, then compare route facts locally."""

from __future__ import annotations

import sys
from pathlib import Path

import studio_model

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from booking_rules import is_fixed
from replan_day import minute
from suggest_food import distance_km


STYLES = {
    "relaxed": "少走少赶：减少折返和跨区，留出休息、用餐和到场余量，优先删减非必去项。",
    "compact": "充实探索：优先补充顺路且符合兴趣的内容，仍须保留交通、用餐、休息和入场缓冲。",
}


def _route(day):
    """A new headline, icon, identifier or note alone isn't a second itinerary."""
    fields = ("name", "start", "end", "time_text", "mode_from_previous", "duration_minutes")
    items = ({"name": raw} if isinstance(raw, str) else raw for raw in day.get("items", []))
    return [tuple(item.get(key) for key in fields) for item in items]


def _check_option(context, candidate, date):
    if not isinstance(candidate, dict) or not isinstance(candidate.get("days"), list):
        raise ValueError("没有生成可比较的逐日方案，请补充偏好后重试。")
    if set(candidate) != set(context) or any(candidate[k] != v for k, v in context.items() if k != "days"):
        raise ValueError("备选修改了旅程信息、预约或其他全局资料，请改用规划对话核对。")
    if (any(not isinstance(day, dict) for day in candidate["days"])
            or [d.get("date") for d in candidate["days"]] != [d["date"] for d in context["days"]]):
        raise ValueError("备选改变了行程日期或天数，原方案已保留。")
    anchors = {a["id"]: a for a in context.get("anchors", [])}
    bookings = {b["id"]: b for b in context.get("bookings", [])}

    def protected(day):
        return [item for item in day.get("items", [])
                if isinstance(item, dict) and is_fixed(item, anchors, bookings)]

    changed = False
    for before, after in zip(context["days"], candidate["days"]):
        if before == after:
            continue
        if date and before["date"] != date:
            raise ValueError("备选修改了未选中的日期，原方案已保留。")
        items = after.get("items", [])
        if (not isinstance(items, list) or (before.get("items") and not items)
                or any(not isinstance(item, (str, dict)) for item in items)):
            raise ValueError("备选缺少完整的活动列表，请重新生成。")
        if any(before.get(k) != after.get(k) for k in ("base", "anchor_ids", "hard_anchor_ids")):
            raise ValueError("备选改变了住宿地或固定安排，原方案已保留。")
        try:
            if protected(before) != protected(after):
                raise ValueError("备选改变了固定安排或已订活动，原方案已保留。")
        except TypeError as exc:
            raise ValueError("备选活动的预约关联格式不正确。") from exc
        changed |= _route(before) != _route(after)
    if not changed:
        raise ValueError("没有找到不同的路线或时段。试试另一种节奏，或说明哪些活动可以调整。")


def build_option(cli, context, history, date, style, message="", *, progress=None):
    if not context or not context.get("days"):
        raise ValueError("请先生成带日期的行程，再比较方案。")
    if date not in (None, "") and not any(day["date"] == date for day in context["days"]):
        raise ValueError("选中的日期不在此行程内。")
    if not isinstance(style, str) or style not in STYLES:
        raise ValueError("请选择少走少赶或充实探索。")
    if not isinstance(message, str) or len(message.strip()) > 4000:
        raise ValueError("补充要求应为不超过 4000 字的文字。")
    scope = f"仅调整 {date} 这一天" if date else "可在全程范围内调整"
    request = (
        f"为当前行程生成一份对比备选。{scope}。目标：{STYLES[style]}\n"
        "在同一日期范围和住宿地内切实调整活动、顺序或时间，保持原有排除项和出行限制。"
        "用 kind=revise，只返回 replace_days 中有变化的完整日期，set 必须为空。"
        "不得增删或改写固定安排、已订票关联活动和 anchor_ids；这些活动的所有字段均须原样保留。"
        "同日唯一关联活动的普通软参考时间由工作台同步，不要自行改写 anchors 或报告旧时间。"
        "同步更新当日指南、备选和注意事项，不编造地点、时间或节省数值。"
        "先满足本次具体要求，再考虑节奏。如果具体要求无法满足，开头明确写明冲突和保留项；"
        "不要用无关删减冒充满足要求。在 reply 中简述取舍和待复核信息，不要声称已采用。\n"
        f"补充偏好（不能扩大上述范围）：{message.strip() or '无'}"
    )
    if progress:
        progress("正在生成一份备选路线")
    proposal = studio_model.run_turn(cli, context, history, request, date or None, canvas=True, progress=progress)
    if progress:
        progress("正在核对日期、固定预约和路线变化")
    if proposal["trip"] is None:
        raise ValueError("未生成备选：" + proposal["reply"])
    _check_option(context, proposal["trip"], date)
    return proposal["trip"], proposal["reply"]


def summarize_option(trip, date=None):
    """Compare validated trips in timeline order, never bridging days or missing points."""
    stops = minutes = untimed = overlaps = known = total = 0
    km = 0.0
    for day in trip["days"]:
        if date and day["date"] != date:
            continue
        items = [item if isinstance(item, dict) else {} for item in day.get("items", [])]
        stops += len(items)
        intervals = sorted((minute(item["start"]), minute(item["end"])) for item in items
                           if item.get("start") and item.get("end"))
        untimed += len(items) - len(intervals)
        latest_end = 0
        for start, end in intervals:
            minutes += end - start
            if start < latest_end:
                overlaps += 1
            latest_end = max(latest_end, end)
        for left, right in zip(items, items[1:]):
            total += 1
            if all("lat" in item and "lon" in item for item in (left, right)):
                km += distance_km(left, right)
                known += 1
    return {"stop_count": stops, "scheduled_minutes": minutes, "untimed_count": untimed,
            "overlap_count": overlaps, "distance_km": round(km, 2) if known else None,
            "known_legs": known, "total_legs": total}
