# HuXa Scripts

Utility scripts for working with HuXa's JSONL data files locally.

## Scripts

### dev_server.sh

Start the backend (port 8000) and Expo dev server for local development. Sets up the venv automatically on first run. Data is stored in `/tmp/huxa_dev/` so it won't touch production files.

```bash
./05_scripts/dev_server.sh          # Backend + Expo (iOS/Android — press i for simulator)
./05_scripts/dev_server.sh --web    # Backend + Expo web (http://localhost:8081)
```

Loads `OPENAI_API_KEY` from `02_backend/.env`. Disables auth (empty `HUXA_AUTH_TOKEN`, so neither the backend nor the app needs a token) and overrides data paths to `/tmp/huxa_dev/`. Auto-detects your Mac's LAN IP so all clients (browser, simulator, iPhone on the same WiFi) connect to the local backend. Requires Python 3.13.

### summarize_day.py

Print a summary of all events for a given date — counts by type and a list of entries.

```bash
python summarize_day.py /path/to/events.jsonl 2026-02-14
```

### export_jsonl.py

Export events with optional filtering by type and/or date.

```bash
python export_jsonl.py /path/to/events.jsonl --type Intervention
python export_jsonl.py /path/to/events.jsonl --since 2026-02-01
python export_jsonl.py /path/to/events.jsonl --type Symptom --since 2026-02-01
```

Output is JSONL to stdout, so you can pipe it to a file or `jq`.

### import_diary.py

Batch-import Obsidian diary `.md` files into `diary.jsonl` format. Uses OpenAI (`gpt-4o-mini`) to extract structured fields from free-form markdown.

Requires `OPENAI_API_KEY` in the environment.

```bash
python import_diary.py /path/to/obsidian/diary/ -o diary_import.jsonl
```

The output file can then be appended to the production diary:

```bash
cat diary_import.jsonl >> /var/lib/huxa/diary.jsonl
```

### migrate_diary_to_sleep.py

One-off move of the old diary questions that belong to the night: `hip_pain` and the 1–10 `sleep` rating. For each diary date it appends a Sleep event version with `metrics.hip_pain` and `metrics.sleep_quality` (a new event at 08:00Z when that day has none, marked `meta.source: "diary"`), keeps values already on the event, and adds the `hip_pain` and `stomach` fields to the Sleep category. Diary lines are left as they are. Safe to run twice.

```bash
python3 migrate_diary_to_sleep.py --data-dir /var/lib/huxa --dry-run
sudo -u huxa python3 migrate_diary_to_sleep.py --data-dir /var/lib/huxa
```

### read_events.sh

Quick one-liner to pretty-print `events.jsonl` with `jq`.

```bash
bash read_events.sh
```

### build_desktop.sh

Build the HuXa desktop application using Tauri. First builds the Expo web frontend into `08_app/dist/`, then compiles the native macOS app with `cargo tauri build`.

```bash
./05_scripts/build_desktop.sh              # Full build (Expo web + Tauri)
./05_scripts/build_desktop.sh --skip-web   # Skip Expo web build (use existing dist/)
```

Requires Rust/Cargo and the Tauri CLI (`cargo install tauri-cli`). The built app and installer end up in `09_desktop/src-tauri/target/release/bundle/`.

### setup_shortcuts.sh

Creates convenience symlinks in `~/huxa/` pointing to the server's runtime directories (`/opt/huxa`, `/var/lib/huxa`, `/var/log/huxa`, `/etc/huxa`). Run once on the Ubuntu server after deployment.

```bash
bash setup_shortcuts.sh
```

### workflow.conf, hooks.sh

The phone workflow scripts below (`preview.sh`, `deploy.sh`, `remote_control.sh`, `prod.sh`, `claude_settings.sh`, the `server_*` scripts, `lib.sh`, `defaults.sh`, `merge_settings.py`) and their nginx, systemd and sudo files are rendered from the kit in the `claude-skills` repo (`phone-dev-workflow/templates/init.sh`). `workflow.conf` holds huxa's names and paths, `hooks.sh` the huxa-specific build, bootstrap and preview data steps. Change those two, or the kit, never the rendered copies; `update kit` in the integrator session re-renders. `.kit-version` records the kit commit used.

### server_check.sh

Read-only health check of the phone workflow on the server, one ok or MISSING line per dependency, each MISSING with the setup step in `01_docs/phone-workflow.md` that fixes it.

```bash
ssh huxadev@huxa /opt/huxa/05_scripts/server_check.sh
```

### server_dev_setup.sh

