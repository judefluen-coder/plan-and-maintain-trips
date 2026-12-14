"""Build portable field guides or explicitly publish a confirmed plan to Feishu."""

from __future__ import annotations

import html
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from booking_rules import delivery_status, visit_time_warnings
from export_field_pack import calendar, kml, page
from render_field_cards import day_items, render_card, render_markdown
from render_route_map import render, route_from_trip
from validate_trip import validate_for_delivery


STATUS = {"booked": "已预约", "bookable": "可预约（尚未预订）", "not_released": "未开售",
          "date_not_in_system": "日期尚未显示", "sold_out": "已售罄", "walk_in": "现场前往",
          "same_day": "当天放票", "needs_recheck": "待复核", "unknown": "未知"}


def _joined(*parts):
    return " · ".join(str(x) for x in parts if x is not None and x != "")


def _url(value):
    if not isinstance(value, str) or any(c.isspace() for c in value):
        return ""
    try:
        parsed = urlsplit(value)
        return value if parsed.scheme in {"http", "https"} and parsed.hostname and not parsed.username else ""
    except ValueError:
        return ""


def _rows(trip):
    """A shared ordered set of (kind, text, optional link) for local and cloud editions."""
    info = trip["trip"]
    yield "title", info["title"], ""
    yield "p", _joined(info["start_date"] + " — " + info["end_date"], f'{info["travelers"]} 人', info.get("timezone")), ""
    if info.get("demo"):
        yield "p", "示例或历史行程：开放与预约状态不代表今天库存。", ""
    yield "h1", "预约与出发清单", ""
    for warning in visit_time_warnings(trip):
        yield "todo", warning, ""
    for task in trip.get("planning_checklist", []):
        if isinstance(task, dict):
            yield "todo", _joined(task.get("date") or task.get("when"), task.get("name"), task.get("action")), _url(task.get("url"))
        elif isinstance(task, str):
            yield "todo", task, ""
    for booking in trip.get("bookings", []):
        status = delivery_status(booking)
        detail = _joined(booking.get("intended_date"), booking.get("intended_time"), booking.get("item") or booking.get("id"), STATUS.get(status, status),
                         booking.get("note"), "核验：" + str(booking["checked_at"]) if booking.get("checked_at") else "",
                         "下次复核：" + str(booking["next_check_at"]) if booking.get("next_check_at") else "", booking.get("fallback"))
        yield "done" if status == "booked" else "todo", detail, _url(booking.get("source_url"))
    if not trip.get("planning_checklist") and not trip.get("bookings"):
        yield "p", "当前没有记录预约事项，不代表全程无需预约。", ""
    for n, day in enumerate(trip["days"], 1):
        yield "h1", _joined(f"Day {n}", day["date"], day.get("title") or day.get("base")), ""
        yield "p", day.get("primary_outcome") or day.get("outcome") or "", ""
        for item in day_items(day):
            clock = "–".join(str(item[k]) for k in ("start", "end") if item.get(k)) or item.get("time_text")
            yield "p", _joined(clock, item.get("name"), item.get("address"), item.get("mode_from_previous"), item.get("note")), _url(item.get("source_url"))
        guide = day.get("guide") if isinstance(day.get("guide"), dict) else {}
        for name, value in (("出门前", guide.get("before")), ("交通", guide.get("transport")), ("沿线餐食", guide.get("food")),
                            ("临场取舍", guide.get("decision")), ("优先可删", day.get("first_cut")), ("天气备选", day.get("weather_fallback"))):
            if value:
                yield "p", f"{name}：{value}", ""
        for link in guide.get("links", []):
            if isinstance(link, dict) and _url(link.get("url")):
                yield "p", link.get("label") or "参考入口", _url(link.get("url"))
    for group, title, keys in (
        ("segments", "住宿基地", ("base", "start_date", "end_date", "lodging_status")),
        ("transports", "城际交通", ("date", "from", "to", "mode", "departure", "arrival", "note")),
        ("restaurants", "餐厅候选", ("base", "name", "price_level", "reservation", "note")),
        ("evidence", "来源与复核", ("claim", "applies_to", "checked_at", "next_check_at")),
    ):
        if trip.get(group):
            yield "h1", title, ""
            for record in trip[group]:
                if isinstance(record, dict):
                    yield "p", _joined(*(record.get(k) for k in keys)), _url(record.get("source_url"))


