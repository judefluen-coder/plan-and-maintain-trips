"""Shared reservation rules for itinerary validation, editing and delivery."""

from __future__ import annotations

from datetime import datetime
from urllib.parse import urlsplit


INVENTORY_STATUSES = {"bookable", "not_released", "date_not_in_system", "sold_out", "same_day"}


def booking_for(item: dict, anchors_by_id: dict, bookings_by_id: dict) -> dict:
    """Resolve both direct and indirect references; an unlinked item has no ticket."""
    anchor = anchors_by_id.get(item.get("anchor_id"), {})
    booking_id = item.get("booking_id") or anchor.get("booking_id")
    return bookings_by_id.get(booking_id, {}) if isinstance(booking_id, str) else {}


def is_fixed(item: dict, anchors_by_id: dict, bookings_by_id: dict) -> bool:
    anchor = anchors_by_id.get(item.get("anchor_id"), {})
    return (item.get("rigidity") == "hard" or anchor.get("rigidity") == "hard"
            or booking_for(item, anchors_by_id, bookings_by_id).get("status") == "booked")


def ticket_time_on(booking: dict, day_date: str) -> str | None:
    """A multi-day pass may have a timed entry on just its first visit."""
    if booking.get("status") == "booked" and booking.get("intended_date") in (None, day_date):
        return booking.get("intended_time")
    return None


def visit_time_warnings(trip):
    """A planning target can differ from a visit. Keep both visible for review."""
    anchors = {a["id"]: a for a in trip.get("anchors", [])}
    bookings = {b["id"]: b for b in trip.get("bookings", [])}
    for day in trip["days"]:
        for stop in day.get("items", []):
            if not isinstance(stop, dict) or not stop.get("start"):
                continue
            ticket = booking_for(stop, anchors, bookings)
            planned = ticket.get("intended_time")
            if planned and ticket.get("intended_date") == day["date"] and planned != stop["start"]:
                yield f"{day['date']}「{stop['name']}」行程 {stop['start']} 与预约清单 {planned} 不同，请核对。"


def has_source(booking: dict) -> bool:
    url = booking.get("source_url")
    if not isinstance(url, str) or any(c.isspace() for c in url):
        return False
    try:
        parsed = urlsplit(url)
        return (parsed.scheme in {"http", "https"} and bool(parsed.hostname)
                and parsed.username is None and parsed.password is None)
    except ValueError:
        return False


def delivery_status(booking: dict) -> str:
    """A draft inventory claim without evidence is not a verified travel fact."""
    status = booking.get("status")
    if not status or status == "unknown":
        return "needs_recheck"
    if status in INVENTORY_STATUSES:
        checked = booking.get("checked_at")
        if not has_source(booking) or not isinstance(checked, str):
            return "needs_recheck"
        try:
            datetime.fromisoformat(checked.replace("Z", "+00:00"))
        except ValueError:
            return "needs_recheck"
    return status
