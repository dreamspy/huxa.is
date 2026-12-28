#!/usr/bin/env bash
# Put the auto-mode half of the workflow's Claude Code settings into the dev
# user's ~/.claude/settings.json. Claude Code ignores defaultMode "auto" and the
# whole autoMode block in a repo's .claude/settings.json, so a checkout cannot
# loosen its own rules; only the user file counts. The allow, ask and deny lists
# do work in the repo and stay there.
#   claude_settings.sh           merge claude-user-settings.json into the user file
#   claude_settings.sh --check   say whether it is up to date, change nothing
# Run it yourself, as the dev user; sessions are asked before they may. Other
# keys and rules in the user file are kept. Safe to re-run. Sessions started
# afterwards use the new settings.

set -euo pipefail
. "$(dirname "$(readlink -f "$0")")/lib.sh"

kit_json="$kit_dir/claude-user-settings.json"
settings="$HOME/.claude/settings.json"
manifest="$HOME/.claude/.settings-kit-$PROJECT.json"
[ -f "$kit_json" ] || die "no $kit_json; render the project with init.sh and pull"
command -v python3 >/dev/null || die "python3 is missing: sudo apt-get install python3"

merge() { python3 "$kit_dir/merge_settings.py" "$kit_json" "$1" "$2"; }

case "${1:-}" in
    --check)
        tmp=$(mktemp -d)
        trap 'rm -r "${tmp:?}"' EXIT
        if [ -f "$settings" ]; then cp "$settings" "$tmp/settings.json"; fi
        if [ -f "$manifest" ]; then cp "$manifest" "$tmp/manifest.json"; fi
        merge "$tmp/settings.json" "$tmp/manifest.json" >/dev/null
        # Compared as data: key order and layout do not matter.
        if python3 - "$settings" "$tmp/settings.json" <<'PY'
import json, sys
try:
    with open(sys.argv[1]) as f:
        now = json.load(f)
except FileNotFoundError:
    now = None
with open(sys.argv[2]) as f:
    sys.exit(now != json.load(f))
PY
        then
            echo "up to date: $settings"
        else
            echo "out of date: $settings"
            exit 1
        fi
        ;;
    "")
        need_dev_user
        mkdir -p "$HOME/.claude"
        if [ -f "$settings" ]; then cp "$settings" "$settings.bak"; fi
        kept=$(merge "$settings" "$manifest")
        echo "written: $settings"
        if [ -f "$settings.bak" ]; then echo "previous version: $settings.bak"; fi
        if [ -n "$kept" ]; then
            echo "not from this project's kit:"
            printf '%s\n' "$kept" | sed 's/^/  /'
        fi
        ;;
    *) sed -n '7,8p' "$0" >&2; exit 1 ;;
esac
