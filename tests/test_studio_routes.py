"""No public routing service is contacted by these tests."""

import copy
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bridge"))
import studio_routes as routes


DATE = "2030-05-02"


def sample_leg():
    return {"distance": 840.3, "duration": 720.1, "steps": [
        {"mode": "walking", "geometry": {"type": "LineString", "coordinates": [[2, 48], [2.004, 48]]}},
        {"mode": "walking", "geometry": {"type": "LineString", "coordinates": [[2.004, 48], [2.01, 48]]}},
    ]}


class StudioRouteTests(unittest.TestCase):
    def setUp(self):
        self.items = [{"name": "Private stop", "end": "12:30", "lon": 2, "lat": 48},
                      {"name": "Gallery", "start": "13:00", "end": "14:00",
                       "anchor_id": "a", "lon": 2.01, "lat": 48}]
        self.trip = {"days": [{"date": DATE, "items": self.items}],
                     "anchors": [{"id": "a", "booking_id": "b", "rigidity": "soft"}],
                     "bookings": [{"id": "b", "status": "booked", "intended_date": DATE,
                                   "intended_time": "13:00", "arrival_buffer_minutes": 20}]}

    @patch.object(routes, "_request")
    def test_no_implicit_network_or_fake_walking_time(self, request):
        with self.assertRaises(ValueError):
            routes.build_routes(self.trip, "2030-05-03", online=True)
        for flag in (False, "true", 1):
            result = routes.build_routes(self.trip, DATE, online=flag)
            row = result["legs"][0]
            self.assertTrue(row["fixed"])
            self.assertEqual(row["gap_minutes"], 30)
            self.assertEqual(row["status"], "unknown")
            self.assertIsNone(row["slack_minutes"])
            self.assertIsNone(row["minutes"])
            self.assertIsNone(result["source"])
        self.items[0]["end"] = "12:46"
        self.assertEqual(routes.build_routes(self.trip, DATE)["legs"][0]["status"], "short")
        self.items[0]["end"] = "13:04"
        self.assertEqual(routes.build_routes(self.trip, DATE)["legs"][0]["status"], "overlap")
        request.assert_not_called()

    @patch.object(routes, "_request", return_value=[sample_leg()])
    def test_arrival_reserve_and_early_start_are_not_counted_twice(self, request):
        before = copy.deepcopy(self.trip)
        events = []
        result = routes.build_routes(self.trip, DATE, online=True, progress=events.append)
        self.assertEqual(before, self.trip)
        self.assertEqual(len(events), 1)
        request.assert_called_once_with([(2, 48), (2.01, 48)])
        self.assertTrue(result["source"])
        self.assertTrue(result["checked_at"])
        row = result["legs"][0]
        self.assertEqual(row["geometry"]["coordinates"], [[2, 48], [2.004, 48], [2.01, 48]])
        self.assertEqual((row["status"], row["minutes"], row["distance_m"], row["slack_minutes"]),
                         ("short", 13, 840, -3))
        self.items[1]["start"] = "12:45"
        row = routes.build_routes(self.trip, DATE, online=True)["legs"][0]
        self.assertEqual((row["gap_minutes"], row["buffer_minutes"], row["slack_minutes"]), (15, 5, -3))
        self.items[0]["end"] = "12:20"
        row = routes.build_routes(self.trip, DATE, online=True)["legs"][0]
        self.assertEqual((row["status"], row["slack_minutes"]), ("ok", 7))

    @patch.object(routes, "_request", return_value=[sample_leg()])
    def test_first_day_pass_does_not_imply_a_second_day_time_or_reserve(self, request):
        self.trip["bookings"][0].update(intended_date="2030-05-01", valid_until=DATE)
        self.items[1].pop("start")
        row = routes.build_routes(self.trip, DATE, online=True)["legs"][0]
        self.assertTrue(row["fixed"])
        self.assertEqual(row["buffer_minutes"], 0)
        self.assertIsNone(row["gap_minutes"])
        self.assertEqual(row["status"], "unknown")

    @patch.object(routes, "_request", return_value=[sample_leg()])
    def test_unlocated_stop_is_not_skipped_and_an_unknown_clock_is_not_a_pass(self, request):
        self.items.extend(["undecided lunch", {"name": "B", "lon": 2, "lat": 48},
                           {"name": "C", "lon": 2.01, "lat": 48},
                           {"name": "D", "lon": 2.02, "lat": 48, "mode_from_previous": "metro"},
                           {"name": "E", "lon": 120, "lat": 30}])
        rows = routes.build_routes(self.trip, DATE, online=True)["legs"]
        self.assertEqual(request.call_count, 2)
        self.assertEqual([r["minutes"] for r in rows], [13, None, None, 13, None, None])
        self.assertEqual(rows[3]["status"], "unknown")
        self.assertEqual(rows[3]["from_index"], 3)
        self.assertIn("非步行", rows[4]["reason"])
        self.assertIn("20 公里", rows[5]["reason"])

    @patch.object(routes, "_request", side_effect=TimeoutError("private coordinates"))
    def test_timeout_returns_unknown_without_leaking_data(self, request):
        self.items.extend(["lunch", *self.items])
        result = routes.build_routes(self.trip, DATE, online=True)
        row = result["legs"][0]
        self.assertEqual(row["status"], "unknown")
        self.assertNotIn("private coordinates", row["reason"])
        self.assertIsNone(row["geometry"])
        self.assertIsNone(result["checked_at"])
        self.assertIn("未查询", result["legs"][-1]["reason"])
        request.assert_called_once()

    @patch.object(routes, "_request", return_value=[sample_leg()])
    def test_at_most_three_groups(self, request):
        self.items[:] = [*self.items, "break"] * 4
        result = routes.build_routes(self.trip, DATE, online=True)
        self.assertEqual(request.call_count, 3)
        self.assertIn("上限", result["legs"][9]["reason"])

    @patch.object(routes, "_request")
    def test_single_batch_limit_and_bad_route(self, request):
        self.items.extend([{"name": str(i), "lon": 2.008 + i * .001, "lat": 48} for i in range(15)])
        bad = sample_leg()
        bad["steps"][0]["geometry"]["coordinates"][0][1] = 95
        request.return_value = [bad] + [sample_leg()] * 11
        rows = routes.build_routes(self.trip, DATE, online=True)["legs"]
        self.assertEqual(request.call_count, 1)
        self.assertEqual(len(request.call_args.args[0]), 13)
        self.assertIsNone(rows[0]["geometry"])
        self.assertEqual(rows[11]["minutes"], 13)
        self.assertIsNone(rows[12]["minutes"])

    @patch.object(routes, "_next_request", 0)
    @patch.object(routes.http.client, "HTTPSConnection")
    def test_request_uses_only_fixed_host_and_points_and_rejects_partial_results(self, connect):
        response = connect.return_value.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps({"code": "Ok", "routes": [{"legs": []}]}).encode()
        row = routes.build_routes(self.trip, DATE, online=True)["legs"][0]
        self.assertIsNone(row["minutes"])
        connect.assert_called_once_with("routing.openstreetmap.de", timeout=6)
        call = connect.return_value.request.call_args
        self.assertIn("/routed-foot/", call.args[1])
        self.assertIn("2.000000,48.000000;2.010000,48.000000", call.args[1])
        self.assertNotIn("Private", str(call))
        self.assertNotIn(DATE, str(call))
        connect.return_value.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
