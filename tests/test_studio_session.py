"""Offline smoke tests for the local studio; no model account or foreign service needed."""

import copy
import http.client
import io
import json
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bridge"))
import studio


class StudioSessionTests(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.project = Path(workspace.name) / "private-trip"
        self.journey = studio.Journey(self.project, "test-codex")
        self.trip = json.loads((ROOT / "assets/trip.example.json").read_text(encoding="utf8"))
        self.model = self.stub("run_turn")
        self.publisher = self.stub("publish_feishu")
        self.stub("feishu_available", return_value=True)

    def stub(self, name, **kwargs):
        replacement = patch.object(studio, name, **kwargs)
        self.addCleanup(replacement.stop)
        return replacement.start()

    def chat(self, message, **context):
        return self.journey.operate("chat", {
            "version": self.journey.snapshot()["version"], "message": message, **context,
        })

    def draft(self, trip):
        self.model.return_value = {"reply": "请审阅", "trip": trip}
        return self.chat("规划这次行程")["pending"]

    def seed(self):
        draft = self.draft(self.trip)
        return self.journey.operate("apply", {"id": draft["id"]})

    def conflict(self, action, body):
        with self.assertRaises(studio.Problem) as caught:
            self.journey.operate(action, body)
        self.assertEqual(caught.exception.status, 409)

    def test_blank_to_answer_to_draft_and_resume(self):
        initial = self.journey.snapshot()
        self.assertIsNone(initial["trip"])
        self.assertEqual(initial["history"], [])
        self.model.return_value = {"reply": "想去几天？", "trip": None}
        answer = self.chat("想安排一个海边假期")
        self.assertIsNone(answer["pending"])
        first = self.draft(self.trip)
        self.assertFalse(self.journey.file.exists())
        self.assertIsNone(self.model.call_args.args[1])
        self.assertEqual(self.model.call_args.args[2][1]["content"], "想去几天？")

        # Closing and reopening starts with the exact pending revision, not the demo.
        self.journey = studio.Journey(self.project, "test-codex")
        self.assertEqual(self.journey.snapshot()["pending"], first)
        self.model.return_value = {"reply": "可以，海边这天最轻松。", "trip": None}
        self.assertEqual(self.chat("哪天最轻松？")["pending"]["id"], first["id"])
        self.assertEqual(self.model.call_args.args[1], self.trip)

        edited = copy.deepcopy(self.trip)
        edited["trip"]["title"] = "海边慢游"
        second = self.draft(edited)
        self.assertNotEqual(second["id"], first["id"])
        self.conflict("apply", {"id": first["id"]})
        self.assertFalse(self.journey.file.exists())
        confirmed = self.journey.operate("apply", {"id": second["id"]})
        self.assertIsNone(confirmed["pending"])
        self.assertEqual(json.loads(self.journey.file.read_text(encoding="utf8")), edited)
        self.assertEqual(studio.Journey(self.project, "test-codex").snapshot(), confirmed)
        self.publisher.assert_not_called()

    def sample(self):
        return self.journey.operate("import", {"version": self.journey.snapshot()["version"], "example": "kyoto"})

    def test_restore_edited_import_is_a_draft_even_after_reopen(self):
        sample = self.sample()
        original = sample["pending"]["trip"]
        body = dict(date=original["days"][0]["date"], index=3, op="delete")
        edited = self.journey.operate("arrange", {"version": sample["version"], **body})
        self.conflict("arrange", {"version": sample["version"], **body})
        self.assertEqual(edited["pending"]["imported"], original)
        self.assertFalse(self.journey.file.exists())
        saved = self.journey.operate("apply", {"id": edited["pending"]["id"]})
        self.journey = studio.Journey(self.project, "test-codex")
        versions = self.journey.operate("revisions", {"version": saved["version"]})["versions"]
        self.assertEqual(len(versions), 1)
        with self.assertRaises(studio.Problem):
            self.journey.operate("restore", {"id": "../conversation", "version": saved["version"]})
        restore = {"version": saved["version"], "id": versions[0]["id"]}
        preview = self.journey.operate("restore", restore)
        self.assertEqual(preview["trip"], saved["trip"])
        self.assertEqual(preview["pending"]["trip"], original)
        self.conflict("restore", restore)
        restored = self.journey.operate("apply", {"id": preview["pending"]["id"]})
        self.assertEqual(restored["trip"], original)
        self.assertEqual(len(self.journey.operate("revisions", {"version": restored["version"]})["versions"]), 2)
        self.model.assert_not_called()

    def test_media_does_not_follow_a_replacement_or_a_cross_town_move(self):
        sample = self.sample()
        self.assertEqual(len(sample["pack"]["photos"]), 12)
        self.assertEqual(len(sample["pack"]["maps"]), 6)
        day = sample["pending"]["trip"]["days"][0]
        edit = self.journey.operate("arrange", dict(version=sample["version"], op="replace",
                                                    date=day["date"], index=1, name="未定位的地方"))
        self.assertNotIn("sannenzaka", edit["pack"]["photos"])
        moved = self.journey.operate("arrange", dict(version=edit["version"], op="move", date=day["date"],
                                                     index=3, target_date="2027-05-18", target_index=4))
        self.assertNotIn("2", moved["pack"]["maps"])
        self.assertIn("0", moved["pack"]["maps"])
        self.assertEqual(moved["pending"]["trip"]["bookings"], sample["pending"]["trip"]["bookings"])
        self.model.assert_not_called()

    def test_discarding_import_never_creates_a_version(self):
        preview = self.sample()
        self.journey.operate("discard", {"id": preview["pending"]["id"]})
        self.assertFalse(list(self.journey.revisions()))
        self.assertFalse(self.journey.file.exists())

    def test_review_cross_day_then_discard_or_apply_with_backup(self):
        self.seed()
        edited = copy.deepcopy(self.trip)
        edited["days"][0]["title"] = "先去河畔"
        edited["days"][3]["title"] = "后去海边"
        self.model.return_value = {"reply": "调整两天", "trip": edited}
        first = self.chat("调整首日和第四天", date=edited["days"][3]["date"])["pending"]
        self.assertEqual(self.model.call_args.args[-1], edited["days"][3]["date"])
        self.assertEqual(first["trip"]["days"], edited["days"])
        self.assertEqual(self.journey.snapshot()["trip"], self.trip)
        self.assertEqual(first["hard_changes"], [])
        discarded = self.journey.operate("discard", {"id": first["id"]})
        self.assertEqual(discarded["trip"], self.trip)
        self.assertIsNone(discarded["pending"])
        self.conflict("apply", {"id": first["id"]})
        second = self.draft(edited)
        self.assertEqual(self.journey.operate("apply", {"id": second["id"]})["trip"], edited)
        self.assertEqual(json.loads((self.journey.meta / "trip.previous.json").read_text()), self.trip)
        self.publisher.assert_not_called()

    def test_generate_from_conversation_or_composer_and_clarify(self):
        start = self.journey.snapshot()
        self.assertEqual(start["capabilities"], {"canvas_generate": True, "canvas_edit": True, "canvas_outline": True,
                                                 "planning_tools": True})
        with self.assertRaises(studio.Problem):
            self.journey.operate("generate", {"version": start["version"]})
        self.model.assert_not_called()
        self.model.return_value = {"reply": "计划哪几天去？", "trip": None}
        clarification = self.journey.operate("generate", {"version": start["version"], "message": "想去里斯本"})
        self.assertIsNone(clarification["pending"])
        self.assertIn("想去里斯本", self.model.call_args.args[3])
        self.assertTrue(self.model.call_args.kwargs["canvas"])
        self.model.return_value = {"reply": "逐日画布已整理", "trip": self.trip}
        self.conflict("generate", {"version": start["version"]})
        result = self.journey.operate("generate", {"version": clarification["version"]})
        self.assertIn("想去里斯本", self.model.call_args.args[2][0]["content"])
        self.assertEqual(result["pending"]["trip"], self.trip)
        self.assertFalse(self.journey.file.exists())

    def test_generate_passes_the_same_focus_date_as_chat(self):
        saved = self.seed()
        day = self.trip["days"][1]["date"]
        self.model.return_value = {"reply": "需要保留午餐吗？", "trip": None}
        self.journey.operate("generate", {"version": saved["version"], "date": day, "message": "这一天放松些"})
        self.assertEqual(self.model.call_args.args[4], day)
        self.assertTrue(self.model.call_args.kwargs["canvas"])
        self.model.reset_mock()
        with self.assertRaisesRegex(studio.Problem, "选中的日期"):
            self.journey.operate("generate", {"version": self.journey.snapshot()["version"], "date": "2099-01-01"})
        self.model.assert_not_called()

    def test_undated_outline_persists_can_be_revised_then_becomes_a_dated_draft(self):
        outline = {"days": [{"title": "第一站", "items": ["蓝桥"]}]}
        self.model.return_value = {"reply": "先按 Day 1 排。", "trip": None, "outline": outline}
        preview = self.journey.operate("generate", {"version": self.journey.snapshot()["version"],
                                                   "message": "一人去虚构的灯城一天，还没定日期"})
        self.assertIsNone(preview["trip"])
        self.assertIsNone(preview["pending"])
        self.assertFalse(self.journey.file.exists())
        self.journey = studio.Journey(self.project, "test-codex")
        self.assertEqual(self.journey.snapshot()["history"][-1]["outline"], outline)
        updated = {"days": [{"title": "慢慢走", "items": ["蓝桥", "绿亭"]}]}
        self.model.return_value = {"reply": "加了绿亭。", "trip": None, "outline": updated}
        revised = self.chat("在蓝桥之后加绿亭")
        self.assertEqual(self.model.call_args.args[2][1]["outline"], outline)
        self.assertEqual(revised["history"][-1]["outline"], updated)
        self.model.return_value = {"reply": "按日期排好了。", "trip": self.trip}
        dated = self.chat("现在能确定起止日期了，请生成正式草案")
        self.assertEqual(self.model.call_args.args[2][3]["outline"], updated)
        self.assertEqual(dated["pending"]["trip"], self.trip)
        self.assertFalse(self.journey.file.exists())

    def test_edit_pending_and_saved_without_model_then_continue_chat(self):
        self.trip["days"][0]["items"].append("非结构化的自由活动")
        saved = self.seed()
        self.model.reset_mock()
        day = saved["trip"]["days"][0]["date"]
        after = self.journey.operate("edit", {"version": saved["version"], "date": day, "index": 1,
                                     "fields": {"name": "河畔漫步", "end": "12:30", "note": "带水"}})
        expected = copy.deepcopy(self.trip)
        expected["days"][0]["items"][1].update(name="河畔漫步", end="12:30", note="带水")
        self.assertEqual(after["pending"]["trip"], expected)
        self.assertTrue(any("重叠" in w for w in after["pending"]["warnings"]))
        self.assertEqual(after["trip"], self.trip)
        self.conflict("edit", {"version": saved["version"], "date": day, "index": 1, "fields": {"note": "旧标签页"}})
        second = self.journey.operate("edit", {"version": after["version"], "date": day, "index": 3, "fields": {"note": "下雨也行"}})
        expected["days"][0]["items"][3] = {"name": "非结构化的自由活动", "note": "下雨也行"}
        self.assertEqual(second["pending"]["trip"], expected)
        self.assertTrue(any("重叠" in w for w in second["pending"]["warnings"]))
        self.model.assert_not_called()
        self.model.return_value = {"reply": "可以再调整", "trip": None}
        answer = self.chat("还有哪些活动更适合下雨天？")
        self.assertEqual(self.model.call_args.args[1], expected)
        self.assertEqual(answer["pending"]["id"], second["pending"]["id"])
        self.assertEqual(self.journey.operate("apply", {"id": second["pending"]["id"]})["trip"], expected)

    def test_edit_invalid_fields_and_protected_appointment(self):
        saved = self.seed()
        day = self.trip["days"][1]["date"]
        request = {"version": saved["version"], "date": day, "index": 0}
        self.model.reset_mock()
        for overrides in ({"index": False}, {"index": -1}, {"date": "2099-12-31"},
                          {"fields": {"anchor_id": None}}, {"fields": {"end": "09:00"}},
                          {"fields": {"start": "10:30"}}, {"fields": {"note": "x" * 1001}},
                          {"fields": {"name": " "}}, {"fields": {"end": ""}}):
            with self.subTest(overrides=overrides), self.assertRaises(studio.Problem):
                self.journey.operate("edit", {**request, "fields": {"note": "ok"}, **overrides})
        self.assertEqual(self.journey.snapshot()["version"], saved["version"])
        draft = self.journey.operate("edit", {**request, "fields": {"note": "带上凭证"}})["pending"]
        self.assertTrue(draft["hard_changes"])
        self.conflict("apply", {"id": draft["id"]})
        self.assertEqual(self.journey.operate("discard", {"id": draft["id"]})["trip"], self.trip)
        self.model.assert_not_called()

    def test_protected_appointment_needs_exact_explicit_confirmation(self):
        self.trip["bookings"][0]["status"] = "booked"
        initial = self.draft(self.trip)
        self.assertTrue(any("已取得预约凭证" in label for label in initial["hard_changes"]))
        self.conflict("apply", {"id": initial["id"]})
        self.journey.operate("apply", {"id": initial["id"], "confirm_protected": True})
        edited = copy.deepcopy(self.trip)
        edited["anchors"][0]["name"] = "已经订好的展览，改看点"
        edited["bookings"][0]["fallback"] = "联系票务"
        draft = self.draft(edited)
        self.assertTrue(any("gallery-entry" in label for label in draft["hard_changes"]))
        self.assertTrue(any("gallery-ticket" in label for label in draft["hard_changes"]))
        for flags in ({}, {"confirm_protected": False}, {"confirm_protected": "true"}):
            with self.subTest(flags=flags):
                self.conflict("apply", {"id": draft["id"], **flags})
        self.assertEqual(self.journey.snapshot()["trip"], self.trip)
        result = self.journey.operate("apply", {"id": draft["id"], "confirm_protected": True})
        self.assertEqual(result["trip"], edited)

    def test_first_draft_anchor_stays_protected_across_later_edits_and_reload(self):
        self.assertFalse(self.draft(self.trip)["hard_changes"])
        moved = copy.deepcopy(self.trip)
        moved["anchors"][0]["time"] = "10:30"
        moved["days"][1]["items"][0]["start"] = "10:30"
        self.assertTrue(self.draft(moved)["hard_changes"])
        self.journey = studio.Journey(self.project, "test-codex")
        next_draft = self.journey.operate("edit", {
            "version": self.journey.snapshot()["version"], "date": moved["days"][0]["date"],
            "index": 0, "fields": {"note": "带水"},
        })["pending"]
        self.assertTrue(any("gallery-entry" in label for label in next_draft["hard_changes"]))
        self.conflict("apply", {"id": next_draft["id"]})
        self.assertFalse(self.journey.file.exists())
        restored = self.draft(self.trip)
        self.assertFalse(restored["hard_changes"])

    def test_upgrade_from_walk_in_to_booked_is_not_silent(self):
        self.seed()
        updated = copy.deepcopy(self.trip)
        updated["bookings"][1]["status"] = "booked"
        first = self.draft(updated)
        self.conflict("apply", {"id": first["id"]})
        updated["trip"]["title"] = "改个名字"
        again = self.draft(updated)
        self.assertTrue(any("market-lunch" in label for label in again["hard_changes"]))
        self.conflict("apply", {"id": again["id"]})
        self.assertEqual(self.journey.snapshot()["trip"], self.trip)

    def test_indirect_booked_slot_is_protected_for_chat_and_manual_edits(self):
        self.trip["bookings"][0]["status"] = "booked"
        self.trip["anchors"][0]["rigidity"] = "soft"
        event = self.trip["days"][1]["items"][0]
        event.pop("booking_id")
        event.pop("rigidity")
        self.journey.operate("apply", {"id": self.draft(self.trip)["id"], "confirm_protected": True})
        saved = self.journey.snapshot()
        with self.assertRaisesRegex(studio.Problem, "已订票"):
            self.journey.operate("edit", {"version": saved["version"], "date": self.trip["days"][1]["date"],
                                          "index": 0, "fields": {"start": "10:30"}})
        moved = copy.deepcopy(self.trip)
        moved["days"][1]["items"][0]["start"] = "10:30"
        moved["anchors"][0]["time"] = "10:30"
        with self.assertRaisesRegex(studio.Problem, "10:00"):
            self.draft(moved)
        self.assertEqual(self.journey.snapshot(), saved)
        moved["bookings"][0]["intended_time"] = "10:30"
        pending = self.draft(moved)
        self.assertTrue(any(event["name"] in label for label in pending["hard_changes"]))
        self.conflict("apply", {"id": pending["id"]})

    def test_stale_tab_and_out_of_band_edits_never_overwrite(self):
        base = self.seed()
        edited = copy.deepcopy(self.trip)
        edited["trip"]["title"] = "工作台新标题"
        draft = self.draft(edited)
        self.model.reset_mock()
        self.conflict("chat", {"version": base["version"], "message": "来自旧标签"})
        external = copy.deepcopy(self.trip)
        external["trip"]["title"] = "其他编辑器更新"
        self.journey.file.write_text(json.dumps(external), encoding="utf8")
        self.conflict("chat", {"version": self.journey.snapshot()["version"], "message": "旧草稿再改"})
        self.conflict("apply", {"id": draft["id"]})
        self.model.assert_not_called()
        self.assertEqual(self.journey.operate("discard", {"id": draft["id"]})["trip"], external)

        def external_edit_during_turn(*args):
            external["trip"]["title"] += "（刚刚）"
            self.journey.file.write_text(json.dumps(external), encoding="utf8")
            return {"reply": "刚生成", "trip": edited}

        self.model.side_effect = external_edit_during_turn
        self.conflict("chat", {"version": self.journey.snapshot()["version"], "message": "生成时间较长"})
        refreshed = self.journey.snapshot()
        self.assertEqual(refreshed["trip"], external)
        self.assertIsNone(refreshed["pending"])

    def start_server(self):
        server = studio.StudioHTTP(self.journey)
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": .02}, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(server.shutdown)
        return server

    def request(self, server, method, path, payload=None, **headers):
        conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=3)
        try:
            body = json.dumps(payload).encode() if payload is not None else None
            conn.request(method, path, body, {"Content-Type": "application/json", **headers})
            response = conn.getresponse()
            return response.status, response.read()
        finally:
            conn.close()

    def test_import_into_empty_workspace_stages_and_resumes_without_model(self):
        server = self.start_server()
        headers = {"X-Trip-Token": server.token}
        def post(action, payload):
            return self.request(server, "POST", "/api/" + action, payload, **headers)

        version = self.journey.snapshot()["version"]
        self.assertEqual(post("import", {"version": version, "trip": {}})[0], 422)
        sample = json.loads((ROOT / "assets/kyoto.example.json").read_text(encoding="utf8"))
        code, raw = post("import", {"version": version, "trip": sample})
        self.assertEqual(code, 200)
        session = json.loads(raw)
        self.assertEqual(session["pending"]["trip"], sample)
        self.assertFalse(self.journey.file.exists())
        self.assertEqual(post("import", {"version": session["version"], "trip": self.trip})[0], 409)
        self.assertEqual(post("apply", {"id": session["pending"]["id"]})[0], 200)
        reopened = studio.Journey(self.project, "test-codex").snapshot()
        self.assertEqual(reopened["trip"], sample)
        self.assertEqual(post("import", {"version": reopened["version"], "trip": self.trip})[0], 409)
        self.model.assert_not_called()

    def test_photo_requires_consent_and_uses_snapshot_stop_not_user_url(self):
        self.seed()
        server = self.start_server()
        headers = {"X-Trip-Token": server.token}
        day = self.trip["days"][1]
        query = dict(date=day["date"], index=0, version=self.journey.snapshot()["version"])
        with patch("studio_media.lookup_photo", return_value=None) as photo:
            self.assertEqual(self.request(server, "POST", "/api/photo", query, **headers)[0], 400)
            query.update(confirm_online=True, url="https://example.org/")
            self.assertEqual(self.request(server, "POST", "/api/photo", {**query, "index": -1}, **headers)[0], 400)
            self.assertEqual(self.request(server, "POST", "/api/photo", {**query, "version": "stale"}, **headers)[0], 409)
            photo.assert_not_called()
            self.assertEqual(self.request(server, "POST", "/api/photo", query, **headers)[0], 200)
            photo.assert_called_once_with(day["items"][0])

    def test_soft_anchor_tracks_its_visit_but_not_an_unrelated_or_booked_time(self):
        for rigidity, link, reference, expected in (("soft", False, "09:00", "09:45"),
                ("hard", False, "09:00", "09:00"), ("soft", True, "09:00", "09:00"),
                ("soft", False, "08:50", "08:50")):
            anchor = dict(id="entry", rigidity=rigidity, time=reference, date="2027-05-17")
            stop = dict(id="visit", start="09:00", anchor_id="entry")
            if link:
                stop["booking_id"] = "ticket"
            before = dict(days=[dict(date=anchor["date"], items=[stop])], anchors=[anchor], bookings=[])
            after = copy.deepcopy(before)
            after["days"][0]["items"][0]["start"] = "09:45"
            studio.sync_visit_times(before, after)
            self.assertEqual(after["anchors"][0]["time"], expected)
            self.assertEqual(anchor["time"], reference)

    def test_only_one_to_one_unverified_target_follows_kyoto_visit(self):
        sample = self.sample()["pending"]["trip"]
        for status in ("needs_recheck", "bookable", "booked"):
            original = copy.deepcopy(sample)
            original["bookings"][0]["status"] = status
            candidate = copy.deepcopy(original)
            candidate["days"][0]["items"][0]["start"] = "10:15"
            studio.sync_visit_times(original, candidate)
            flexible = status == "needs_recheck"
            expected = "10:15" if flexible else "09:30"
            self.assertEqual(candidate["anchors"][0]["time"], expected)
            self.assertEqual(candidate["bookings"][0]["intended_time"], expected)
            self.assertEqual(original["bookings"][0]["intended_time"], "09:30")
            self.assertEqual(candidate["bookings"][1:], original["bookings"][1:])
            warnings = list(studio.visit_time_warnings(candidate))
            self.assertEqual(len(warnings), 0 if flexible else 1)
            if warnings:
                self.assertIn("09:30", warnings[0])
                self.assertIn("10:15", warnings[0])

    def test_http_entry_pairing_and_no_private_static_paths(self):
        self.seed()
        server = self.start_server()
        headers = {"X-Trip-Token": server.token}
        origin = "http://" + server.authority
        status, public = self.request(server, "GET", "/web/studio.html")
        self.assertEqual(status, 200)
        self.assertNotIn(server.token.encode(), public)
        self.assertNotIn(self.trip["trip"]["title"].encode(), public)
        for path in ("/trip.json", "/.trip-studio/conversation.json", "/.trip-studio/instance.json",
                     "/web/../trip.json", "/web/%2e%2e/.trip-studio/conversation.json"):
            with self.subTest(path=path):
                self.assertEqual(self.request(server, "GET", path, **headers)[0], 404)
        for auth in ({}, {"X-Trip-Token": "invalid"}, {**headers, "Origin": "https://elsewhere.example"},
                     {**headers, "Host": "elsewhere.example"}):
            with self.subTest(headers=list(auth)):
                self.assertEqual(self.request(server, "GET", "/api/session", **auth)[0], 403)
                self.assertEqual(self.request(server, "GET", "/api/progress", **auth)[0], 403)
                self.assertEqual(self.request(server, "POST", "/api/publish", {}, **auth)[0], 403)
        ok, content = self.request(server, "GET", "/api/session", **headers, Origin=origin)
        self.assertEqual(ok, 200)
        self.assertEqual(json.loads(content)["trip"], self.trip)
        self.publisher.assert_not_called()

    def test_feishu_explicit_confirm_only_on_latest_saved_snapshot(self):
        server = self.start_server()
        headers = {"X-Trip-Token": server.token, "Origin": "http://" + server.authority}
        url = "https://example.feishu.cn/docx/fake"
        self.publisher.return_value = url

        def publish(fields):
            return self.request(server, "POST", "/api/publish", fields, **headers)

        def confirmed():
            return {"version": self.journey.snapshot()["version"], "confirm_publish": True}

        self.assertNotEqual(publish(confirmed())[0], 200)  # Empty journey.
        saved = self.seed()
        self.assertNotEqual(self.request(server, "GET", "/api/publish", **headers)[0], 200)
        for flag in ({}, {"confirm_publish": False}, {"confirm_publish": "true"}):
            self.assertNotEqual(publish({"version": saved["version"], **flag})[0], 200)
        draft = self.draft(self.trip)
        self.assertNotEqual(publish(confirmed())[0], 200)  # Unreviewed revision.
        self.journey.operate("discard", {"id": draft["id"]})
        self.assertNotEqual(publish({"version": saved["version"], "confirm_publish": True})[0], 200)
        self.publisher.assert_not_called()
        request = confirmed()
        status, response = publish(request)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(response)["url"], url)
        self.assertNotEqual(publish(request)[0], 200)  # Don't repeat a successful click.
        self.publisher.assert_called_once_with(self.trip)

    def test_full_http_flow_handoff_to_saved_offline_pack(self):
        server = self.start_server()
        headers = {"X-Trip-Token": server.token}

        def api(name, payload):
            status, data = self.request(server, "POST", "/api/" + name, payload, **headers)
            self.assertEqual(status, 200, data)
            return json.loads(data)

        self.assertEqual(self.request(server, "GET", "/api/export", **headers)[0], 409)
        handoff = {"brief": "两个人，偏好博物馆。"}
        first = api("handoff", handoff)
        self.assertEqual(api("handoff", handoff)["history"], first["history"])
        self.model.return_value = {"reply": "做好了，等你确认。", "trip": self.trip}
        proposal = api("chat", {"version": first["version"], "message": "可以开始规划"})
        self.assertIn(handoff["brief"], self.model.call_args.args[2][0]["content"])
        self.assertIsNone(proposal["trip"])
        self.assertEqual(self.request(server, "GET", "/api/export", **headers)[0], 409)
        saved = api("apply", {"id": proposal["pending"]["id"]})
        self.assertEqual(saved["trip"], self.trip)
        status, archive = self.request(server, "GET", "/api/export", **headers)
        self.assertEqual(status, 200)
        with ZipFile(io.BytesIO(archive)) as pack:
            self.assertEqual(json.loads(pack.read("trip.json")), self.trip)
            self.assertIn("guide.html", pack.namelist())
        self.publisher.assert_not_called()


if __name__ == "__main__":
    unittest.main()
