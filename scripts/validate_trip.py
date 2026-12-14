#!/usr/bin/env python3
"""Validate the canonical JSON state used by plan-and-maintain-trips."""

from __future__ import annotations

import argparse
import json
import re
import sys
import math
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple

if __package__:
    from .booking_rules import INVENTORY_STATUSES, booking_for, has_source
else:
    from booking_rules import INVENTORY_STATUSES, booking_for, has_source


VOLATILE_STATUSES = INVENTORY_STATUSES | {"needs_recheck"}
BOOKING_STATUSES = VOLATILE_STATUSES | {"walk_in", "booked", "unknown"}
RIGIDITY_VALUES = {"hard", "soft", "optional"}
PLACEHOLDER_PATTERN = re.compile(r"(?:\bTBD\b|\bTODO\b|待定|待补|_{4,})", re.I)


class Findings:
    def __init__(self) -> None:
        self.errors: list[str] = []
        self.warnings: list[str] = []

    def error(self, message: str) -> None:
        self.errors.append(message)

    def warn(self, message: str) -> None:
        self.warnings.append(message)


def validate_buffer(record: dict, path: str, findings: Findings) -> None:
    if "arrival_buffer_minutes" in record:
        value = record["arrival_buffer_minutes"]
        if type(value) is not int or not 0 <= value <= 1440:
            findings.error(f"{path}.arrival_buffer_minutes must be an integer between 0 and 1440")


def parse_date(value: Any, path: str, findings: Findings) -> date | None:
    if not isinstance(value, str):
        findings.error(f"{path} must be an ISO date string")
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        findings.error(f"{path} must use YYYY-MM-DD: {value!r}")
        return None


def parse_datetime(value: Any, path: str, findings: Findings) -> datetime | None:
    if not isinstance(value, str):
        findings.error(f"{path} must be an ISO datetime string")
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        findings.error(f"{path} must be an ISO datetime: {value!r}")
        return None


def parse_clock(value: Any, path: str, findings: Findings) -> int | None:
    if not isinstance(value, str) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", value):
        findings.error(f"{path} must use HH:MM")
        return None
    return int(value[:2]) * 60 + int(value[3:])


class BookingWindow(NamedTuple):
    """Dates are inclusive. A timed slot belongs to its own day, not every day of a pass."""

    first: date | None
    last: date | None
    intended_date: date | None
    slot: int | None

    def check(self, day: date, start: int | None, end: int | None, path: str, findings: Findings) -> None:
        if self.first and self.last and not self.first <= day <= self.last:
            expected = self.first if self.first == self.last else f"{self.first}–{self.last}"
            findings.error(f"{path}：已订票日期为 {expected}，不能安排在 {day}")
        elif self.slot is not None and self.intended_date in (None, day):
            # Earlier arrival is fine when the visit still covers the actual entry time.
            if (start is not None and start > self.slot) or (end is not None and end <= self.slot):
                clock = f"{self.slot // 60:02d}:{self.slot % 60:02d}"
                findings.error(f"{path}：行程时段与已订票的 {clock} 入场时间冲突")


def require_list(data: dict[str, Any], key: str, findings: Findings) -> list[Any]:
    value = data.get(key)
    if not isinstance(value, list):
        findings.error(f"{key} must be a list")
        return []
    return value


def require_unique_ids(items: list[Any], group: str, findings: Findings) -> set[str]:
    seen: set[str] = set()
    for index, item in enumerate(items):
        if not isinstance(item, dict):
            findings.error(f"{group}[{index}] must be an object")
            continue
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id.strip():
            findings.error(f"{group}[{index}].id must be a non-empty string")
        elif item_id in seen:
            findings.error(f"duplicate {group} id: {item_id}")
        else:
            seen.add(item_id)
    return seen


def scan_placeholders(value: Any, path: str, findings: Findings) -> None:
    if isinstance(value, str) and PLACEHOLDER_PATTERN.search(value):
        findings.warn(f"unresolved placeholder at {path}: {value!r}")
    elif isinstance(value, list):
        for index, item in enumerate(value):
            scan_placeholders(item, f"{path}[{index}]", findings)
    elif isinstance(value, dict):
        for key, item in value.items():
            scan_placeholders(item, f"{path}.{key}", findings)


