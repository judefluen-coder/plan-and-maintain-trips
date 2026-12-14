"""A reservation keeps the same meaning during editing, replanning and export."""

import json
import unittest
from pathlib import Path

from scripts.booking_rules import delivery_status, ticket_time_on
from scripts.replan_day import propose
from scripts.validate_trip import validate, validate_for_delivery


class BookingTests(unittest.TestCase):
    def setUp(self):
        example = Path(__file__).resolve().parents[1] / "assets" / "trip.example.json"
        self.trip = json.loads(example.read_text(encoding="utf-8"))
        self.booking = self.trip["bookings"][0]
        self.booking["status"] = "booked"
        self.event = self.trip["days"][1]["items"][0]

    def test_wrong_day_ticket_is_rejected_even_inside_trip(self):
        self.trip["bookings"][1].update(status="booked", intended_date="2030-05-03")
        with self.assertRaisesRegex(ValueError, "2030-05-03"):
            validate_for_delivery(self.trip)

    def test_invalid_early_arrival_is_never_silently_ignored(self):
        for record in (self.booking, self.event, self.trip["anchors"][0]):
            for value in (True, -1, "20", 3.5, 1441):
                record["arrival_buffer_minutes"] = value
                self.assertTrue(any("arrival_buffer_minutes" in msg for msg in validate(self.trip)[0].errors))
            record["arrival_buffer_minutes"] = 20
        self.assertFalse(validate(self.trip)[0].errors)

    def test_conflicting_ticket_references_do_not_hide_the_real_reservation(self):
        self.event["booking_id"] = "market-lunch"
        with self.assertRaisesRegex(ValueError, "conflicts"):
            validate_for_delivery(self.trip)

    def test_timed_entry_can_include_early_arrival_but_must_cover_the_slot(self):
        self.event["start"] = "09:30"
        validate_for_delivery(self.trip)
        self.event["end"] = "10:00"
        with self.assertRaisesRegex(ValueError, "10:00"):
            validate_for_delivery(self.trip)
        self.event.update(start="10:15", end="11:15")
        with self.assertRaisesRegex(ValueError, "10:00"):
            validate_for_delivery(self.trip)

    def test_explicit_pass_range_and_activation_time(self):
        self.booking["valid_until"] = "2030-05-04"
        self.trip["days"][3]["items"][0].update(booking_id=self.booking["id"], start="12:00", end="13:00")
        self.assertFalse(validate(self.trip)[0].errors)
        self.assertEqual(ticket_time_on(self.booking, "2030-05-02"), "10:00")
        self.assertIsNone(ticket_time_on(self.booking, "2030-05-04"))
        self.booking["valid_until"] = "2030-05-03"
        with self.assertRaisesRegex(ValueError, "2030-05-04"):
            validate_for_delivery(self.trip)
        self.booking.update(valid_from="2030-05-03", valid_until="2030-05-01")
        with self.assertRaisesRegex(ValueError, "valid_until"):
            validate_for_delivery(self.trip)

    def test_soft_indirect_booking_survives_rain_and_delay(self):
        self.trip["anchors"][0]["rigidity"] = "soft"
        self.event.pop("booking_id")
        self.event.update(rigidity="optional", weather_sensitive=True)
        result = propose(self.trip, "2030-05-02", 60, None, True)
        self.assertTrue(result["plan"][0]["hard"])
        self.assertEqual(result["plan"][0]["start"], "10:00")
        self.assertTrue(any("fixed" in w for w in result["warnings"]))
        closed = propose(self.trip, "2030-05-02", 0, self.booking["id"], False)
        self.assertTrue(closed["removed"][0]["hard"])
        self.assertTrue(any("refund" in w for w in closed["warnings"]))

    def test_missing_evidence_is_not_a_verified_inventory_claim(self):
        for status in ("sold_out", "bookable", "same_day", "not_released", "date_not_in_system"):
            with self.subTest(status=status):
                verified = dict(status=status, source_url="https://example.com", checked_at="2030-01-01T12:00:00Z")
                self.assertEqual(delivery_status(verified), status)
                for broken in ({"source_url": "https://"}, {"source_url": None}, {"checked_at": None},
                               {"checked_at": "not-a-date"}):
                    self.assertEqual(delivery_status({**verified, **broken}), "needs_recheck")
        self.assertEqual(delivery_status({"status": "booked"}), "booked")
        self.assertEqual(delivery_status({"status": "unknown"}), "needs_recheck")
