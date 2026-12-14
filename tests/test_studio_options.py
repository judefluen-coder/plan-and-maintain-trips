"""No model, network or disk writes are needed for option generation checks."""

import copy
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bridge"))
import studio_options as options


class StudioOptionTests(unittest.TestCase):
    def setUp(self):
        self.trip = json.loads((ROOT / "assets/trip.example.json").read_text(encoding="utf8"))
        self.date = self.trip["days"][1]["date"]
        model = patch.object(options.studio_model, "run_turn")
        self.addCleanup(model.stop)
        self.turn = model.start()

    def build(self, candidate, date=None, style="relaxed", **kwargs):
        self.turn.return_value = {"reply": "比较草案", "trip": candidate}
        return options.build_option("test-cli", self.trip, [], date, style, "保留午餐", **kwargs)

    def test_focused_option_uses_one_turn_and_leaves_original_untouched(self):
        baseline = copy.deepcopy(self.trip)
        day = copy.deepcopy(self.trip["days"][1])
        day["items"].pop(1)
        proposal = options.studio_model.unpack({
            "kind": "revise", "reply": "比较草案",
            "payload_json": json.dumps({"replace_days": [day]}),
        }, self.trip, canvas=True)
        events = []
        candidate, summary = self.build(proposal["trip"], self.date, progress=events.append)
        self.assertEqual(self.trip, baseline)
        self.assertEqual(candidate["days"][1], day)
        self.assertEqual(summary, "比较草案")
        self.turn.assert_called_once()
        self.assertEqual(self.turn.call_args.args[4], self.date)
        prompt = self.turn.call_args.args[3]
        self.assertIn("保留午餐", prompt)
        self.assertIn("少走少赶", prompt)
        self.assertEqual(self.turn.call_args.kwargs["progress"], events.append)
        self.assertTrue(self.turn.call_args.kwargs["canvas"])
        self.assertEqual(len(events), 2)

    def test_full_trip_allows_two_days_but_focus_rejects_the_second_change(self):
        alt = copy.deepcopy(self.trip)
        alt["days"][1]["items"][1]["start"] = "12:15"
        alt["days"][2]["items"].append("码头散步")
        self.assertEqual(self.build(alt, "", "compact")[0], alt)
        self.assertIn("充实探索", self.turn.call_args.args[3])
        self.assertIsNone(self.turn.call_args.args[4])
        with self.assertRaisesRegex(ValueError, "未选中"):
            self.build(alt, self.date)

    def test_invalid_requests_never_spend_a_turn(self):
        for overrides in ({"style": "unknown"}, {"style": []}, {"date": "2035-01-02"},
                          {"context": None}, {"message": "x" * 4001}, {"message": []}):
            args = dict(context=self.trip, date=None, style="compact", message="")
            with self.subTest(fields=overrides.keys()), self.assertRaises(ValueError):
                options.build_option("test-cli", history=[], **{**args, **overrides})
        self.turn.assert_not_called()

    def test_rejects_clarification_cosmetic_and_out_of_scope_changes(self):
        with self.assertRaisesRegex(ValueError, "未生成备选"):
            self.build(None)
        with self.assertRaisesRegex(ValueError, "没有找到不同"):
            self.build(self.trip)
        for mutate in (
            lambda t: t["days"][1].update(title="标题变了"),
            lambda t: t["days"][0]["items"][0].update(id="new-id", note="新备注"),
            lambda t: t["days"].pop(),
            lambda t: t["days"].reverse(),
            lambda t: t["days"][0].update(items=None),
            lambda t: t["days"][0].update(base="另一个城市"),
            lambda t: t["trip"].update(end_date="2030-05-08"),
            lambda t: t["bookings"][0].update(status="booked"),
            lambda t: t["days"][1].update(anchor_ids=[]),
            lambda t: t["days"][1]["items"].pop(0),
            lambda t: t["days"][1]["items"][0].update(start="10:30"),
        ):
            alt = copy.deepcopy(self.trip)
            mutate(alt)
            with self.subTest(mutate=mutate), self.assertRaises(ValueError):
                self.build(alt)

    def test_direct_and_indirect_booked_items_stay_protected(self):
        self.trip["bookings"][0]["status"] = "booked"
        self.trip["anchors"][0]["rigidity"] = "soft"
        item = self.trip["days"][1]["items"][0]
        item.pop("rigidity")
        for linkage in ("booking_id", "anchor_id"):
            other = "anchor_id" if linkage == "booking_id" else "booking_id"
            value = item.pop(other)
            alt = copy.deepcopy(self.trip)
            alt["days"][1]["items"][0]["start"] = "10:15"
            with self.subTest(linkage=linkage), self.assertRaisesRegex(ValueError, "已订活动"):
                self.build(alt, self.date)
            item[other] = value

    def test_stats_do_not_join_days_or_jump_over_unknown_points(self):
        data = {"days": [
            {"date": "2030-01-01", "items": [
                {"start": "09:00", "end": "11:00", "lat": 0, "lon": 0},
                {"start": "09:30", "end": "09:45", "lat": 0, "lon": 1},
                {"start": "10:00", "end": "11:00"},
                {"start": "11:00", "end": "12:00", "lat": 0, "lon": 2},
                "未定位的午餐",
                {"time_text": "约13点", "lat": 0, "lon": 3},
            ]},
            {"date": "2030-01-02", "items": [{"lat": 0, "lon": 4}, "自由活动"]},
        ]}
        self.assertEqual(options.summarize_option(data), {
            "stop_count": 8, "scheduled_minutes": 255, "untimed_count": 4,
            "overlap_count": 2, "distance_km": 111.19, "known_legs": 1, "total_legs": 6,
        })
        second = options.summarize_option(data, "2030-01-02")
        self.assertEqual(second["stop_count"], 2)
        self.assertEqual(second["known_legs"], 0)
        self.assertIsNone(second["distance_km"])
        self.assertEqual(second["overlap_count"], 0)
        self.turn.assert_not_called()