def _route_svgs(trip):
    known = [d["date"] for d in trip["days"] if any("lat" in p and "lon" in p for p in day_items(d))]
    result = {}
    if known:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "trip.json"
            path.write_text(json.dumps(trip, ensure_ascii=False), encoding="utf-8")
            for i in range(0, len(known), 6):
                chunk = known[i:i + 6]
                route = route_from_trip(str(path), chunk[0], chunk[-1])
                name = "route.svg" if not i else f"route-{i // 6 + 1}.svg"
                result[name] = render(route, 2480, 3508)
    return result


def _document(trip, maps, cloud=False):
    body = []
    for kind, text, url in _rows(trip):
        if not text:
            continue
        tag = {"title": "title" if cloud else "h1", "h1": "h1" if cloud else "h2",
               "todo": "checkbox" if cloud else "p", "done": "checkbox" if cloud else "p"}.get(kind, "p")
        attrs = (' done="true"' if kind == "done" else ' done="false"') if cloud and tag == "checkbox" else ""
        prefix = "" if cloud else {"todo": "☐ ", "done": "☑ "}.get(kind, "")
        link = f'　<a href="{html.escape(url, quote=True)}">查看来源 ↗</a>' if url else ""
        body.append(f"<{tag}{attrs}>{prefix}{html.escape(str(text))}{link}</{tag}>")
        if kind == "title":
            for name, svg in maps.items():
                if cloud:
                    body.append('<whiteboard type="svg">' + svg[svg.index("<svg"):] + '</whiteboard>')
                else:
                    body.append(f'<a href="{name}"><img src="{name}" alt="多日路线示意图"></a>')
            if not maps:
                body.append("<p>暂无已定位的站点；本版按时间顺序展示，不绘制虚构地图点。</p>")
    content = "\n".join(body)
    if cloud:
        return content
    return ('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>远行策划 · 旅行手册</title><style>body{max-width:54rem;margin:3rem auto;padding:0 1.4rem;font:17px/1.75 system-ui;color:#203e42}'
            'h2{border-top:1px solid #ccc;padding-top:1em}img{max-width:100%;height:auto}a{color:#116d69}</style><main>' + content + '</main></html>')


def _markdown(trip, maps):
    lines = []
    prefix = {"title": "# ", "h1": "## ", "todo": "- [ ] ", "done": "- [x] "}
    for kind, text, url in _rows(trip):
        if text:
            # Trip content is text, not executable Markdown (notably embeds or raw HTML).
            label = re.sub(r"([\\`*_{}\[\]()#+.!|~>-])", r"\\\1", html.escape(" ".join(str(text).splitlines()), quote=False))
            link = "　[查看来源](<" + url.replace("<", "%3C").replace(">", "%3E") + ">)" if url else ""
            lines.append(prefix.get(kind, "") + label + link)
        if kind == "title":
            lines.extend(f"![多日路线示意图]({name})" for name in maps)
    return "\n\n".join(lines) + "\n"


