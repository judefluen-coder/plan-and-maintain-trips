import io
import json
import unittest
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from bridge import studio_outputs as out


ROOT = Path(__file__).resolve().parents[1]


class StudioOutputTests(unittest.TestCase):
    def setUp(self):
        self.trip = json.loads((ROOT / "assets/trip.example.json").read_text(encoding="utf-8"))
        self.trip["trip"]["demo"] = False

    def test_complete_pack_and_paris_guide(self):
        data = json.loads((ROOT / "assets/paris.demo.json").read_text(encoding="utf-8"))
        pack = ZipFile(io.BytesIO(out.export_zip(data)))
        self.assertTrue({"trip.json", "guide.html", "route.svg", "trip.kml", "trip.ics", "route-offline.html",
                         "field-cards.md", "day-05.svg"}.issubset(pack.namelist()))
        guide = pack.read("guide.html").decode()
        day = data["days"][0]
        for content in (day["title"], day["guide"]["food"], day["guide"]["transport"], data["bookings"][0]["source_url"],
                        data["planning_checklist"][0]["action"], data["evidence"][0]["claim"]):
            self.assertIn(content, guide)
        self.assertNotIn("FICTIONAL DEMO", ZipFile(io.BytesIO(out.export_zip(self.trip))).read("day-01.svg").decode())

    def test_paris_optional_stop_with_ticket_is_protected_everywhere(self):
        data = json.loads((ROOT / "assets/paris.demo.json").read_text(encoding="utf-8"))
        ticket = next(b for b in data["bookings"] if b["id"] == "chapelle-ticket")
        ticket["status"] = "booked"
        with ZipFile(io.BytesIO(out.export_zip(data))) as pack:
            self.assertIn("圣礼拜堂 · 已预约", pack.read("guide.html").decode())
            svg = pack.read("day-04.svg").decode()
            self.assertNotIn("No fixed booking recorded", svg)
            self.assertIn("Reservation: booked", svg)
            self.assertIn("Protect: 14:15 圣礼拜堂", pack.read("field-cards.md").decode())
            events = pack.read("trip.ics").decode().split("BEGIN:VEVENT")
            event = next(e for e in events if "SUMMARY:圣礼拜堂" in e)
            self.assertIn("TRIGGER:-PT60M", event)
        ticket["intended_date"] = "2026-09-27"
        with self.assertRaisesRegex(ValueError, "行程尚不能导出"):
            out.export_zip(data)

    def test_multiple_direct_indirect_and_unlinked_bookings(self):
        day = self.trip["days"][0]
        self.trip["bookings"][1].update(status="booked", intended_time="12:15")
        self.trip["bookings"].extend([
            {"id": "walk", "item": "Guided walk", "intended_date": day["date"],
             "intended_time": "11:15", "status": "booked"},
            {"id": "supper", "item": "Supper", "intended_date": day["date"], "status": "booked"},
        ])
        self.trip["anchors"].append({"id": "walk-slot", "name": "Walk", "date": day["date"],
                                     "booking_id": "walk", "rigidity": "soft"})
        day["items"][1]["anchor_id"] = "walk-slot"
        with ZipFile(io.BytesIO(out.export_zip(self.trip))) as pack:
            svg = pack.read("day-01.svg").decode()
            ET.fromstring(svg)
            self.assertEqual(svg.count("Reservation: booked"), 3)
            self.assertIn("11:15", svg)
            self.assertIn("Supper", svg)
            cards = pack.read("field-cards.md").decode()
            self.assertEqual(cards.count("reservation: booked"), 3)
            self.assertIn("Protect: 12:15 Market lunch", cards)
            self.assertIn("11:15", cards)
            events = pack.read("trip.ics").decode().split("BEGIN:VEVENT")
            for name in ("Riverside orientation walk", "Market lunch"):
                event = next(e for e in events if "SUMMARY:" + name in e)
                self.assertIn("TRIGGER:-PT60M", event)
                self.assertIn("Booking status: booked", event)
            self.assertNotIn("SUMMARY:Supper", "".join(events))

    def test_unverified_inventory_downgraded_without_mutating_saved_trip(self):
        ticket = self.trip["bookings"][0]
        ticket["status"] = "sold_out"
        ticket.pop("checked_at")
        with ZipFile(io.BytesIO(out.export_zip(self.trip))) as pack:
            for name in ("guide.html", "guide.md", "day-02.svg", "field-cards.md", "route-offline.html", "trip.ics", "trip.json"):
                content = pack.read(name).decode()
                self.assertNotIn("已售罄", content, name)
                self.assertNotIn("sold_out", content, name)
                self.assertIn("待复核" if name.startswith("guide.") else "needs_recheck", content, name)
            self.assertIn(ticket["source_url"], pack.read("guide.html").decode())
        self.assertEqual(ticket["status"], "sold_out")
        ticket["checked_at"] = "2030-01-15T09:00:00+00:00"
        self.assertIn("已售罄", out._document(self.trip, {}, cloud=True))
        ticket["source_url"] = ""
        self.assertIn("待复核", out._document(self.trip, {}, cloud=True))

    def test_no_coordinates_timing_and_unsafe_link(self):
        for anchor in self.trip["anchors"]:
            anchor["rigidity"] = "soft"
        for day in self.trip["days"]:
            for item in day["items"]:
                for key in ("lat", "lon", "start", "end"):
                    item.pop(key, None)
        self.trip["trip"]["title"] = "纸城 <script> & 朝阳"
        self.trip["evidence"][0]["source_url"] = "javascript:alert(1)"
        pack = ZipFile(io.BytesIO(out.export_zip(self.trip)))
        self.assertIn("day-02.svg", pack.namelist())
        self.assertTrue({"trip.kml", "trip.ics", "route.svg"}.isdisjoint(pack.namelist()))
        guide = pack.read("guide.html").decode()
        self.assertIn("暂无已定位", guide)
        self.assertIn("纸城 &lt;script&gt; &amp; 朝阳", guide)
        self.assertNotIn("javascript:", guide)

    @patch.object(out, "feishu_available", return_value=True)
    @patch.object(out, "_cli")
    def test_publish_requires_user_then_checks_readback(self, cli, available):
        self.trip["bookings"][0].update(status="sold_out", source_url="")
        created = {}
        url = "https://example.feishu.cn/docx/fake"

        def respond(args, *, content=None):
            if args[0] == "auth":
                return {"identities": {"user": {"available": True}}}
            if args[1] == "+create":
                self.assertIn("--as", args)
                self.assertEqual(args[args.index("--as")+1], "user")
                self.assertIn("<checkbox", content)
                self.assertIn("待复核", content)
                self.assertNotIn("已售罄", content)
                root = ET.fromstring("<doc>" + content + "</doc>")
                self.assertIsNotNone(root.find("whiteboard"))
                created["xml"] = content
                return {"ok": True, "identity":"user", "data":{"document":{"url":url}}}
            self.assertEqual(args[1], "+fetch")
            return {"ok":True, "data":{"document":{"content":created["xml"]}}}

        cli.side_effect = respond
        self.assertEqual(out.publish_feishu(self.trip), url)
        self.assertEqual(cli.call_count, 3)

    @patch.object(out, "feishu_available", return_value=True)
    @patch.object(out, "_cli")
    def test_bot_only_never_creates(self, cli, available):
        cli.return_value = {"identities":{"bot":{"available":True}, "user":{"available":False}}}
        with self.assertRaisesRegex(ValueError, "尚未登录"):
            out.publish_feishu(self.trip)
        cli.assert_called_once()

    @patch.object(out, "feishu_available", return_value=True)
    @patch.object(out, "_cli")
    def test_partial_publish_retains_url_and_never_retries(self, cli, available):
        url = "https://example.feishu.cn/docx/test"
        cli.side_effect = [{"identities":{"user":{"available": True}}},
                           {"ok":True, "identity":"user", "data":{"document":{"url":url}}},
                           {"data":{"document":{"content":"<p>Incomplete</p>"}}}]
        with self.assertRaisesRegex(ValueError, "文档已创建.*example.feishu.cn"):
            out.publish_feishu(self.trip)
        self.assertEqual(cli.call_count, 3)


if __name__ == "__main__":
    unittest.main()
