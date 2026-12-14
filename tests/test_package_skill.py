"""Check the installed workbench, its curated sample, and archive boundaries."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from package_skill import package, package_files  # noqa: E402


class PackageSkillTests(unittest.TestCase):
    def test_archive_has_runtime_and_only_required_demo_assets(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "trip-skill.zip"
            package(output)
            with ZipFile(output) as archive:
                names = set(archive.namelist())
                self.assertIn("SKILL.md", names)
                self.assertIn("assets/trip.example.json", names)
                self.assertIn("assets/kyoto.example.json", names)
                self.assertIn("bridge/server.py", names)
                self.assertTrue({"bridge/studio.py", "bridge/studio_model.py", "bridge/studio_outputs.py",
                                 "scripts/open_studio.py", "web/studio.html", "web/studio.js", "web/studio.css",
                                 "bridge/studio_routes.py", "bridge/studio_options.py", "web/studio-evidence.js",
                                 "web/studio-planning.js", "web/studio-editor.js", "bridge/studio_edits.py",
                                 "web/journey.css", "web/geo-sheet.js", "bridge/studio_media.py",
                                 "web/cut.js", "web/cut.css", "web/cut/send.svg", "web/cut/CREDITS.md",
                                 "web/index.html", "web/app.js", "web/poi-icons.js", "web/style.css"}.issubset(names))
                self.assertIn("scripts/validate_trip.py", names)
                self.assertIn("scripts/booking_rules.py", names)
                launcher = archive.getinfo("scripts/打开远行策划.command")
                self.assertEqual(launcher.create_system, 3)
                self.assertEqual((launcher.external_attr >> 16) & 0o777, 0o755)
                self.assertNotIn("assets/workbench-overview-v2.jpg", names)
                self.assertNotIn("web/cut/paris-4.webp", names)
                self.assertIsNone(archive.testzip())
                prefix = "web/examples/kyoto/"
                photos = json.loads(archive.read(prefix + "photos.json"))
                maps = json.loads(archive.read(prefix + "maps.json"))
                sample = json.loads(archive.read("assets/kyoto.example.json"))
                credits = archive.read(prefix + "credits.md").decode("utf8")
                self.assertEqual(set(maps), {str(i) for i in range(len(sample["days"]) + 1)})
                for sheet in maps:
                    self.assertEqual(archive.read(prefix + sheet + ".webp")[8:12], b"WEBP")
                self.assertTrue(photos)
                for photo in photos.values():
                    self.assertIn(photo["source"], credits)
                    self.assertIn(photo["file"], credits)
                    self.assertTrue(archive.read(prefix + photo["file"]).startswith(b"\xff\xd8"))

    def test_studio_runs_from_an_isolated_extraction(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "trip-skill.zip"
            install = Path(temp) / "installed"
            files = package(output)
            with ZipFile(output) as archive:
                archive.extractall(install)
            # A clean interpreter must not import modules from the developer's tree.
            smoke = """
import json, sys
from pathlib import Path
sys.path.insert(0, "bridge")
import studio
assert studio.ROOT == Path.cwd()
assert all(path.is_file() for path in studio.STATIC.values())
trip = json.loads(Path("assets/kyoto.example.json").read_text(encoding="utf8"))
journey = studio.Journey(Path.cwd().parent / "journey", "-")
state = journey.operate("import", {"example":"kyoto", "version":journey.snapshot()["version"]})
assert state["pending"]["trip"] == trip and state["trip"] is None
assert len(state["routes"]) == len(trip["days"])
pack = state["pack"]
assert len(pack["maps"]) == len(trip["days"]) + 1 and len(pack["photos"]) == 12
assert all(p["url"] in studio.STATIC for p in pack["photos"].values())
assert all(pack["base"] + key + ".webp" in studio.STATIC for key in pack["maps"])
assert pack["base"] + "credits.md" in studio.STATIC
"""
            result = subprocess.run([sys.executable, "-I", "-B", "-c", smoke], cwd=install,
                                    capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
            # Repackaging an existing installation must not pick up new private files.
            for extra in ("references/notes.md", "bridge/.trip-studio/instance.json",
                          "scripts/trip.json", "web/examples/kyoto/personal.jpg"):
                path = install / extra
                path.parent.mkdir(exist_ok=True, parents=True)
                path.touch()
            with patch("package_skill.ROOT", install.resolve()):
                self.assertEqual([p.as_posix() for p in package_files()], files)


if __name__ == "__main__":
    unittest.main()
