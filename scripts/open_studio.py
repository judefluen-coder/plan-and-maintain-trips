#!/usr/bin/env python3
"""Open or resume one local Codex trip studio without keeping a terminal open."""

from __future__ import annotations

import argparse
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import webbrowser

ROOT = Path(__file__).resolve().parents[1]
URL = re.compile(r"http://127\.0\.0\.1:(\d{1,5})/web/studio\.html#token=([A-Za-z0-9_-]{32,80})\Z")

PICKER = """
on run argv
    try
        set destination to item 1 of argv
        set instruction to item 2 of argv
        set pick to button returned of (display dialog instruction with title "远行策划" buttons {"取消", "继续旅程", "新建旅程"} default button "新建旅程" cancel button "取消")
        if pick is "继续旅程" then
            set chosen to choose folder with prompt "选择原来的旅程文件夹（含 trip.json 或 .trip-studio）" default location (POSIX file destination as alias)
            return "existing:" & POSIX path of chosen
        end if
        set nameBox to display dialog "给新旅程起个名字，将保存在个人目录的 TravelPlans 中。" with title "新建旅程" default answer "" buttons {"取消", "新建并打开"} default button "新建并打开" cancel button "取消"
        return "new:" & text returned of nameBox
    on error number -128
        return ""
    end try
end run
"""


def mac_dialog(location, instruction):
    result = subprocess.run(["/usr/bin/osascript", "-", str(location), instruction],
                            input=PICKER, text=True, capture_output=True, check=True)
    return result.stdout.rstrip("\n")


def choose_project(home, ask=mac_dialog):
    """Return an existing trip, create a uniquely named empty trip, or cancel with no writes."""
    base = home / "TravelPlans"
    message = "从一份空白手册开始，或继续上次的行程。"
    while True:
        reply = ask(base if base.is_dir() else home, message)
        if not reply:
            return None
        action, _, value = reply.partition(":")
        if action == "existing":
            project = Path(value).resolve()
            existing = (project / ".trip-studio").is_dir() or (project / "trip.json").is_file()
            if existing and project != ROOT and ROOT not in project.parents:
                return project
            message = "这里不是已有的旅程。请选择含 trip.json 或 .trip-studio 的旅程文件夹。"
        elif action == "new":
            name = value.strip()
            if (not name or name.startswith(".") or "/" in name or ":" in name or
                    any(not ch.isprintable() for ch in name) or len(name.encode()) > 255):
                message = "请给旅程起一个简短、可见的文件夹名，不要包含斜杠或冒号。"
                continue
            project = base / name
            if ROOT == base.resolve() or ROOT in base.resolve().parents:
                raise ValueError("请选择 Skill 安装目录之外的旅程位置。")
            try:
                base.mkdir(exist_ok=True, parents=True)
                project.mkdir(mode=0o700)
            except FileExistsError:
                message = "这个旅程名已经存在。请换一个名字，或选择「继续旅程」打开原行程。"
            else:
                return project
        else:
            raise ValueError("无法识别旅程选择结果。")


def local_codex():
    cli = shutil.which("codex")
    if cli or sys.platform != "darwin":
        return cli
    # Finder/Terminal may not inherit the PATH of Codex's interactive shell.
    paths = [Path("/opt/homebrew/bin/codex"), Path("/usr/local/bin/codex")]
    for apps in (Path("/Applications"), Path.home() / "Applications"):
        paths.extend((apps / "Codex.app/Contents/Resources/codex",
                      apps / "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"))
    return next((str(p) for p in paths if p.is_file() and os.access(p, os.X_OK)), None)


def local_request(url, brief=None):
    match = URL.fullmatch(url)
    if not match:
        raise ValueError("无效的本机配对信息")
    port, token = match.groups()
    client = http.client.HTTPConnection("127.0.0.1", int(port), timeout=3)
    headers = {"X-Trip-Token": token, "Content-Type": "application/json"}
    try:
        if brief:
            client.request("POST", "/api/handoff", json.dumps({"brief": brief}).encode(), headers)
        else:
            client.request("GET", "/api/session", headers=headers)
        response = client.getresponse()
        value = json.loads(response.read())
        if response.status != 200:
            raise ValueError(value.get("error", "无法连接工作台"))
    finally:
        client.close()


def running(meta):
    try:
        url = json.loads((meta / "instance.json").read_text(encoding="utf8"))["url"]
        local_request(url)
        return url
    except (OSError, ValueError, KeyError, TypeError, http.client.HTTPException):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--project", type=Path, help="open this specific journey directory")
    source.add_argument("--choose", action="store_true", help="macOS: choose a new or existing journey in Finder dialogs")
    parser.add_argument("--brief-stdin", action="store_true", help="read an optional, non-sensitive handoff summary")
    parser.add_argument("--no-open", action="store_true")
    parser.add_argument("--codex-bin", help="explicit local Codex executable")
    args = parser.parse_args()
    if args.choose:
        if sys.platform != "darwin":
            parser.error("--choose 需要 macOS；在其他平台请使用 --project 指定旅程目录。")
        try:
            project = choose_project(Path.home())
        except (ValueError, OSError, subprocess.CalledProcessError) as exc:
            parser.exit(1, f"无法选择旅程：{exc}\n")
        if project is None:
            return
    else:
        project = args.project or Path.home() / "TravelPlans" / "my-trip"
    project = project.expanduser().resolve()
    if project == ROOT or ROOT in project.parents:
        parser.error("请在 Skill 安装目录外保存旅程。")
    brief = sys.stdin.read(12001).strip() if args.brief_stdin else None
    if brief and len(brief) > 12000:
        parser.error("交接摘要过长，请只保留旅行相关决定。")
    meta = project / ".trip-studio"
    meta.mkdir(mode=0o700, parents=True, exist_ok=True)
    url = running(meta)
    if not url:
        cmd = [sys.executable, str(ROOT / "bridge" / "studio.py"), "--project", str(project), "--no-open"]
        cli = args.codex_bin or local_codex()
        if cli:
            cmd += ["--codex-bin", cli]
        flags = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS} if os.name == "nt" else {"start_new_session": True}
        with (meta / "startup.log").open("a", encoding="utf8") as log:
            process = subprocess.Popen(cmd, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                       stderr=log, **flags)
        for _ in range(100):
            url = running(meta)
            if url or process.poll() is not None:
                break
            time.sleep(.1)
        if not url:
            parser.exit(1, f"无法打开旅程。请检查项目中的 trip.json 和 {meta / 'startup.log'}。\n")
    if brief:
        local_request(url, brief)
    if not args.no_open:
        webbrowser.open(url)
    print(url, flush=True)


if __name__ == "__main__":
    main()