One-time preparation of the production server for on-server feature development (Claude Code driving worktrees and previews on the box itself). Installs node 22, tmux and a 2 GB swap file, creates the `huxadev` user that owns `/opt/huxa` and `/opt/huxa-dev/` (worktree parent), installs the shared `08_app/node_modules`, runs an Expo export as a memory smoke test, and generates an ssh key to add as a GitHub deploy key with write access. Idempotent; needs a t3.medium or larger.

```bash
ssh huxa 'sudo bash -s' < 05_scripts/server_dev_setup.sh
```

### server_preview_setup.sh

One-time server setup for preview environments, run after `server_dev_setup.sh`. Creates `/var/lib/huxa-preview/` for `huxadev`, writes `/etc/huxa/preview.env` with the auth token and OpenAI key copied from the production unit, installs the `huxa-preview@` systemd user unit and the `huxa-preview` nginx site, and prints the origin certificate's names so you can check it covers `*.huxa.is`. Idempotent.

```bash
ssh huxa 'sudo bash -s' < 05_scripts/server_preview_setup.sh
```

### preview.sh

Runs on the server as `huxadev`. Serves a worktree at `/opt/huxa-dev/<topic>` as `https://dev-<topic>.huxa.is`: builds its web app into `/var/lib/huxa-preview/<topic>/www`, seeds the preview's data with a copy of the production JSONL files (first run only, attachments excluded), and starts its backend as the `huxa-preview@<topic>` user unit on a unix socket. The nginx config is static, so no reload is needed. The topic defaults to the current directory name when run inside a worktree.

```bash
cd /opt/huxa-dev/<topic> && /opt/huxa/05_scripts/preview.sh up    # prints the URL
cd /opt/huxa-dev/<topic> && /opt/huxa/05_scripts/preview.sh bootstrap   # shares node_modules and the venv into a new worktree
/opt/huxa/05_scripts/preview.sh list
/opt/huxa/05_scripts/preview.sh down <topic>                       # stops the backend, deletes the preview data
/opt/huxa/05_scripts/preview.sh remove [--force] <topic>           # down, then removes the worktree and its branch
/opt/huxa/05_scripts/preview.sh clean <dir>                        # deletes a build dir listed in CLEAN_DIRS (none yet)
```

### prod.sh

Runs on the server as `huxadev`. Looks at production without changing it: `log [since]` prints the `huxa` service log, a day by default, through the `huxa-log` helper and its sudo rule. `query` needs `PROD_DB` in `workflow.conf`, which huxa does not set (there is no database).

```bash
/opt/huxa/05_scripts/prod.sh log
/opt/huxa/05_scripts/prod.sh log "3 days ago"
```

### claude_settings.sh

Run by the user as `huxadev`, not by a session. Merges `claude-user-settings.json` (auto mode and the rules for its safety check) into `~/.claude/settings.json`, because Claude Code ignores both in the repo's `.claude/settings.json`. Other keys in the user file are kept, the previous version is saved as `settings.json.bak`. `--check` only says whether the file is up to date.

```bash
ssh huxadev@huxa /opt/huxa/05_scripts/claude_settings.sh
```

### server_ship_setup.sh

One-time server setup for deploying from the box: installs `04_infrastructure/sudo/huxa-activate` and `huxa-log` to `/usr/local/sbin/` and the sudoers rules that let `huxadev` run them, nothing else, as root. Re-run after changing anything under `04_infrastructure/sudo/`.

```bash
ssh huxa 'sudo bash -s' < 05_scripts/server_ship_setup.sh
```

### deploy.sh

Runs on the server as `huxadev` from a clean `/opt/huxa` on main. Builds the web app with a cleared Metro cache, commits `08_app/dist` if it changed, installs backend requirements, refreshes the preview unit, runs the root half (`huxa-activate`: nginx sites, reload, backend restart) through sudo, pushes main and checks `/health`. `fab deploy` on the Mac pushes and calls it; the phone workflow's "ship it" calls it directly. `--pull` fast-forwards main from origin first, for a deploy of what was pushed from elsewhere. Claude sessions on the server run it without a prompt when a ship or deploy was asked for; auto mode decides, and it never runs from a worktree.

```bash
cd /opt/huxa && 05_scripts/deploy.sh
cd /opt/huxa && 05_scripts/deploy.sh --pull
```

### remote_control.sh

Runs on the server as `huxadev`. Keeps the Claude Code Remote Control server alive inside the `huxa` tmux session: `start` (default) creates the tmux session if needed and launches `claude remote-control` in same-dir spawn mode with the `huxa` name prefix, `restart` and `stop` do what they say, `status` reports both and whether the server is connected or waiting for an answer on its screen, `enable` also starts it at every boot through the `huxa-remote-control` systemd user unit. From the Mac: `ssh huxadev@huxa /opt/huxa/05_scripts/remote_control.sh restart`.
