"""Standalone travel workbench entry, tested without native dialogs or any model calls."""

from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import open_studio as launcher


class StudioLauncherTests(unittest.TestCase):
    def test_cancel_does_not_create_even_the_base_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            self.assertIsNone(launcher.choose_project(home, Mock(return_value="")))
            self.assertEqual(list(home.iterdir()), [])

    def test_new_then_resume_without_replacing_an_existing_journey(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            where = launcher.choose_project(home, Mock(return_value="new:纸岛 两日"))
            self.assertEqual(where, home / "TravelPlans" / "纸岛 两日")
            meta = where / ".trip-studio"
            meta.mkdir()
            state = meta / "conversation.json"
            state.touch()
            dialog = Mock(side_effect=["new:纸岛 两日", f"existing:{where}"])
            self.assertEqual(launcher.choose_project(home, dialog), where.resolve())
            self.assertTrue(state.exists())
            self.assertIn("已经存在", dialog.call_args.args[1])

    def test_traversal_and_non_journey_rejected_without_writes(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            dialog = Mock(side_effect=["new:../cannot", f"existing:{home}", ""])
            self.assertIsNone(launcher.choose_project(home, dialog))
            self.assertEqual(list(home.iterdir()), [])

    def test_codex_prefers_path_and_falls_back_on_macos(self):
        with patch.object(launcher.shutil, "which", return_value="/chosen/codex"):
            self.assertEqual(launcher.local_codex(), "/chosen/codex")
        bundled = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"
        with patch.object(launcher.shutil, "which", return_value=None), patch.object(launcher.sys, "platform", "darwin"), \
                patch.object(Path, "is_file", lambda p: str(p) == bundled), patch.object(launcher.os, "access", return_value=True):
            self.assertEqual(launcher.local_codex(), bundled)