def validate(data: Any) -> tuple[Findings, dict[str, int]]:
    findings = Findings()
    counts = {"segments": 0, "anchors": 0, "bookings": 0, "days": 0}
    if not isinstance(data, dict):
        findings.error("top-level JSON value must be an object")
        return findings, counts

    if data.get("schema_version") != 1:
        findings.error("schema_version must be 1")

    trip = data.get("trip")
    if not isinstance(trip, dict):
        findings.error("trip must be an object")
        trip = {}

    start = parse_date(trip.get("start_date"), "trip.start_date", findings)
    end = parse_date(trip.get("end_date"), "trip.end_date", findings)
    if start and end and end < start:
        findings.error("trip.end_date must not precede trip.start_date")

    travelers = trip.get("travelers")
    if not isinstance(travelers, int) or isinstance(travelers, bool) or travelers < 1:
        findings.error("trip.travelers must be a positive integer")

    segments = require_list(data, "segments", findings)
    anchors = require_list(data, "anchors", findings)
    bookings = require_list(data, "bookings", findings)
    days = require_list(data, "days", findings)
    counts.update(
        segments=len(segments), anchors=len(anchors), bookings=len(bookings), days=len(days)
    )

    require_unique_ids(segments, "segments", findings)
    anchor_ids = require_unique_ids(anchors, "anchors", findings)
    booking_ids = require_unique_ids(bookings, "bookings", findings)
    anchors_by_id = {a["id"]: a for a in anchors if isinstance(a, dict) and isinstance(a.get("id"), str)}
    bookings_by_id = {b["id"]: b for b in bookings if isinstance(b, dict) and isinstance(b.get("id"), str)}

    segment_ranges: list[tuple[date, date, str]] = []
    for index, segment in enumerate(segments):
        if not isinstance(segment, dict):
            continue
        segment_start = parse_date(segment.get("start_date"), f"segments[{index}].start_date", findings)
        segment_end = parse_date(segment.get("end_date"), f"segments[{index}].end_date", findings)
        if not isinstance(segment.get("base"), str) or not segment["base"].strip():
            findings.error(f"segments[{index}].base must be a non-empty string")
        if segment_start and segment_end:
            if segment_end <= segment_start:
                findings.error(f"segments[{index}].end_date must be after start_date")
            else:
                actual_nights = (segment_end - segment_start).days
                if segment.get("nights") != actual_nights:
                    findings.error(
                        f"segments[{index}].nights is {segment.get('nights')!r}; expected {actual_nights}"
                    )
                segment_ranges.append((segment_start, segment_end, str(segment.get("id", index))))
            if start and segment_start < start:
                findings.error(f"segments[{index}] starts before the trip")
            if end and segment_end > end:
                findings.error(f"segments[{index}] ends after the trip end date")

    segment_ranges.sort()
    for previous, current in zip(segment_ranges, segment_ranges[1:]):
        if current[0] < previous[1]:
            findings.error(f"segments {previous[2]} and {current[2]} overlap")
        elif current[0] > previous[1]:
            findings.warn(f"gap between segments {previous[2]} and {current[2]}")

    windows: dict[str, BookingWindow] = {}
    for index, booking in enumerate(bookings):
        if not isinstance(booking, dict):
            continue
        validate_buffer(booking, f"bookings[{index}]", findings)
        status = booking.get("status")
        if not isinstance(status, str) or status not in BOOKING_STATUSES:
            findings.error(
                f"bookings[{index}].status must be one of {sorted(BOOKING_STATUSES)}"
            )
            continue
        if status == "unknown":
            findings.warn(f"bookings[{index}] still has temporary status 'unknown'")
        if status in VOLATILE_STATUSES:
            if not has_source(booking):
                findings.warn(f"bookings[{index}] needs an official source_url")
            checked_at = booking.get("checked_at")
            if checked_at is None:
                findings.warn(f"bookings[{index}] needs checked_at evidence")
            else:
                parse_datetime(checked_at, f"bookings[{index}].checked_at", findings)
        path = f"bookings[{index}]"
        intended = None
        if booking.get("intended_date") is not None:
            intended = parse_date(booking["intended_date"], f"{path}.intended_date", findings)
            if intended and start and end and not (start <= intended <= end):
                findings.error(f"{path}.intended_date lies outside the trip")
        if status == "booked" and isinstance(booking.get("id"), str):
            first = last = intended
            if booking.get("valid_from") is not None or booking.get("valid_until") is not None:
                if booking.get("valid_from") is not None:
                    first = parse_date(booking["valid_from"], f"{path}.valid_from", findings)
                last = parse_date(booking.get("valid_until"), f"{path}.valid_until", findings)
                if not first or not last or first > last:
                    findings.error(f"{path}：多日票需提供有效的起止日期（valid_from 或 intended_date 至 valid_until）")
                elif intended and not first <= intended <= last:
                    findings.error(f"{path}.intended_date lies outside the ticket's validity")
            slot = None
            if booking.get("intended_time") is not None:
                slot = parse_clock(booking["intended_time"], f"{path}.intended_time", findings)
            windows[booking["id"]] = BookingWindow(first, last, intended, slot)

    for index, anchor in enumerate(anchors):
        if not isinstance(anchor, dict):
            continue
        validate_buffer(anchor, f"anchors[{index}]", findings)
        rigidity = anchor.get("rigidity")
        if rigidity not in RIGIDITY_VALUES:
            findings.error(f"anchors[{index}].rigidity must be hard, soft, or optional")
        parsed = parse_date(anchor.get("date"), f"anchors[{index}].date", findings)
        if parsed and start and end and not (start <= parsed <= end):
            findings.error(f"anchors[{index}].date lies outside the trip")
        booking_id = anchor.get("booking_id")
        if booking_id is not None and (not isinstance(booking_id, str) or booking_id not in booking_ids):
            findings.error(f"anchors[{index}].booking_id references missing booking {booking_id!r}")
        elif parsed and booking_id in windows:
            clock = parse_clock(anchor["time"], f"anchors[{index}].time", findings) if anchor.get("time") else None
            windows[booking_id].check(parsed, clock, None, f"anchors[{index}] · {booking_id}", findings)

    day_dates: dict[date, int] = {}
    for index, day_item in enumerate(days):
        if not isinstance(day_item, dict):
            findings.error(f"days[{index}] must be an object")
            continue
        parsed = parse_date(day_item.get("date"), f"days[{index}].date", findings)
        if not parsed:
            continue
        if parsed in day_dates:
            findings.error(f"duplicate day date {parsed.isoformat()}")
        day_dates[parsed] = index
        if start and end and not (start <= parsed <= end):
            findings.error(f"days[{index}].date lies outside the trip")
        anchor_refs = day_item.get("anchor_ids", [])
        if not isinstance(anchor_refs, list):
            findings.error(f"days[{index}].anchor_ids must be a list")
        else:
            for anchor_id in anchor_refs:
                if not isinstance(anchor_id, str) or anchor_id not in anchor_ids:
                    findings.error(f"days[{index}] references missing anchor {anchor_id!r}")
                elif anchors_by_id[anchor_id].get("date") != day_item.get("date"):
                    findings.error(f"days[{index}] references an anchor on another date: {anchor_id}")
        items = day_item.get("items", [])
        if not isinstance(items, list):
            findings.error(f"days[{index}].items must be a list")
            continue
        item_ids: set[str] = set()
        for item_index, item in enumerate(items):
            if isinstance(item, str):
                continue
            path = f"days[{index}].items[{item_index}]"
            if not isinstance(item, dict) or not isinstance(item.get("name"), str) or not item["name"].strip():
                findings.error(f"{path} must be text or an object with a name")
                continue
            validate_buffer(item, path, findings)
            item_id = item.get("id")
            if item_id is not None:
                if not isinstance(item_id, str) or not item_id.strip() or item_id in item_ids:
                    findings.error(f"{path}.id must be a unique non-empty string within the day")
                else:
                    item_ids.add(item_id)
            item_start = item_end = None
            if "start" in item or "end" in item:
                item_start = parse_clock(item.get("start"), f"{path}.start", findings)
                item_end = parse_clock(item.get("end"), f"{path}.end", findings)
                if item_start is not None and item_end is not None and item_end <= item_start:
                    findings.error(f"{path}.end must follow start on the same date")
            if ("lat" in item) != ("lon" in item):
                findings.error(f"{path} needs both lat and lon")
            elif "lat" in item:
                for key, low, high in (("lat", -90, 90), ("lon", -180, 180)):
                    value = item[key]
                    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value) or not low <= value <= high:
                        findings.error(f"{path}.{key} is not a valid WGS84 coordinate")
            anchor_id, booking_id = item.get("anchor_id"), item.get("booking_id")
            if anchor_id is not None and (not isinstance(anchor_id, str) or anchor_id not in anchor_ids):
                findings.error(f"{path}.anchor_id references a missing anchor")
                continue
            if booking_id is not None and (not isinstance(booking_id, str) or booking_id not in booking_ids):
                findings.error(f"{path}.booking_id references a missing booking")
                continue
            anchor = anchors_by_id.get(anchor_id, {})
            if anchor and anchor.get("date") != day_item.get("date"):
                findings.error(f"{path}.anchor_id points to an anchor on another date")
            if booking_id and anchor.get("booking_id") and booking_id != anchor["booking_id"]:
                findings.error(f"{path}.booking_id conflicts with the linked anchor's booking")
                continue
            booking = booking_for(item, anchors_by_id, bookings_by_id)
            window = windows.get(booking.get("id"))
            if window:
                window.check(parsed, item_start, item_end, f"{path} · {item['name']}", findings)
            if anchor.get("rigidity") == "hard" and anchor.get("time") and item.get("start") != anchor["time"]:
                arrival = (window and window.slot is not None and window.intended_date in (None, parsed)
                           and anchor["time"] == booking.get("intended_time")
                           and item_start is not None and item_end is not None and item_start <= window.slot < item_end)
                if not arrival:
                    findings.error(f"{path}.start differs from its hard anchor time")

    restaurants = data.get("restaurants", [])
    if not isinstance(restaurants, list):
        findings.error("restaurants must be a list when present")
    else:
        require_unique_ids(restaurants, "restaurants", findings)
        for index, restaurant in enumerate(restaurants):
            if not isinstance(restaurant, dict):
                continue
            for key, low, high in (("lat", -90, 90), ("lon", -180, 180)):
                value = restaurant.get(key)
                if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value) or not low <= value <= high:
                    findings.error(f"restaurants[{index}].{key} is not a valid WGS84 coordinate")

    if start and end:
        expected_dates = {start + timedelta(days=offset) for offset in range((end - start).days + 1)}
        for missing in sorted(expected_dates - set(day_dates)):
            findings.error(f"missing day entry for {missing.isoformat()}")

    scan_placeholders(data, "$", findings)
    return findings, counts


