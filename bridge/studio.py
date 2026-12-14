#!/usr/bin/env python3
"""Private, same-origin Codex travel studio. One directory is one journey."""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import mimetypes
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import webbrowser
from contextlib import contextmanager
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from booking_rules import booking_for, is_fixed, ticket_time_on, visit_time_warnings
from validate_trip import validate
from studio_model import run_turn
from studio_edits import edit_stop
from studio_options import build_option, summarize_option
from studio_routes import build_routes
from studio_outputs import export_zip, feishu_available, publish_feishu


class Problem(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def read(path, default):
    try:
        return json.loads(path.read_text(encoding="utf8"))
    except FileNotFoundError:
        return default


def write(path, data):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf8", dir=path.parent, delete=False) as out:
        tmp = Path(out.name)
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def check(trip):
    try:
        findings, _ = validate(trip)
    except (TypeError, ValueError, AttributeError) as exc:
        raise Problem(422, "行程结构不能读取：" + str(exc)) from exc
    if findings.errors:
        raise Problem(422, "行程没有通过检查：" + "；".join(findings.errors[:6]))
    if not trip["days"] or not trip["trip"].get("title"):
        raise Problem(422, "行程需要标题和至少一天的安排。")
    return findings.warnings


def local_checks(trip):
    return {day["date"]: build_routes(trip, day["date"]) for day in (trip or {}).get("days", [])}


SAMPLE = ROOT / "assets/kyoto.example.json"
MEDIA = ROOT / "web/examples/kyoto"


def example_pack(trip):
    """Use only bundled media for matching places, never paths supplied in a trip."""
    if not trip or trip["trip"].get("id") != "kyoto-2027-may":
        return None
    template = read(SAMPLE, None)
    if not template:
        return None
    base = "/web/examples/kyoto/"
    known = {s["id"]: s for day in template["days"] for s in day["items"]}
    media = read(MEDIA / "photos.json", {})
    photos, maps = {}, {}
    points = [[s for s in day.get("items", []) if isinstance(s, dict) and
               isinstance(s.get("lat"), (int, float)) and isinstance(s.get("lon"), (int, float))]
              for day in trip["days"]]
    all_stops = [s for group in points for s in group]
    for stop in all_stops:
        key = stop.get("id")
        if key in media and all(stop.get(k) == known[key].get(k) for k in ("name", "lat", "lon")):
            photos[key] = dict(media[key], url=base + media[key]["file"])
    boxes = read(MEDIA / "maps.json", {})
    for index, group in enumerate([all_stops, *points]):
        box = boxes.get(str(index))
        if box and group and all(box[0] < s["lon"] < box[2] and box[1] < s["lat"] < box[3] for s in group):
            maps[str(index)] = box
    return dict(base=base, maps=maps, photos=photos) if maps or photos else None


def fixed_records(data):
    if not data:
        return {}
    anchors = {a["id"]: a for a in data["anchors"]}
    bookings = {b["id"]: b for b in data["bookings"]}
    fixed_anchors = {i: a for i, a in anchors.items() if is_fixed(a, {}, bookings)}
    records = {f"固定安排 {i}": a for i, a in fixed_anchors.items()}
    booking_ids = {a.get("booking_id") for a in fixed_anchors.values()}
    for day in data["days"]:
        for item in day.get("items", []):
            if isinstance(item, dict) and is_fixed(item, anchors, bookings):
                ticket = booking_for(item, anchors, bookings)
                if ticket:
                    booking_ids.add(ticket["id"])
                # Legacy items need not have IDs; don't overwrite two same-name visits.
                label = f"{day['date']} · 活动 {item['name']}"
                records.setdefault(label, []).append(item)
        for anchor in day.get("anchor_ids", []):
            if anchor in fixed_anchors:
                records[f"{day['date']} · 固定安排 {anchor}"] = anchor
    records.update({f"预约 {i}": b for i, b in bookings.items() if b.get("status") == "booked" or i in booking_ids})
    return records


def edit_item(context, body):
    candidate = copy.deepcopy(context)
    date, index, fields = body.get("date"), body.get("index"), body.get("fields")
    day = next((d for d in (candidate or {}).get("days", []) if d["date"] == date), None)
    if not day or type(index) is not int or not 0 <= index < len(day.get("items", [])):
        raise Problem(400, "请从当前画布选择要编辑的活动。")
    limits = {"name": 200, "start": 5, "end": 5, "note": 1000}
    if not isinstance(fields, dict) or not fields or fields.keys() - limits.keys():
        raise Problem(400, "只可直接编辑活动名称、起止时间或备注。")
    original = day["items"][index]
    item = dict(original) if isinstance(original, dict) else {"name": original}
    for key, value in fields.items():
        if not isinstance(value, str) or len(value.strip()) > limits[key]:
            raise Problem(400, "输入有误：名称最多 200 字、备注最多 1000 字，时间请用 HH:MM。")
        value = value.strip()
        if not value and key != "name":
            item.pop(key, None)
        elif not value:
            raise Problem(400, "活动名称不能为空。")
        else:
            item[key] = value
    start, end = item.get("start"), item.get("end")
    if start or end:
        if not all(isinstance(t, str) and re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", t) for t in (start, end)) or start >= end:
            raise Problem(400, "请填写同一天的起止时间（HH:MM），结束须晚于开始；也可以两个都留空。")
    old = original if isinstance(original, dict) else {"name": original}
    if item == old:
        raise Problem(400, "活动尚无改动。")
    if start != old.get("start"):
        anchors = {a["id"]: a for a in candidate["anchors"]}
        booking = booking_for(item, anchors, {b["id"]: b for b in candidate["bookings"]})
        anchor = anchors.get(item.get("anchor_id"), {})
        if (anchor.get("rigidity") == "hard" and anchor.get("time")) or ticket_time_on(booking, date):
            raise Problem(400, "开始时间关联固定安排或已订票。请用规划对话核对预约后再一起调整。")
    day["items"][index] = item
    return candidate, f"已预览 {date} 的「{item['name']}」修改，尚未保存。"


def sync_visit_times(previous, candidate):
    """Follow one-to-one soft reference times, never sold tickets or explicit constraints."""
    if not previous:
        return
    old_anchors = {a["id"]: a for a in previous["anchors"]}
    days = {day["date"]: day for day in previous["days"]}
    bookings = {b["id"]: b for b in previous["bookings"]}
    targets = {b["id"]: b for b in candidate["bookings"]}
    updated = {day["date"]: day for day in candidate["days"]}
    for anchor in candidate["anchors"]:
        key, date = anchor["id"], anchor.get("date")
        if (anchor.get("rigidity") != "soft" or not anchor.get("time")
                or anchor != old_anchors.get(key) or date not in days or date not in updated):
            continue
        old, new = ([i for i in day.get("items", []) if isinstance(i, dict) and i.get("anchor_id") == key]
                    for day in (days[date], updated[date]))
        if len(old) != 1 or len(new) != 1:
            continue
        before, after = old[0], new[0]
        if (before.get("start") != anchor["time"] or not after.get("start")
                or before.get("id") != after.get("id") or before.get("name") != after.get("name")
                or before.get("booking_id") != after.get("booking_id")
                or any(is_fixed(i, old_anchors, bookings) for i in (before, after))):
            continue
        link = before.get("booking_id") or anchor.get("booking_id")
        if link:
            ticket = targets.get(link, {})
            if (ticket != bookings.get(link) or ticket.get("status") != "needs_recheck"
                    or ticket.get("intended_date") != date or ticket.get("intended_time") != anchor["time"]
                    or anchor.get("booking_id", link) != link
                    or any(a.get("id") != key and a.get("booking_id") == link for a in candidate["anchors"])
                    or any(isinstance(s, dict) and s is not after and s.get("booking_id") == link
                           for day in candidate["days"] for s in day.get("items", []))):
                continue
            ticket["intended_time"] = after["start"]
        anchor["time"] = after["start"]


def make_pending(saved, candidate, summary, prior_draft=None, *, restoring=False):
    warnings = check(candidate)
    if not restoring:
        sync_visit_times(prior_draft["trip"] if prior_draft else saved, candidate)
    warnings[:0] = visit_time_warnings(candidate)
    for day in candidate["days"]:
        for leg in build_routes(candidate, day["date"])["legs"]:
            if leg["status"] == "short" and len(warnings) < 10:
                warnings.append(f"{day['date']}「{leg['to_name']}」{leg['reason']}")
        timed = sorted((item for item in day.get("items", []) if isinstance(item, dict) and item.get("start")),
                       key=lambda item: item["start"])
        previous = None
        for item in timed:
            if previous and item["start"] < previous["end"] and len(warnings) < 10:
                warnings.append(f"{day['date']}「{previous['name']}」和「{item['name']}」时段重叠，请核对。")
            if not previous or item["end"] > previous["end"]:
                previous = item
    # Saved records stay authoritative. For new commitments first mentioned in
    # a draft, preserve their initial values across edits, follow-ups and reloads.
    baseline = fixed_records(saved)
    draft_fixed = {}
    if prior_draft and candidate != saved:
        draft_fixed.update(prior_draft.get("draft_fixed", {}))
        for label, value in fixed_records(prior_draft["trip"]).items():
            if label not in baseline:
                draft_fixed.setdefault(label, value)
    fixed = fixed_records(candidate)
    changed = [label for label, old in {**baseline, **draft_fixed}.items() if fixed.get(label) != old]
    booked = {b["id"] for b in (saved or {}).get("bookings", []) if b.get("status") == "booked"}
    for booking in candidate["bookings"]:
        if booking.get("status") == "booked" and booking["id"] not in booked:
            label = f"预约 {booking['id']}"
            if label in changed:
                changed.remove(label)
            detail = " ".join(str(booking[k]) for k in ("intended_date", "intended_time", "item") if booking.get(k))
            confirmation = f"{detail}（{booking['id']}）" if detail else booking["id"]
            changed.append(f"我已取得预约凭证：{confirmation}")
    imported = {"imported": prior_draft["imported"]} if prior_draft and "imported" in prior_draft else {}
    return {**imported, "id": secrets.token_urlsafe(18), "trip": candidate, "base": digest(saved),
            "summary": summary, "hard_changes": changed, "draft_fixed": draft_fixed, "warnings": warnings[:10]}


class Journey:
    def __init__(self, project, cli, brief=None):
        self.project = Path(project).resolve()
        if self.project == ROOT or ROOT in self.project.parents:
            raise ValueError("请将真实旅程保存在 Skill 安装目录之外。")
        self.meta = self.project / ".trip-studio"
        self.meta.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.file = self.project / "trip.json"
        self.state = self.meta / "conversation.json"
        self.cli = cli
        self.lock = threading.Lock()
        self.progress = {}
        self.options = {}
        if brief and not self.state.exists():
            write(self.state, {"history": [{"role": "user", "content": brief}], "pending": None})

    def snapshot(self):
        trip = read(self.file, None)
        if trip is not None:
            check(trip)
        meta = read(self.state, {"history": [], "pending": None})
        current = meta["pending"]["trip"] if meta["pending"] else trip
        return dict(trip=trip, history=meta["history"], pending=meta["pending"],
                    pack=example_pack(current), routes=local_checks(current),
                    capabilities={"canvas_generate": True, "canvas_edit": True, "canvas_outline": True,
                                  "planning_tools": True},
                    version=digest([trip, meta]), feishu_available=feishu_available())

    def revisions(self):
        folder = self.meta / "versions"
        if folder.is_symlink():
            raise Problem(422, "版本目录不能是符号链接。")
        for path in sorted(folder.glob("*.json"), reverse=True):
            if not path.is_symlink() and re.fullmatch(r"\d{20}-[0-9a-f]{12}", path.stem):
                yield path

    def archive(self, trip):
        folder = self.meta / "versions"
        if folder.is_symlink():
            raise Problem(422, "版本目录不能是符号链接。")
        folder.mkdir(exist_ok=True, mode=0o700)
        stamp = datetime.now(timezone.utc)
        key = stamp.strftime("%Y%m%d%H%M%S%f") + "-" + digest(trip)[:12]
        write(folder / (key + ".json"), dict(saved=stamp.isoformat(), trip=trip))

    def option(self, body, version):
        for option in self.options.values():
            if option["id"] == body.get("option_id") and option["version"] == version:
                return option
        raise Problem(409, "备选方案已过期，请重新比较。")

    def compare(self, body, context, history, progress):
        style, date = body.get("style"), body.get("date")
        if style not in ("relaxed", "compact"):
            raise Problem(400, "请选择一种方案。")
        candidate, summary = build_option(self.cli, context, history, date, style, body.get("message", ""),
                                          progress=progress)
        progress("正在核对行程、日期与固定预约")
        warnings = check(candidate)
        sync_visit_times(context, candidate)
        warnings[:0] = visit_time_warnings(candidate)
        if fixed_records(candidate) != fixed_records(context):
            raise Problem(422, "备选方案涉及固定安排，已停止比较。请改用对话调整预约。")
        if self.snapshot()["version"] != body["version"]:
            raise Problem(409, "比较期间行程已更新，请重新读取。")
        result = {"id": secrets.token_urlsafe(18), "version": body["version"], "style": style,
                  "date": date, "trip": candidate, "summary": summary, "warnings": warnings[:10],
                  "routes": local_checks(candidate),
                  "before": summarize_option(context, date), "after": summarize_option(candidate, date)}
        # A pair of previews is transient. Never accept client-supplied trip content on adoption.
        self.options[style] = result
        return result

    def operate(self, action, body):
        if not self.lock.acquire(blocking=False):
            raise Problem(409, "另一个请求正在途，请等待完成后再试。")
        try:
            request_id = body.get("request_id")
            if request_id is not None and (not isinstance(request_id, str) or not re.fullmatch(r"[a-zA-Z0-9-]{8,64}", request_id)):
                raise Problem(400, "请求标识无效。")

            def progress(stage):
                if request_id:
                    self.progress = {"id": request_id, "stage": stage}

            progress("正在读取行程和出行条件")
            current = self.snapshot()
            trip, history, pending = current["trip"], current["history"], current["pending"]
            planning = action in ("chat", "generate", "edit", "compare", "adopt", "routes", "import",
                                  "revisions", "restore", "arrange")
            if (planning or action == "publish") and body.get("version") != current["version"]:
                raise Problem(409, "行程已更新，请刷新工作台后再试。")
            context = pending["trip"] if pending else trip
            if planning and pending and pending["base"] != digest(trip):
                raise Problem(409, "文件已在其他位置被修改，请放弃旧草稿后继续。")
            if action in ("revisions", "restore"):
                if pending or not trip:
                    raise Problem(409, "请先处理当前草案，再查看旧版本。")
                if action == "revisions":
                    versions = []
                    for path in self.revisions():
                        record = read(path, None)
                        if record:
                            old = record["trip"]
                            versions.append(dict(id=path.stem, saved=record["saved"], title=old["trip"]["title"],
                                                 days=len(old["days"]), stops=sum(len(d.get("items", [])) for d in old["days"])))
                    return {"versions": versions}
                path = next((p for p in self.revisions() if p.stem == body.get("id")), None)
                if not path:
                    raise Problem(404, "找不到该历史版本。")
                record = read(path, {})
                candidate = record.get("trip")
                if not candidate or not path.stem.endswith("-" + digest(candidate)[:12]):
                    raise Problem(422, "历史版本内容有变动，无法恢复。")
                if candidate == trip:
                    raise Problem(400, "这个版本与当前行程相同。")
                summary = "恢复历史行程的预览。请重新核对预约、票价与开放时间；对话记录不会回退。"
                pending = make_pending(trip, candidate, summary, restoring=True)
                history.append({"role": "assistant", "content": summary})
            elif action == "import":
                if context or any(m.get("role") == "user" for m in history):
                    raise Problem(409, "只能导入到空白旅程，请新建旅程后再试。")
                candidate = read(SAMPLE, None) if body.get("example") == "kyoto" else body.get("trip")
                if not isinstance(candidate, dict):
                    raise Problem(422, "请选择符合格式的 trip.json 文件。")
                summary = "已导入行程，核对后再保存。"
                try:
                    pending = make_pending(None, candidate, summary)
                    pending["imported"] = candidate
                except (KeyError, TypeError, AttributeError, IndexError, OverflowError) as exc:
                    raise Problem(422, "无法读取行程日期或站点，请检查 trip.json 格式。") from exc
                history.append({"role": "assistant", "content": summary})
            elif action in ("routes", "compare", "adopt"):
                date = body.get("date")
                if not context or (date is not None and not any(d["date"] == date for d in context["days"])):
                    raise Problem(400, "请先选择行程中的日期。")
                if action == "compare":
                    return self.compare(body, context, history, progress)
                option = self.option(body, current["version"]) if body.get("option_id") is not None else None
                if action == "routes":
                    if date is None:
                        raise Problem(400, "请先选择一天。")
                    result = build_routes(option["trip"] if option else context, date,
                                          online=body.get("confirm_online") is True, progress=progress)
                    if self.snapshot()["version"] != current["version"]:
                        raise Problem(409, "核对期间行程已更新，请重新读取。")
                    return result
                if not option or (option["date"] and date != option["date"]):
                    raise Problem(400, "请选择正确的方案和日期。")
                candidate = copy.deepcopy(option["trip"])
                if date:
                    candidate["days"] = [day if day["date"] == date else context["days"][i]
                                         for i, day in enumerate(candidate["days"])]
                    # Recompute only this day's soft references when adopting part of a full-trip option.
                    candidate["anchors"] = copy.deepcopy(context["anchors"])
                    candidate["bookings"] = copy.deepcopy(context["bookings"])
                if candidate == context:
                    raise Problem(400, "所选日期与原方案相同，无需采用。")
                title = "轻松漫游" if option["style"] == "relaxed" else "充实探索"
                summary = f"已将「{title}」的{date or '全程'}安排放入草案，尚未保存。"
                pending = make_pending(trip, candidate, summary, pending)
                history.append({"role": "assistant", "content": summary})
            elif action == "publish":
                if body.get("confirm_publish") is not True:
                    raise Problem(400, "发布会在飞书创建文档，请先确认。")
                if not trip or pending:
                    raise Problem(409, "请先确认或放弃草稿，再发布已保存的攻略。")
                url = publish_feishu(trip)
                write(self.state, {"history": history + [{"role": "assistant", "content": "已发布已保存的攻略：" + url}], "pending": None})
                return {"url": url, "session": self.snapshot()}
            elif action == "handoff":
                brief = body.get("brief")
                if not isinstance(brief, str) or not 1 <= len(brief.strip()) <= 12000:
                    raise Problem(400, "交接摘要格式不正确。")
                note = {"role": "user", "content": "来自 Codex 对话的旅行摘要：\n" + brief.strip()}
                if not history or history[-1] != note:
                    history.append(note)
            elif action in ("chat", "generate"):
                message = body.get("message", "")
                date = body.get("date")
                if not isinstance(message, str) or len(message.strip()) > 12000 or (action == "chat" and not message.strip()):
                    raise Problem(400, "请输入 1–12000 字的旅行要求。")
                if date is not None and not any(d["date"] == date for d in (context or {}).get("days", [])):
                    raise Problem(400, "选中的日期不在此行程内。")
                message = message.strip()
                if action == "generate":
                    if not context and not message and not any(m.get("role") == "user" for m in history):
                        raise Problem(400, "先写下目的地、日期或天数，也可以选一个示例再改。")
                    message = "生成行程画布" + ("：" + message if message else "。")
                    proposal = run_turn(self.cli, context, history, message, date, canvas=True,
                                        **({"progress": progress} if request_id else {}))
                else:
                    proposal = run_turn(self.cli, context, history, message, date,
                                        **({"progress": progress} if request_id else {}))
                progress("正在核对行程、日期与固定预约")
                if self.snapshot()["version"] != current["version"]:
                    raise Problem(409, "生成期间行程已在其他位置被修改；没有覆盖文件，请刷新重试。")
                answer = proposal["reply"]
                candidate = proposal["trip"]
                if candidate is not None:
                    pending = make_pending(trip, candidate, answer, pending)
                response = {"role": "assistant", "content": answer}
                if proposal.get("outline") is not None:
                    response["outline"] = proposal["outline"]
                history += [{"role": "user", "content": message}, response]
            elif action in ("edit", "arrange"):
                if not context:
                    raise Problem(400, "请先生成行程。")
                if action == "arrange":
                    try:
                        candidate, summary = edit_stop(context, body)
                    except ValueError as exc:
                        raise Problem(422, str(exc)) from exc
                else:
                    candidate, summary = edit_item(context, body)
                pending = make_pending(trip, candidate, summary, pending)
                history.append({"role": "assistant", "content": "手动编辑：" + summary})
            elif action in ("apply", "discard"):
                if not pending or pending["id"] != body.get("id"):
                    raise Problem(409, "这份草稿已失效，请刷新。")
                if action == "apply":
                    if digest(trip) != pending["base"]:
                        raise Problem(409, "本机行程有新版本，不能覆盖；请放弃旧草稿。")
                    if pending.get("hard_changes") and body.get("confirm_protected") is not True:
                        raise Problem(409, "这会改变已固定的安排或预约，需要单独确认。")
                    check(pending["trip"])
                    if trip is not None:
                        self.archive(trip)
                        write(self.meta / "trip.previous.json", trip)
                    elif pending.get("imported") and pending["imported"] != pending["trip"]:
                        self.archive(pending["imported"])
                    write(self.file, pending["trip"])
                history = history + [{"role": "assistant", "content": "草稿已确认保存。" if action == "apply" else "草稿已放弃，未写入行程。"}]
                pending = None
            else:
                raise Problem(404, "未知操作")
            progress("正在写入本机工作台")
            write(self.state, {"history": history, "pending": pending})
            self.options.clear()
            return self.snapshot()
        finally:
            self.lock.release()


STATIC = {"/web/" + name: ROOT / "web" / name for name in
          ("studio.html", "studio.js", "studio.css", "studio-evidence.js", "studio-planning.js", "studio-editor.js",
           "index.html", "app.js", "style.css", "poi-icons.js", "cut.js", "cut.css",
           "geo-sheet.js", "journey.css")}
STATIC.update({"/web/cut/" + asset.name: asset for asset in (ROOT / "web/cut").iterdir()
               if asset.suffix in {".webp", ".jpg", ".svg", ".png"} and not asset.is_symlink()})
STATIC["/"] = STATIC["/web/studio.html"]
STATIC["/studio.html"] = STATIC["/web/studio.html"]
STATIC.update({"/web/examples/kyoto/" + f.name: f for f in MEDIA.glob("*")
               if (f.suffix in {".jpg", ".webp"} or f.name == "credits.md") and not f.is_symlink()})


class StudioHTTP(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, journey, port=0):
        super().__init__(("127.0.0.1", port), Handler)
        self.journey, self.token = journey, secrets.token_urlsafe(32)
        self.authority = "127.0.0.1:" + str(self.server_port)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Private prompts and access tokens do not belong in request logs.

    def send_bytes(self, status, data, mime, *, archive=False):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        if urlsplit(self.path).path != "/web/index.html":
            self.send_header("Content-Security-Policy", "default-src 'self'; connect-src 'self'; style-src 'self'; "
                             "img-src 'self' data: https://tile.openstreetmap.org https://upload.wikimedia.org; "
                             "frame-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'")
        if archive:
            self.send_header("Content-Disposition", 'attachment; filename="trip-field-pack.zip"')
        self.end_headers()
        self.wfile.write(data)

    def photo(self, body):
        """Resolve a selected public stop, never an arbitrary URL supplied by the page."""
        if body.get("confirm_online") is not True:
            raise Problem(400, "请先确认联网查询该站照片。")
        journey = self.server.journey
        session = journey.snapshot()
        if body.get("version") != session["version"]:
            raise Problem(409, "行程已更新，请重新打开剪辑台。")
        source = session["pending"] or session
        if body.get("option_id"):
            source = journey.option(body, session["version"])
        day = next((d for d in (source["trip"] or {}).get("days", [])
                    if d["date"] == body.get("date")), None)
        index = body.get("index")
        if not day or type(index) is not int or not 0 <= index < len(day.get("items", [])):
            raise Problem(400, "请选择当天的站点。")
        item = day["items"][index]
        if not isinstance(item, dict) or item.get("meal") or item.get("icon") in ("food", "rail", "hotel"):
            return {"photo": None}
        from studio_media import lookup_photo
        return {"photo": lookup_photo(item)}

    def route(self, post):
        path = urlsplit(self.path).path
        try:
            if self.headers.get("Host") != self.server.authority:
                raise Problem(403, "工作台仅接受本机访问。")
            if not post and path in STATIC:
                file = STATIC[path]
                return self.send_bytes(200, file.read_bytes(), (mimetypes.guess_type(file.name)[0] or "application/octet-stream") + "; charset=utf-8")
            if not post and path == "/favicon.ico":
                return self.send_bytes(204, b"", "image/x-icon")
            if not path.startswith("/api/"):
                raise Problem(404, "没有此页面")
            origin = self.headers.get("Origin")
            if origin not in (None, "http://" + self.server.authority) or not secrets.compare_digest(
                    self.headers.get("X-Trip-Token", ""), self.server.token):
                raise Problem(403, "请用启动器打开此工作台，不能从其他网页访问它。")
            if post:
                if self.headers.get_content_type() != "application/json":
                    raise Problem(415, "仅接受 JSON")
                size = int(self.headers.get("Content-Length", 0))
                if not 1 <= size <= (1024 * 1024 if path == "/api/import" else 65536):
                    raise Problem(413, "请求为空或过大")
                body = json.loads(self.rfile.read(size))
                if not isinstance(body, dict):
                    raise Problem(400, "请求应是 JSON 对象")
                if path == "/api/photo":
                    data = self.photo(body)
                elif path == "/api/close":
                    if self.server.journey.lock.locked():
                        raise Problem(409, "正在处理请求，请稍后停止工作台。")
                    threading.Thread(target=self.server.shutdown, daemon=True).start()
                    data = {"closed": True}
                else:
                    data = self.server.journey.operate(path[5:], body)
            elif path == "/api/session":
                data = self.server.journey.snapshot()
            elif path == "/api/progress":
                data = self.server.journey.progress
            elif path == "/api/export":
                trip = self.server.journey.snapshot()["trip"]
                if not trip:
                    raise Problem(409, "请先确认一份行程。")
                return self.send_bytes(200, export_zip(trip), "application/zip", archive=True)
            else:
                raise Problem(404, "未知接口")
            status = 200
        except Problem as exc:
            status, data = exc.status, {"error": str(exc)}
        except (ValueError, OSError, RuntimeError, subprocess.SubprocessError, RecursionError) as exc:
            status, data = 422, {"error": str(exc)}
        self.send_bytes(status, json.dumps(data, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def do_POST(self):
        self.route(True)

    def do_GET(self):
        self.route(False)


@contextmanager
def project_lock(path):
    # OS releases this lock on process exit; no stale PID guessing.
    with path.open("a+b") as file:
        try:
            if os.name == "nt":
                import msvcrt
                file.seek(0)
                msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
        else:
            yield True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path, default=Path.home() / "TravelPlans" / "my-trip")
    parser.add_argument("--brief-stdin", action="store_true", help="seed a new conversation with relevant travel decisions only")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--no-open", action="store_true")
    parser.add_argument("--codex-bin", default=shutil.which("codex") or "codex")
    args = parser.parse_args()
    brief = sys.stdin.read(12000).strip() if args.brief_stdin else None
    project = args.project.expanduser().resolve()
    if project == ROOT or ROOT in project.parents:
        parser.error("旅程文件夹不能在 Skill 安装目录内。")
    meta = project / ".trip-studio"
    meta.mkdir(mode=0o700, exist_ok=True, parents=True)
    with project_lock(meta / "lock") as owner:
        if not owner:
            active = read(meta / "instance.json", {})
            if not active.get("url"):
                parser.error("同一旅程的工作台正在启动，请稍后再打开。")
            url = active["url"]
            if not url.startswith("http://127.0.0.1:"):
                parser.error("工作台地址无效。")
            if not args.no_open:
                webbrowser.open(url)
            print(url, flush=True)
            return
        with StudioHTTP(Journey(project, args.codex_bin, brief), args.port) as server:
            url = f"http://{server.authority}/web/studio.html#token={server.token}"
            instance = meta / "instance.json"
            write(instance, {"url": url})
            try:
                print(url, flush=True)
                if not args.no_open:
                    webbrowser.open(url)
                server.serve_forever()
            except KeyboardInterrupt:
                pass
            finally:
                instance.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
