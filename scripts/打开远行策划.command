#!/bin/bash
# Finder entry point; explicit CLI arguments are also supported.
set -eu
here="$(cd -- "$(dirname -- "$0")" && pwd -P)"
if [ "$#" -eq 0 ]; then set -- --choose; fi
for py in "$(command -v python3 || true)" /opt/homebrew/bin/python3 /usr/local/bin/python3; do
  if [ -x "$py" ] && "$py" -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
    exec "$py" "$here/open_studio.py" "$@"
  fi
done
printf '%s\n' '远行策划需要 Python 3.10 或更新版本。请先安装 Python，再双击此文件。' >&2
exit 1
