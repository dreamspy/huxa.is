#!/usr/bin/env python3
"""Merge the kit's Claude Code settings into a settings.json.

    merge_settings.py <kit.json|-> <settings.json> <manifest.json>

Used for two files: init.sh merges the permission lists into the project's
.claude/settings.json, and claude_settings.sh merges defaultMode and autoMode
into the dev user's ~/.claude/settings.json, the only place where they count.

The kit owns the rules it generates; everything else in the file is the
project's and is kept: rules added by hand or by /fewer-permission-prompts,
and keys the kit knows nothing about. The manifest is what the kit wrote last
time. It is how a rule the kit no longer generates (a path changed in
workflow.conf) is told from a rule of the project's own, so the first is
dropped and the second kept. The same goes for a key the kit stopped writing.
Prints one line per kept rule.
"""
import json
import sys

LISTS = [
    ("permissions", "allow"),
    ("permissions", "ask"),
    ("permissions", "deny"),
    ("permissions", "additionalDirectories"),
    ("autoMode", "environment"),
    ("autoMode", "hard_deny"),
]


def load(path):
    try:
        with open(path) as f:
            return json.load(f)
    except FileNotFoundError:
        return None


def items(doc, section, key):
    return ((doc or {}).get(section) or {}).get(key) or []


def main():
    kit_path, settings_path, manifest_path = sys.argv[1:4]
    kit = json.load(sys.stdin) if kit_path == "-" else load(kit_path)
    current = load(settings_path) or {}
    previous = load(manifest_path)

    merged = {}
    for section in list(kit) + [k for k in current if k not in kit]:
        if section in kit and isinstance(kit[section], dict):
            merged[section] = dict(kit[section])
            for key, value in (current.get(section) or {}).items():
                merged[section].setdefault(key, value)
        elif section in kit:
            merged[section] = kit[section]
        else:
            merged[section] = current[section]

    for section, key in LISTS:
        mine = items(kit, section, key)
        was_mine = items(previous, section, key)
        own = [x for x in items(current, section, key) if x not in mine and x not in was_mine]
        if mine or own:
            merged.setdefault(section, {})[key] = mine + own
        elif was_mine and section in merged:
            merged[section].pop(key, None)
        for x in own:
            print(f"{section}.{key}: {x}")

    # Single values the kit wrote last time and no longer writes.
    for section, was in (previous or {}).items():
        if not isinstance(was, dict) or not isinstance(merged.get(section), dict):
            continue
        for key, value in was.items():
            if isinstance(value, list) or key in (kit.get(section) or {}):
                continue
            if merged[section].get(key) == value:
                del merged[section][key]
        if not merged[section]:
            del merged[section]

    old_mode = (current.get("permissions") or {}).get("defaultMode")
    new_mode = (kit.get("permissions") or {}).get("defaultMode")
    if new_mode and old_mode and old_mode != new_mode:
        print(f"permissions.defaultMode was {old_mode}, now {new_mode}: the workflow needs it")

    with open(settings_path, "w") as f:
        json.dump(merged, f, indent=2)
        f.write("\n")
    with open(manifest_path, "w") as f:
        json.dump(kit, f, indent=2)
        f.write("\n")


if __name__ == "__main__":
    main()
