# HuXa

**Server:** huxa.is

A personal event-sourced logging engine designed to become an AI-augmented second brain.

## Vision

HuXa captures life events — interventions, symptoms, decisions, diary entries — as an append-only stream. Over time, this stream becomes the substrate for pattern recognition, trend analysis, and AI-driven insight generation.

The goal is not to build yet another notes app. HuXa is a structured event log with a clear migration path toward AI augmentation and richer clients.

## Core Philosophy

### Event Sourcing

Every log entry is an immutable event. Events are never edited or deleted — only new events are appended. This creates a truthful, auditable timeline that is trivially replayable and analyzable.

### JSONL as Storage

In v1, all events are stored in a single append-only JSONL file (`events.jsonl`). Each line is a self-contained JSON object.

Why JSONL:
- Human-readable and greppable
- Trivially parseable by any language or tool
- Works with `jq`, `grep`, `awk`, Python, Claude CLI, Gemini CLI
- No server dependency — the file *is* the database
- Append-only writes are atomic on most filesystems
- Perfect for Syncthing-based sync to local machines

### UTC Timestamps

All timestamps are ISO 8601 UTC (with `Z` suffix). No local timezone is stored. The client generates `client_timestamp` at event creation time; the server stamps `received_at` on receipt.

This avoids timezone ambiguity, simplifies analysis, and ensures correctness across devices and locations.

### Append-Only Rule

Raw events are never modified. If correction is needed, a new corrective event is appended. Derived data (summaries, aggregations) lives in a separate directory and can always be regenerated from the raw stream.

## Event Schema (v1)

```json
{
  "id": "uuid-v4",
  "client_timestamp": "2026-02-14T10:30:00Z",
  "received_at": "2026-02-14T10:30:01Z",
  "type": "category key (user-defined; defaults: Event, Intervention, Symptom, Decision, Thought, Sleep)",
  "text": "Took 200mg magnesium glycinate",
  "metrics": {},
  "meta": { "version": 1 }
}
```

### Categories

The `type` field holds a category key. Categories are user-defined and managed in the app (add, toggle on/off, reorder, delete) via `GET/PUT /categories`. They live in `/var/lib/huxa/categories.json`, separate from the event stream. Toggling a category off hides it temporarily; deleting removes it from the list. Neither affects historical events, which store the type string directly.

Each category can define structured **fields** (types: `scale` 1–10, `number`, `duration`, `boolean`, `text`), also managed in the app. When logging, the fields render as inputs and their values are stored in the event's `metrics` object, e.g. `{ "sleep_hours": 7.5, "sleep_score": 85, "mag_glycine": true }`. A `duration` field is entered with two taps, an hour button (1–12) and a quarter-hour button (:00, :15, :30, :45), and stored as decimal hours, so 7:30 is `7.5`; an existing `number` field switches to HH:MM by tapping its type under Manage Categories.

The default Sleep category is the sleep log. It has seven fields: `sleep_score` (number, 0–100) and `sleep_hours` (duration, entered as HH:MM), both read off the Apple Watch and first in the form, then `sleep_quality`, `rested`, `hip_pain` and `stomach` (hip pain and stomach in the night, scale 1–10) and `dreams` (text); the comment goes in the event `text`. "Fill from Health screenshot" on the form takes a screenshot of the Health app's Sleep screen and fills in the score and time asleep (rounded to the nearest 15 minutes); the rest is filled in by hand. Defaults only apply when `categories.json` does not exist yet, so an existing install adds the fields under Manage Categories › Sleep.

## Architecture

### Server Runtime Layout

HuXa follows Linux filesystem conventions:

| Path | Purpose |
|---|---|
| `/opt/huxa/` | Application code (git repo deployed here) |
| `/var/lib/huxa/` | Data: `events.jsonl`, `categories.json` + `derived/` |
| `/var/log/huxa/` | Service logs |
| `/etc/huxa/` | Configuration files |

Code and data are strictly separated. The event file never lives inside the repo.

### Stack

- **Backend:** FastAPI + Uvicorn
- **Process management:** systemd
- **Reverse proxy:** Nginx
- **CDN/DNS:** Cloudflare
- **Server:** AWS EC2 (Ubuntu 22.04)
- **Frontend:** Expo (React Native) — iOS, Android, and web from a single codebase
- **Desktop:** Tauri — native macOS app wrapping the Expo web build
- **Sync:** Syncthing (server → Mac)

### systemd → Uvicorn

Uvicorn runs as a systemd service, ensuring automatic restarts, log management via journald, and proper process lifecycle. No Docker, no container orchestration — just a process on a Linux box.

### Sync Strategy

In phase 1, `/var/lib/huxa/` is synced to a Mac via Syncthing. This enables:
- Local analysis with Claude CLI
- Local analysis with Gemini CLI
- Custom Python scripts against the raw JSONL
- Offline access to the full event history

The file-based design makes this sync trivial.

### Nginx + Cloudflare

Nginx terminates TLS locally and proxies to Uvicorn. Cloudflare sits in front for DNS, DDoS protection, and caching. Cloudflare Zero Trust is planned for future access control.

## Authentication

Phase 1 uses simple bearer token authentication. This is intentionally minimal — the system is single-user and sits behind Cloudflare.

On web the app keeps the token in a cookie on the parent domain as well as in local storage, so one login covers `huxa.is` and every `dev-<topic>.huxa.is` preview. Native stores it on the device only.

Locally, `dev_server.sh` runs the backend with an empty `HUXA_AUTH_TOKEN`, which disables auth: requests need no token and the app skips the token screen. `GET /health` reports `auth_required` so clients can tell which mode the server is in.

## AI Roadmap

1. **Phase 1 (current):** Structured event capture + Syncthing sync for local AI analysis
2. **Phase 2:** Server-side daily/weekly summaries generated from the event stream
3. **Phase 3:** Pattern detection and trend alerts
4. **Phase 4:** Conversational interface over the event history

## Database Migration Path

HuXa is designed so that migrating from JSONL to PostgreSQL is straightforward when scale demands it. The event schema maps directly to a single table. The append-only discipline means no complex migration of mutable state. This migration is not planned for v1.

## Development

See [01_docs/development.md](01_docs/development.md) for the full dev workflow — running locally, testing in browser/simulator/iPhone, making changes, and deploying.

### From the phone

Features can be requested, previewed and shipped without the Mac. Claude Code runs on the server as a Remote Control server inside tmux; the Claude app starts sessions against it. One integrator session merges and deploys, each feature gets its own session, worktree and preview at `https://dev-<topic>.huxa.is`.

```bash
ssh huxadev@huxa /opt/huxa/05_scripts/remote_control.sh restart   # start or restart the server
```

Then in the app: new session, `/worktree-feature <what you want>`, test at the preview URL, and `ship <topic>` in the integrator session. Details in [01_docs/phone-workflow.md](01_docs/phone-workflow.md).

## Repository Structure

```
01_docs/          → Architecture, decisions, deployment docs
02_backend/       → FastAPI application
04_infrastructure/→ systemd, nginx, AWS, Cloudflare configs
05_scripts/       → Dev server, analysis, and export scripts
06_config/        → Configuration templates
07_examples/      → Example event data
08_app/           → Expo app (iOS, Android, web)
09_desktop/       → Tauri desktop app (macOS)
```
