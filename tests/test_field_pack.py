"""Behavioral checks for derived trip artifacts and disruption advice."""

import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

from scripts.export_field_pack import calendar, kml, load, page
from scripts.render_field_cards import render_card, render_markdown
from scripts.replan_day import propose
from scripts.render_route_map import route_from_trip
from scripts.suggest_food import candidates
from scripts.validate_trip import validate


EXAMPLE = Path(__file__).resolve().parents[1] / "assets" / "trip.example.json"


class FieldPackTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data, cls.days, cls.zone = load(EXAMPLE)

    def test_calendar_converts_local_time_and_protects_anchor(self):
        output = calendar(self.data, self.days, self.zone)
        self.assertIn("DTSTART:20300502T090000Z", output)
        self.assertIn("TRIGGER:-PT60M", output)
        self.assertEqual(output.count("BEGIN:VEVENT"), 9)

    def test_calendar_ids_preserve_unicode_and_distinguish_index_fallback(self):
        data = copy.deepcopy(self.data)
        day = data["days"][1]
        day["items"][0]["id"] = "午餐"
        day["items"][1]["id"] = "晚餐"
        day["items"][2].pop("id")
        day["items"].append({"id": "2", "name": "Night walk", "start": "21:00", "end": "21:20"})

        def uids():
            text = calendar(data, [day], self.zone).replace("\r\n ", "")
            return [line for line in text.splitlines() if line.startswith("UID:")]

        data["trip"]["id"] = "巴黎"
        first = uids()
        self.assertEqual(len(set(first)), 4)
        day["items"][0]["name"] = "Lunch"
        self.assertEqual(first, uids())
        data["trip"]["id"] = "伦敦"
        self.assertTrue(set(first).isdisjoint(uids()))

    def test_pass_reservation_time_applies_only_to_its_own_date(self):
        data = copy.deepcopy(self.data)
        data["bookings"][0].update(status="booked", valid_until="2030-05-03")
        day = data["days"][2]
        day["items"][2]["booking_id"] = "gallery-ticket"
        self.assertEqual(validate(data)[0].errors, [])
        card = render_card(data, day, 2)
        self.assertIn("Reservation: booked", card)
        self.assertNotIn("reservation 10:00", card)
        ics = calendar(data, [day], self.zone)
        self.assertIn("Booking status: booked", ics)
        self.assertNotIn("Reservation time:", ics)

    def test_cli_rejects_conflicting_ticket_before_writing_any_artifacts(self):
        data = copy.deepcopy(self.data)
        data["bookings"][1].update(status="booked", intended_date="2030-05-04")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "trip.json"
            output = Path(folder) / "output"
            path.write_text(json.dumps(data), encoding="utf-8")
            for script in ("export_field_pack.py", "render_field_cards.py"):
                result = subprocess.run([sys.executable, "-B", EXAMPLE.parents[1] / "scripts" / script, path, output],
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode, 2)
                self.assertIn("行程尚不能导出", result.stderr)
                self.assertFalse(output.exists())

    def test_kml_contains_ordered_points(self):
        root = ET.fromstring(kml(self.data, self.days))
        namespace = {"k": "http://www.opengis.net/kml/2.2"}
        self.assertEqual(len(root.findall(".//k:Point", namespace)), 12)
        self.assertEqual(len(root.findall(".//k:LineString", namespace)), 5)

    def test_svg_route_uses_canonical_trip_items(self):
        route = route_from_trip(str(EXAMPLE), None, None)
        self.assertEqual([day["date"] for day in route["days"]], [f"2030-05-{day:02d}" for day in range(1, 6)])
        self.assertEqual(route["days"][1]["stops"][0]["name"], self.days[1]["items"][0]["name"])
        self.assertEqual([len(day["stops"]) for day in route["days"][3:]], [3, 2])

    def test_offline_page_embeds_all_days_without_remote_assets(self):
        output = page(self.data, self.days)
        self.assertIn('type="application/json"', output)
        self.assertIn("2030-05-05", output)
        self.assertNotIn("<script src=", output)
        self.assertNotIn("@import", output)

    def test_field_cards_keep_booking_state_and_unknown_times_honest(self):
        card = render_card(self.data, self.days[1], 1)
        root = ET.fromstring(card)
        self.assertEqual(root.attrib["width"], "1080")
        self.assertIn("Reservation: bookable", card)
        self.assertIn("Garden recovery break", card)
        self.assertIn("OPEN MAP", card)
        untimed = render_card(self.data, self.days[3], 3)
        self.assertIn("Time not specified", untimed)
        self.assertIn("No fixed booking recorded", untimed)
        self.assertEqual(render_markdown(self.data).count("## Day "), 5)

    def test_unlinked_hard_anchor_is_not_an_invented_booking(self):
        data = copy.deepcopy(self.data)
        day = data["days"][0]
        data["anchors"].append({"id": "meeting", "date": day["date"], "name": "Meet a friend",
                                "time": "18:00", "rigidity": "hard"})
        card = render_card(data, day, 0)
        self.assertIn("18:00 Meet a friend", card)
        self.assertIn("Reservation: not confirmed", card)
        self.assertNotIn("Reservation: booked", card)

    def test_example_first_cuts_are_scheduled_items(self):
        for day in self.days:
            names = [item["name"] if isinstance(item, dict) else item for item in day["items"]]
            self.assertIn(day["first_cut"], names)

    def test_replan_warns_on_fixed_booking_without_mutation(self):
        original = copy.deepcopy(self.data)
        result = propose(self.data, "2030-05-02", 45, None, True)
        self.assertEqual(self.data, original)
        self.assertEqual(result["plan"][0]["start"], "10:00")
        self.assertTrue(any("fixed" in warning for warning in result["warnings"]))
        self.assertTrue(any(item["name"] == "Garden recovery break" for item in result["removed"]))

    def test_food_is_near_route_but_not_claimed_open(self):
        found, cautions = candidates(self.data, "2030-05-01", "lunch", 1.5)
        self.assertEqual(len(found), 1)
        self.assertLess(found[0]["distance_km"], 0.1)
        self.assertEqual(cautions, [])

    def test_structured_items_reject_bad_coordinate_and_time(self):
        bad = copy.deepcopy(self.data)
        bad["days"][0]["items"][1]["lat"] = 999
        bad["days"][0]["items"][1]["end"] = "09:00"
        findings, _ = validate(bad)
        self.assertTrue(any("coordinate" in error for error in findings.errors))
        self.assertTrue(any("end must follow" in error for error in findings.errors))

    def test_text_only_trip_stays_valid_but_cannot_export_empty_map(self):
        legacy = copy.deepcopy(self.data)
        for day in legacy["days"]:
            day["items"] = [item["name"] if isinstance(item, dict) else item for item in day["items"]]
        findings, _ = validate(legacy)
        self.assertEqual(findings.errors, [])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "trip.json"
            path.write_text(json.dumps(legacy), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "geocoded"):
                load(path)


if __name__ == "__main__":
    unittest.main()