def export_zip(trip: dict) -> bytes:
    validate_for_delivery(trip)
    maps = _route_svgs(trip)
    days = trip["days"]
    buffer = io.BytesIO()
    with ZipFile(buffer, "w", ZIP_DEFLATED) as archive:
        archive.writestr("guide.html", _document(trip, maps))
        archive.writestr("guide.md", _markdown(trip, maps))
        delivered = [dict(b, status=delivery_status(b)) for b in trip["bookings"]]
        archive.writestr("trip.json", json.dumps(dict(trip, bookings=delivered), ensure_ascii=False, indent=2))
        archive.writestr("route-offline.html", page(trip, days))
        archive.writestr("field-cards.md", render_markdown(trip))
        for n, day in enumerate(days):
            archive.writestr(f"day-{n + 1:02d}.svg", render_card(trip, day, n))
        for name, svg in maps.items():
            archive.writestr(name, svg)
        if maps:
            archive.writestr("trip.kml", kml(trip, days))
        try:
            zone = ZoneInfo(trip["trip"].get("timezone") or "")
        except (ValueError, ZoneInfoNotFoundError):
            zone = None
        timed = any(p.get("start") and p.get("end") for day in days for p in day_items(day))
        if zone and timed:
            archive.writestr("trip.ics", calendar(trip, days, zone))
        notes = ["先打开 guide.html 查看完整攻略（含预约清单和来源）；guide.md 可编辑或导入其他文档工具，逐日执行卡为 day-*.svg。"]
        if delivered != trip["bookings"]:
            notes.append("导出时已将未核实或缺少来源、核验时间的票务状态标为待复核，未更改原行程。")
        if not maps:
            notes.append("没有有效地图点，未生成静态路线图或 KML。")
        if not zone or not timed:
            notes.append("缺少有效时区或准确起止时间，未生成日历。")
        else:
            notes.append("日历只包含有准确起止时间的活动；未关联活动的预约、待定时段请另查预约清单。")
        archive.writestr("README.txt", "\n".join(notes))
    return buffer.getvalue()


def feishu_available() -> bool:
    """Only detect the binary here; do not access user credentials on each page view."""
    return shutil.which("lark-cli") is not None


def _cli(args, *, content=None):
    try:
        result = subprocess.run(["lark-cli", *args], input=content or "", text=True, encoding="utf-8",
                                capture_output=True, timeout=90, check=False,
                                env={**os.environ, "LARKSUITE_CLI_NO_UPDATE_NOTIFIER": "1", "LARKSUITE_CLI_NO_SKILLS_NOTIFIER": "1"})
    except subprocess.TimeoutExpired as exc:
        raise ValueError("飞书请求超时；若已发起发布，请先在飞书中检查是否已创建，避免重复发布。") from exc
    if result.returncode:
        raise ValueError("飞书未完成请求。请检查网络及 lark-cli 用户授权（lark-cli auth login --domain docs），确认是否已创建后再试。")
    try:
        return json.loads(result.stdout)
    except ValueError as exc:
        raise ValueError("飞书 CLI 未返回有效结果；请在飞书中检查是否已创建，勿直接重复发布。") from exc


def publish_feishu(trip: dict) -> str:
    """The caller must obtain an explicit publish click; never modify an existing doc."""
    validate_for_delivery(trip)
    if not feishu_available():
        raise ValueError("未安装 lark-cli，仍可在此下载完整攻略。")
    identity = _cli(["auth", "status", "--json"]).get("identities", {}).get("user", {})
    if not identity.get("available"):
        raise ValueError("尚未登录飞书用户账号：请先完成 lark-cli auth login --domain docs 授权，或下载离线攻略。")
    maps = _route_svgs(trip)
    doc = _document(trip, maps, cloud=True)
    response = _cli(["docs", "+create", "--as", "user", "--doc-format", "xml", "--content", "-", "--format", "json"], content=doc)
    document = response.get("data", {}).get("document", {})
    url = _url(document.get("url"))
    if response.get("ok") is not True or response.get("identity") != "user" or not url or not url.startswith("https://"):
        raise ValueError("飞书未返回可确认的用户文档链接；请先到飞书最近文档检查，避免重复发布。")
    try:
        result = _cli(["docs", "+fetch", "--as", "user", "--doc", url, "--format", "json"])
        readback = result.get("data", {}).get("document", {}).get("content", "")
        root = ET.fromstring("<doc>" + readback + "</doc>")
        visible = "".join(root.itertext())
        expected = [trip["trip"]["title"], *(d["date"] for d in trip["days"])]
        expected.extend(str(b.get("item") or b["id"]) for b in trip.get("bookings", []))
        expected.extend(STATUS[delivery_status(b)] for b in trip.get("bookings", []))
        if (result.get("ok") is not True or not all(t in visible for t in expected)
                or len(root.findall(".//whiteboard")) < len(maps)):
            raise ValueError("回读缺少内容")
    except (ValueError, ET.ParseError) as exc:
        raise ValueError(f"文档已创建，但内容尚未核验完整。请打开 {url} 检查，不要重复发布。") from exc
    return url
