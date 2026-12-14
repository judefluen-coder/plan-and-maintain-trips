"""Exercise Wikimedia matching without contacting the public APIs."""

import json
import sys
import unittest
from pathlib import Path
from unittest.mock import call, patch
from urllib.parse import parse_qs, quote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bridge"))
import studio_media as media


class StudioMediaTests(unittest.TestCase):
    def setUp(self):
        self.item = dict(name="清水寺", lat=34.99483, lon=135.785002, address="private address",
                         note="secret", start="09:45", booking_id="not-for-sharing")
        self.point = dict(lat=34.995, lon=135.785, primary=True, globe="earth")
        self.page = dict(ns=0, title="Kiyomizu-dera", coordinates=[self.point], pageimage="Kiyomizu.jpg",
                         langlinks=[dict(lang="zh", title="清水寺")])
        self.path = "/wikipedia/commons/thumb/3/3c/Kiyomizu.jpg/960px-Kiyomizu.jpg"
        self.info = dict(mime="image/jpeg", thumburl="https://thumb.wikimedia.org" + self.path + "?utm=test",
                         extmetadata={"Artist": {"value": '<a href="//example.org">Jordy Meow</a>'},
                                      "LicenseShortName": {"value": "CC BY-SA 3.0"}})
        self.files = [dict(imageinfo=[self.info])]

    @patch.object(media.http.client, "HTTPSConnection")
    def test_geo_sends_only_coarse_point_and_uses_local_name_not_nearest_page(self, connect):
        response = connect.return_value.getresponse.return_value
        response.status = 200
        nearby = dict(self.page, title="Other", langlinks=[], coordinates=[dict(self.point, lat=34.99483)])
        response.read.side_effect = [json.dumps({"query": {"pages": pages}}).encode()
                                     for pages in ([nearby, self.page], self.files)]
        self.assertEqual(media.lookup_photo(self.item), {
            "url": "https://upload.wikimedia.org" + self.path, "title": "Kiyomizu-dera",
            "source": "https://commons.wikimedia.org/wiki/File:Kiyomizu.jpg",
            "credit": "Jordy Meow · CC BY-SA 3.0",
        })
        self.assertEqual(connect.call_args_list, [call("en.wikipedia.org", timeout=5),
                                                  call("commons.wikimedia.org", timeout=5)])
        first, second = connect.return_value.request.call_args_list
        query = parse_qs(urlsplit(first.args[1]).query)
        self.assertEqual(query["ggscoord"], ["34.995|135.785"])
        self.assertEqual(parse_qs(urlsplit(second.args[1]).query)["titles"], ["File:Kiyomizu.jpg"])
        for private in ("secret", "private", "not-for-sharing", "09%3A45", quote("清水寺"), "34.99483"):
            self.assertNotIn(private, str(connect.mock_calls))
        self.assertEqual(connect.return_value.close.call_count, 2)

    @patch.object(media, "_query")
    def test_title_references_send_no_coordinates(self, query):
        self.page.update(title="清水寺", langlinks=[])
        for ref in ("ja:清水寺", "https://ja.wikipedia.org/wiki/" + quote("清水寺")):
            query.reset_mock()
            query.side_effect = [[self.page], self.files]
            photo = media.lookup_photo(dict(self.item, wikipedia=ref))
            self.assertEqual(photo["title"], "清水寺")
            article, _ = query.call_args_list
            self.assertEqual(article.args, ("ja.wikipedia.org",))
            self.assertEqual(article.kwargs["titles"], "清水寺")
            self.assertNotIn("ggscoord", article.kwargs)

    @patch.object(media, "_query")
    def test_no_network_for_private_invalid_or_unlocated_stops(self, query):
        for overrides in (dict(lat=None), dict(lon=181), dict(lat=float("nan")), dict(lon=True),
                          dict(lat=0, lon=0), dict(name=""), dict(private=True), dict(icon="hotel"),
                          dict(name="回酒店"), dict(category="lodging"), dict(wikipedia="ja:File:ABC"),
                          dict(wikipedia="https://ja.wikipedia.org@localhost/wiki/X"),
                          dict(wikipedia="https://ja.wikipedia.org/wiki/Foo%2fBar"),
                          dict(wikipedia="https://ja.wikipedia.org/wiki/" + quote("私人住址")),
                          dict(wikipedia="https://ja.wikipedia.org/wiki/ABC?secret"),
                          dict(wikipedia="http://en.wikipedia.org/wiki/ABC"),
                          dict(wikipedia="en:ABC|DEF"), dict(wikipedia="xyz:ABC")):
            with self.subTest(**overrides):
                self.assertIsNone(media.lookup_photo(dict(self.item, **overrides)))
        query.assert_not_called()

    @patch.object(media, "_query")
    def test_no_guess_on_bad_or_ambiguous_match(self, query):
        for pages in ([], [self.page, self.page], [dict(self.page, langlinks=[])],
                      [dict(self.page, pageimage="icon.svg")], [dict(self.page, coordinates=[])],
                      [dict(self.page, coordinates=[dict(self.point, lon=135.79)])],
                      [dict(self.page, coordinates=[dict(self.point, primary=False)])]):
            with self.subTest(pages=pages):
                query.reset_mock()
                query.return_value = pages
                self.assertIsNone(media.lookup_photo(self.item))
                query.assert_called_once()
        query.return_value = [self.page]
        self.assertIsNone(media.lookup_photo(dict(self.item, wikipedia="ja:清水寺")))

    @patch.object(media, "_query")
    def test_refuse_unknown_origins_mismatched_files_and_incomplete_credits(self, query):
        for overrides in (dict(thumburl="https://upload.wikimedia.org.evil.com" + self.path),
                          dict(thumburl="http://upload.wikimedia.org" + self.path),
                          dict(thumburl=self.info["thumburl"].replace("Kiyomizu", "Other")),
                          dict(mime="image/svg+xml"), dict(extmetadata={}),
                          dict(extmetadata={"Artist": {"value": "Unknown"}}),
                          dict(extmetadata={"LicenseShortName": {"value": "CC BY-SA 3.0"}}),
                          dict(extmetadata={"Artist": {"value": "Alice"},
                                            "LicenseShortName": {"value": "Fair use"}})):
            with self.subTest(**overrides):
                query.side_effect = [[self.page], [dict(imageinfo=[dict(self.info, **overrides)])]]
                self.assertIsNone(media.lookup_photo(self.item))

    @patch.object(media.http.client, "HTTPSConnection")
    def test_no_redirect_no_unbounded_reads_and_no_network_errors_escape(self, connect):
        response = connect.return_value.getresponse.return_value
        for status in (302, 429, 500):
            response.status = status
            self.assertIsNone(media.lookup_photo(self.item))
        response.read.assert_not_called()
        response.status = 200
        response.read.side_effect = [TimeoutError("secret"), b"bad JSON", b"{}", b"x" * (media._max_bytes + 1)]
        for _ in range(4):
            self.assertIsNone(media.lookup_photo(self.item))
        self.assertEqual(response.read.call_args_list, [call(media._max_bytes + 1)] * 4)
        self.assertEqual(connect.call_count, 7)
        self.assertEqual(connect.return_value.close.call_count, 7)


if __name__ == "__main__":
    unittest.main()