def validate_for_delivery(data: Any) -> None:
    findings, _ = validate(data)
    if findings.errors:
        raise ValueError("行程尚不能导出：" + "；".join(findings.errors[:3]))


def load_json(path: str) -> Any:
    if path == "-":
        return json.load(sys.stdin)
    with Path(path).open(encoding="utf-8") as handle:
        return json.load(handle)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", help="trip JSON path, or - for stdin")
    parser.add_argument("--strict", action="store_true", help="treat warnings as failures")
    parser.add_argument("--json", action="store_true", dest="json_output", help="emit JSON")
    args = parser.parse_args()

    try:
        data = load_json(args.path)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"ERROR: cannot read valid JSON: {exc}", file=sys.stderr)
        return 2

    findings, counts = validate(data)
    failed = bool(findings.errors or (args.strict and findings.warnings))

    if args.json_output:
        print(
            json.dumps(
                {
                    "ok": not failed,
                    "strict": args.strict,
                    "counts": counts,
                    "errors": findings.errors,
                    "warnings": findings.warnings,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
    else:
        for message in findings.errors:
            print(f"ERROR: {message}")
        for message in findings.warnings:
            print(f"WARNING: {message}")
        status = "PASS" if not failed else "FAIL"
        print(
            f"{status}: {counts['days']} days, {counts['segments']} segments, "
            f"{counts['anchors']} anchors, {counts['bookings']} bookings; "
            f"{len(findings.errors)} errors, {len(findings.warnings)} warnings"
        )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
