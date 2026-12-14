#!/usr/bin/env python3
"""Build a small, self-contained Agent Skill zip from the repository."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
KYOTO = "web/examples/kyoto"
# Package runtime files only. Never recursively archive a working installation:
# it may contain a traveler's notes, exports, .trip-studio/ or local credentials.
INCLUDE = {
    "": ("SKILL.md", "LICENSE"),
    "assets": ("trip.example.json", "kyoto.example.json", "readme-day-card.svg"),
    "scripts": ("booking_rules.py", "check_links.py", "demo.py", "export_field_pack.py", "open_studio.py",
                "package_skill.py", "render_field_cards.py", "render_route_map.py", "replan_day.py",
                "suggest_food.py", "validate_trip.py", "打开远行策划.command"),
    "bridge": ("proposal.schema.json", "providers.py", "server.py", "studio.py", "studio_edits.py",
               "studio_media.py", "studio_model.py", "studio_options.py", "studio_outputs.py", "studio_routes.py"),
    "references": ("deliverables-and-publishing.md", "quality-gates.md", "research-and-evidence.md",
                   "scheduling-and-change-control.md", "state-model.md"),
    "web": ("README.md", "cut.js", "cut.css", "geo-sheet.js", "journey.css", "studio.html", "studio.js",
            "studio.css", "index.html", "app.js", "style.css", "poi-icons.js", "studio-planning.js",
            "studio-evidence.js", "studio-editor.js"),
    "web/cut": ("CREDITS.md", "arrow-right.svg", "arrows-exchange.svg", "asterisk.svg", "chevron-down.svg",
                "chevron-right.svg", "map-pin.svg", "navigation.svg", "send.svg"),
    KYOTO: ("credits.md", "maps.json", "photos.json"),
}


def package_files() -> list[Path]:
    files = {Path(folder) / name for folder, names in INCLUDE.items() for name in names}
    for manifest in ("photos", "maps"):
        path = ROOT / KYOTO / f"{manifest}.json"
        if path.resolve() != path:
            raise ValueError(f"不能打包符号链接：{path}")
        entries = json.loads(path.read_text(encoding="utf8"))
        for key, entry in entries.items():
            name = entry["file"] if manifest == "photos" else f"{key}.webp"
            if not re.fullmatch(r"[a-z0-9-]+\.jpg|[0-9]+\.webp", name):
                raise ValueError(f"无效的示例资源名称：{name}")
            files.add(Path(KYOTO) / name)
    for relative in files:
        path = ROOT / relative
        if not path.is_file() or path.resolve() != path:
            raise ValueError(f"安装包缺少文件或包含符号链接：{relative}")
    return sorted(files)


def package(output: Path) -> list[str]:
    files = package_files()
    output = output.resolve()
    if output.is_relative_to(ROOT):
        raise ValueError("请将压缩包输出到仓库外，避免误将发布产物打入自身")
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, "w", ZIP_DEFLATED) as archive:
        for relative in files:
            path = ROOT / relative
            if relative.suffix == ".command":
                # Preserve Finder double-click even when the ZIP was built on Windows.
                info = ZipInfo.from_file(path, relative.as_posix())
                info.create_system = 3
                info.external_attr = 0o100755 << 16
                archive.writestr(info, path.read_bytes(), compress_type=ZIP_DEFLATED)
            else:
                archive.write(path, relative.as_posix())
    return [relative.as_posix() for relative in files]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="仓库外的 ZIP 路径")
    args = parser.parse_args()
    files = package(args.output)
    print(f"已打包 {len(files)} 个文件：{args.output.resolve()}")


if __name__ == "__main__":
    main()
