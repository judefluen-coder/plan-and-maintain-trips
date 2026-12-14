"""Offline stop changes: create a draft, never mutate the prior revision."""

import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bridge"))
from studio_edits import edit_stop
from validate_trip import validate


class StudioEditTests(unittest.TestCase):
    def setUp(self):
        self.trip = json.loads((ROOT / "assets/kyoto.example.json").read_text(encoding="utf8"))
        self.first, self.second = self.trip["days"][:2]
        self.items = self.first["items"]

    def edit(self, op="move", index=1, **kwargs):
        source = copy.deepcopy(self.trip)
        try:
            draft, summary = edit_stop(self.trip, dict(op=op, date=self.first["date"], index=index, **kwargs))
        finally:
            self.assertEqual(self.trip, source)
        self.assertFalse(validate(draft)[0].errors)
        self.assertIn("尚未保存", summary)
        return draft

    def test_same_day_destination_is_the_final_position(self):
        draft = self.edit(target_index=3)
        result = draft["days"][0]["items"]
        self.assertEqual([i["id"] for i in result], [self.items[i]["id"] for i in (0, 2, 3, 1)])
        self.assertEqual(result[0], self.items[0])
        self.assertEqual((result[-1]["start"], result[-1]["end"]), ("14:30", "15:00"))
        self.assertEqual(result[-1]["lat"], self.items[1]["lat"])
        self.assertNotIn("mode_from_previous", result[1])
        self.assertEqual(result[2], self.items[3])
        self.assertEqual(draft["days"][1:], self.trip["days"][1:])

    def test_between_days_keeps_the_other_days_and_reservations(self):
        draft = self.edit(index=3, target_date=self.second["date"], target_index=4, start="14:25")
        day1, day2 = draft["days"][:2]
        self.assertEqual(day1["items"], self.items[:3])
        self.assertNotIn("first_cut", day1)
        self.assertNotIn("八坂神社", day1["weather_fallback"])
        self.assertEqual(day2["items"][-1]["id"], "yasaka")
        self.assertEqual(day2["items"][-1]["end"], "15:00")
        self.assertNotIn("estimated_walk_km", day1)
        self.assertNotIn("estimated_walk_km", day2)
        self.assertEqual(draft["days"][2:], self.trip["days"][2:])
        for group in ("anchors", "bookings", "planning_checklist"):
            self.assertEqual(draft[group], self.trip[group])

    def test_delete_clears_dependent_fields_only(self):
        self.first["first_cut_id"] = "yasaka"
        self.first["guide"]["links"].append({"label": "八坂神社 · 地图"})
        draft = self.edit("delete", 3)
        day = draft["days"][0]
        self.assertEqual(day["items"], self.items[:3])
        self.assertNotIn("first_cut_id", day)
        self.assertEqual(day["guide"]["links"], self.first["guide"]["links"][:1])
        self.assertEqual(day["guide"]["food"], self.first["guide"]["food"])

    def test_replacement_does_not_keep_the_old_place_or_media(self):
        self.items[1].update(address="旧地址", source_url="https://example.com/", media="old")
        self.second["items"][1]["id"] = "replacement-1"
        day = self.edit("replace", name="  咖啡小店  ")["days"][0]
        self.assertEqual(day["items"][1], {"id": "replacement-2", "name": "咖啡小店",
                                             "start": "11:20", "end": "11:50", "rigidity": "soft"})
        self.assertNotIn("三年坂", day["primary_outcome"])

    def test_protect_fixed_and_both_direct_and_indirect_links(self):
        for protection in ({"rigidity": "hard"}, {"anchor_id": "kiyomizu-morning"},
                           {"booking_id": "kiyomizu-visit"}):
            for op in ("delete", "replace", "move"):
                self.items[1] = {"name": "保留", **protection}
                with self.subTest(protection=protection, op=op), self.assertRaisesRegex(ValueError, "预约"):
                    self.edit(op, name="换一家", target_index=0)
        self.items[1] = {"name": "保留", "id": "fixed"}
        self.trip["planning_checklist"].append({"item_id": "fixed", "date": self.first["date"]})
        with self.assertRaisesRegex(ValueError, "清单"):
            self.edit("delete")

    def test_time_conflicts_and_arrival_buffers_are_not_silently_overridden(self):
        self.trip["bookings"][0].update(status="booked", arrival_buffer_minutes=20)
        with self.assertRaisesRegex(ValueError, "预留"):
            self.edit(target_index=0, start="08:50")
        day = self.edit(target_index=0, start="08:40")["days"][0]
        self.assertEqual(day["items"][0]["end"], "09:10")
        self.assertEqual(day["items"][1], self.items[0])
        with self.assertRaisesRegex(ValueError, "放不下"):
            self.edit(index=3, target_index=1)
        with self.assertRaisesRegex(ValueError, "冲突"):
            self.edit(target_index=3, start="23:45")

    def test_retiming_without_reordering_preserves_existing_transfers(self):
        day = self.edit(target_index=1, start="11:15")["days"][0]
        expected = copy.deepcopy(self.items)
        expected[1].update(start="11:15", end="11:45")
        self.assertEqual(day["items"], expected)

    def test_fixed_times_without_timeline_entries_are_still_protected(self):
        self.trip["anchors"].append({"id": "solo", "date": self.first["date"], "rigidity": "hard",
                                    "time": "15:00", "duration_minutes": 60})
        with self.assertRaisesRegex(ValueError, "15:00"):
            self.edit(target_index=3, start="15:15")
        self.trip["bookings"].append({"id": "booked", "intended_date": self.first["date"],
                                     "intended_time": "17:00", "status": "booked"})
        with self.assertRaisesRegex(ValueError, "17:00"):
            self.edit(target_index=3, start="16:50")
        self.trip["exclusions"] = ["咖啡馆：不再考虑"]
        with self.assertRaisesRegex(ValueError, "排除项"):
            self.edit("replace", name="咖啡馆")

    def test_invalid_requests_and_cross_city_moves(self):
        for args in (dict(index=True), dict(index=-1), dict(target_index=4), dict(target_index=False),
                     dict(target_date="2100-01-01", target_index=0), dict(target_index=3, start="8:00"),
                     dict(target_index=1), dict(op="replace", name=" "), dict(op="replace", name="三年坂"),
                     dict(op="other")):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.edit(**args)
        self.second["items"][1]["id"] = self.items[1]["id"]
        with self.assertRaisesRegex(ValueError, "编号"):
            self.edit(target_date=self.second["date"], target_index=0)
        self.second["base"] = "大阪"
        with self.assertRaisesRegex(ValueError, "住宿地"):
            self.edit(target_date=self.second["date"], target_index=0)

    def test_text_only_days_do_not_gain_made_up_times_or_lose_their_last_stop(self):
        self.first["items"] = ["公园", "街巷"]
        self.assertEqual(self.edit(target_index=0)["days"][0]["items"], ["街巷", "公园"])
        self.first["items"].pop()
        with self.assertRaisesRegex(ValueError, "至少"):
            self.edit("delete", index=0)
        with self.assertRaisesRegex(ValueError, "至少"):
            self.edit(index=0, target_date=self.second["date"], target_index=0)
