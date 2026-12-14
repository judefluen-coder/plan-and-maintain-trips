"""Integration tests for transient route previews, adoption and per-request consent."""

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bridge"))
import studio
import studio_model
import studio_routes


class StudioDecisionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.journey = studio.Journey(Path(tmp.name) / "project", "test-cli")
        self.trip = json.loads((ROOT / "assets/trip.example.json").read_text(encoding="utf8"))
        self.first, self.second, self.third = [d["date"] for d in self.trip["days"][:3]]
        studio.write(self.journey.file, self.trip)
        self.stub(studio, "feishu_available", return_value=False)
        self.model = self.stub(studio_model, "run_turn")
        self.network = self.stub(studio_routes, "_request", side_effect=AssertionError("no route consent"))

    def stub(self, target, name, **kwargs):
        replacement = patch.object(target, name, **kwargs)
        self.addCleanup(replacement.stop)
        return replacement.start()

    def call(self, action, **fields):
        return self.journey.operate(action, {"version": self.journey.snapshot()["version"], **fields})

    def rejects(self, status, action, **fields):
        with self.assertRaises(studio.Problem) as caught:
            self.call(action, **fields)
        self.assertEqual(caught.exception.status, status)

    def compare(self, date=None, style="relaxed"):
        snapshot = self.journey.snapshot()
        alt = copy.deepcopy((snapshot["pending"] or snapshot)["trip"])
        if not date or date == self.first:
            alt["days"][0]["items"][1]["end"] = "11:30"
        if not date or date == self.second:
            alt["days"][1]["items"][1]["start"] = "12:45"
        self.model.return_value = {"trip": alt, "reply": "留出休息时间"}
        return self.call("compare", date=date, style=style, request_id="compare-test")

    def test_compare_preserves_pending_and_partial_adoption_keeps_every_other_day(self):
        before = self.call("edit", date=self.third, index=0, fields={"note": "带伞"})
        working = before["pending"]["trip"]
        option = self.compare()
        self.assertEqual(self.model.call_args.args[1], working)
        self.assertEqual(self.journey.progress["id"], "compare-test")
        self.assertEqual(self.journey.snapshot(), before)
        self.assertEqual(option["version"], before["version"])
        self.assertEqual(option["before"]["scheduled_minutes"] - option["after"]["scheduled_minutes"], 30)
        self.rejects(400, "adopt", option_id=option["id"], date=self.third)
        result = self.call("adopt", option_id=option["id"], date=self.second,
                           trip={"days": []}, confirm_protected=True)
        expected = copy.deepcopy(working)
        expected["days"][1] = option["trip"]["days"][1]
        self.assertEqual(result["pending"]["trip"], expected)
        self.assertEqual(result["trip"], self.trip)
        self.assertNotEqual(result["pending"]["id"], before["pending"]["id"])
        self.rejects(409, "apply", id=before["pending"]["id"])
        self.rejects(409, "adopt", option_id=option["id"])
        self.assertEqual(self.call("apply", id=result["pending"]["id"])["trip"], expected)
        self.model.assert_called_once()
        self.network.assert_not_called()

    def test_scope_preview_ids_and_full_adoption(self):
        original = self.journey.snapshot()
        first = self.compare(self.first)
        full = self.compare(style="compact")
        self.assertEqual(first["before"]["stop_count"], 3)
        self.assertGreater(full["before"]["stop_count"], 3)
        self.rejects(400, "adopt", option_id=first["id"])
        self.rejects(400, "adopt", option_id=first["id"], date=self.second)
        self.rejects(409, "adopt", option_id="not-a-preview")
        self.compare(self.second)
        self.rejects(409, "adopt", option_id=first["id"], date=self.first)
        self.assertEqual(self.journey.snapshot(), original)
        pending = self.call("adopt", option_id=full["id"])["pending"]
        self.assertEqual(pending["trip"], full["trip"])
        self.assertEqual(self.call("discard", id=pending["id"])["trip"], self.trip)

    def test_prior_change_to_a_fixed_visit_still_needs_explicit_confirmation(self):
        old = self.call("edit", date=self.second, index=0, fields={"note": "核对票面"})
        self.assertTrue(old["pending"]["hard_changes"])
        option = self.compare(self.second)
        new = self.call("adopt", option_id=option["id"], date=self.second)["pending"]
        self.assertEqual(new["hard_changes"], old["pending"]["hard_changes"])
        self.rejects(409, "apply", id=new["id"])
        self.assertEqual(self.journey.snapshot()["trip"], self.trip)

    def test_invalid_or_protected_candidate_cannot_be_adopted(self):
        original = self.journey.snapshot()
        malformed = copy.deepcopy(self.trip)
        malformed["days"][0]["items"][1]["end"] = "08:00"
        self.model.return_value = {"trip": malformed, "reply": "缺少有效时间"}
        self.rejects(422, "compare", style="relaxed")
        # Also check the host guard independently of the model adapter.
        changed = copy.deepcopy(self.trip)
        changed["days"][1]["items"][0]["name"] = "换了一座馆"
        with patch.object(studio, "build_option", return_value=(changed, "更改固定项")):
            self.rejects(422, "compare", style="compact")
        self.assertFalse(self.journey.options)
        self.assertEqual(self.journey.snapshot(), original)

    def test_stale_requests_and_invalid_dates_rejected_before_planning(self):
        option = self.compare(self.second)
        self.model.reset_mock()
        self.call("edit", date=self.first, index=0, fields={"note": "提前十分钟"})
        for action in ("compare", "adopt", "routes"):
            self.rejects(409, action, version=option["version"], date=self.second, style="relaxed",
                         option_id=option["id"], confirm_online=True)
            self.rejects(400, action, date="2099-09-09", style="compact", confirm_online=True)
        self.rejects(409, "routes", option_id=option["id"], date=self.second, confirm_online=True)
        self.rejects(400, "routes", confirm_online=True)
        self.rejects(400, "compare", style="unknown")
        self.model.assert_not_called()
        self.network.assert_not_called()

    def test_route_uses_selected_preview_and_requires_consent_each_time(self):
        original = self.journey.snapshot()
        option = self.compare(self.second)
        for flag in (False, 1, "true"):
            route = self.call("routes", date=self.second, confirm_online=flag)
            self.assertEqual(route["legs"][0]["gap_minutes"], 30)
            self.assertFalse(route["online"])
        self.network.assert_not_called()

        def walk(points):
            return [{"duration": 2100, "distance": 2500, "steps": [
                {"mode": "walking", "geometry": {"type": "LineString", "coordinates": [list(a), list(b)]}}
            ]} for a, b in zip(points, points[1:])]

        self.network.side_effect = walk
        route = self.call("routes", date=self.second, option_id=option["id"], confirm_online=True)
        self.assertEqual(route["legs"][0]["gap_minutes"], 45)
        self.assertEqual(route["legs"][0]["slack_minutes"], 10)
        self.assertEqual(route["legs"][0]["status"], "ok")
        offline = self.call("routes", date=self.second, option_id=option["id"])
        self.assertIsNone(offline["legs"][0]["minutes"])
        self.network.assert_called_once()
        self.assertEqual(self.journey.snapshot(), original)

    def test_external_edit_while_checking_or_comparing_invalidates_result(self):
        def external_edit():
            self.trip["trip"]["title"] += "（外部更新）"
            studio.write(self.journey.file, self.trip)

        def slow_model(cli, context, *args, **kwargs):
            external_edit()
            alt = copy.deepcopy(context)
            alt["days"][0]["items"][0]["end"] = "10:20"
            return {"trip": alt, "reply": "迟到的方案"}

        def slow_route(points):
            external_edit()
            return []

        self.model.side_effect = slow_model
        self.rejects(409, "compare", style="compact")
        self.assertFalse(self.journey.options)
        self.network.side_effect = slow_route
        self.rejects(409, "routes", date=self.second, confirm_online=True)
        self.assertEqual(self.journey.snapshot()["trip"], self.trip)
        self.assertIsNone(self.journey.snapshot()["pending"])
