import json
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "bridge"))
import studio_model as model


class StudioModelTests(unittest.TestCase):
    def test_progress_is_observed_and_never_repeats_cli_content(self):
        def respond(argv, **kwargs):
            self.assertIn("--json", argv)
            output = Path(argv[argv.index("--output-last-message") + 1])
            output.write_text(json.dumps({"kind":"answer","reply":"ok","payload_json":None}))
            stream = kwargs["stdout"]
            stream.write(b'not json\n{"type":"turn.started"}\n')
            stream.write(b'{"type":"item.started","item":{"type":"web_search","query":"private"}}\n')
            stream.write(b'{"type":"item.completed","item":{"type":"agent_message","text":"private"}}\n')
            stream.write(b'{"type":"turn.completed"}\n')
            return SimpleNamespace(returncode=0, stderr="")
        stages = []
        with patch.object(model.subprocess, "run", side_effect=respond):
            model.run_turn("local-codex", None, [], "private", None, progress=stages.append)
        self.assertEqual(stages, ["正在启动本机 Codex", "Codex 正在规划", "已发起网页检索 · 1 次", "正在读取规划结果"])

    def test_compact_prompt_keeps_user_constraints_latest_outline_and_current_tickets(self):
        def outline(name):
            return {"role":"assistant","content":"已预览","outline":{"days":[{"title":name,"items":["河岸散步"]}]}}
        history = [outline("过时预览"), {"role":"user","content":"不要早起"}, outline("新预览")]
        prompt = model.prompt_for(None, history, "排路线", None, canvas=True)
        self.assertIn("新预览", prompt)
        self.assertNotIn("过时预览", prompt)
        self.assertIn("不要早起", prompt)
        self.assertNotIn("Paula Rego House of Stories", prompt)
        trip = {"bookings":[{"id":"confirmed-slot","status":"booked"}]}
        revised = model.prompt_for(trip, history, "改午餐", "2027-04-12")
        self.assertIn("confirmed-slot", revised)
        self.assertIn("2027-04-12", revised)
        self.assertIn("不要早起", revised)
        self.assertNotIn("新预览", revised)
        self.assertLess(len(revised), 22000)

    def test_clarification_uses_conversation_without_local_mutation_tools(self):
        def respond(argv, **kwargs):
            self.assertEqual(argv[0], "local-codex")
            self.assertIn("--search", argv)
            self.assertEqual(argv[argv.index("--sandbox") + 1], "read-only")
            self.assertIn("--ignore-user-config", argv)
            self.assertIn("mcp_servers={}", argv)
            self.assertIn("shell_tool", argv)
            self.assertNotEqual(Path(kwargs["cwd"]).resolve(), ROOT)
            self.assertIn("我不能爬山", kwargs["input"])
            self.assertIn("下雨呢", kwargs["input"])
            self.assertNotIn("我不能爬山", argv)
            self.assertIn("schema_version", kwargs["input"])
            result_file = Path(argv[argv.index("--output-last-message") + 1])
            result_file.write_text('{"kind":"answer","reply":"改为室内。","payload_json":null}')
            return SimpleNamespace(returncode=0, stderr="")
        with patch.object(model.subprocess, "run", side_effect=respond):
            result = model.run_turn("local-codex", None, [{"role": "user", "content": "我不能爬山"}], "下雨呢", None)
        self.assertEqual(result, {"reply": "改为室内。", "trip": None})

    def test_full_plan_and_cross_day_revision_preserve_untouched_data(self):
        original = {"trip": {"title": "测试"}, "bookings": [{"id": "keep"}], "days": [
            {"date": "2027-05-01", "title": "A"}, {"date": "2027-05-02", "title": "B"},
            {"date": "2027-05-03", "title": "C"}]}
        new = model.unpack({"kind": "create", "reply": "草案", "payload_json": json.dumps(original)}, None)
        self.assertEqual(new["trip"], original)
        proposal = {"set": {"decisions": [{"id": "swap"}]}, "replace_days": [
            {"date": "2027-05-01", "title": "B"}, {"date": "2027-05-02", "title": "A"}]}
        updated = model.unpack({"kind": "revise", "reply": "对调", "payload_json": json.dumps(proposal)}, original)["trip"]
        self.assertEqual([day["title"] for day in updated["days"]], ["B", "A", "C"])
        self.assertEqual(updated["bookings"], original["bookings"])
        self.assertEqual(original["days"][0]["title"], "A")
        self.assertNotIn("decisions", original)

    def test_canvas_button_requires_structured_result_or_clarification(self):
        def clarify(argv, **kwargs):
            schema = json.loads(Path(argv[argv.index("--output-schema") + 1]).read_text())
            self.assertEqual(schema["properties"]["kind"]["enum"], ["create", "outline", "clarify"])
            self.assertIn("never invent a calendar date", kwargs["input"])
            output = Path(argv[argv.index("--output-last-message") + 1])
            output.write_text(json.dumps({"kind": "clarify", "reply": "哪天出发？", "payload_json": None}))
            return SimpleNamespace(returncode=0, stderr="")

        with patch.object(model.subprocess, "run", side_effect=clarify):
            result = model.run_turn("local-codex", None, [], "生成行程画布：海边度假", None, canvas=True)
        self.assertEqual(result, {"reply": "哪天出发？", "trip": None})
        with self.assertRaises(ValueError):
            model.unpack({"kind": "answer", "reply": "只是文字行程", "payload_json": None}, None, canvas=True)

    def test_outline_works_in_canvas_and_chat_but_never_replaces_a_dated_trip(self):
        outline = {"days": [{"title": "河岸散步", "items": ["蓝桥", "河畔长椅"]}]}
        def envelope(data):
            return {"kind": "outline", "reply": "这是尚未定日期的路线。", "payload_json": json.dumps(data)}
        for canvas in (True, False):
            result = model.unpack(envelope(outline), None, canvas=canvas)
            self.assertIsNone(result["trip"])
            self.assertEqual(result["outline"], outline)
        for invalid in ({"days":[]}, {"days":[{"date":"2030-01-01", **outline["days"][0]}]},
                        {"days":[{"title":"河边", "items":[" "]}]}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                model.unpack(envelope(invalid), None)
        with self.assertRaises(ValueError):
            model.unpack(envelope(outline), {"days":[]}, canvas=True)
        prompt = model.prompt_for(None, [{"role":"assistant", "content":"已更新", "outline":outline}],
                                  "日期定了", None)
        self.assertIn("蓝桥", prompt)

    def test_rejects_inconsistent_or_ambiguous_model_edits(self):
        old = {"days": [{"date": "2030-01-01"}]}
        for change in ({"replace_days": [{"date": "2029-01-01"}]},
                       {"set": {"days": []}, "replace_days": [old["days"][0]]},
                       {"replace_days": 1}, {"replace_days": old["days"] * 2}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                model.unpack({"kind": "revise", "reply": "x", "payload_json": json.dumps(change)}, old)
        with self.assertRaises(ValueError):
            model.unpack({"kind": "create", "reply": "x", "payload_json": "{}"}, old)

    def test_never_exposes_cli_logs_on_failure(self):
        with patch.object(model.subprocess, "run", return_value=SimpleNamespace(returncode=1, stderr="secret example 401")):
            with self.assertRaisesRegex(RuntimeError, "Codex 登录") as failure:
                model.run_turn("codex", None, [], "test", None)
        self.assertNotIn("secret", str(failure.exception))
