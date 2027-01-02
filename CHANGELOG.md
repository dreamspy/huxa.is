# Changelog

All notable changes to HuXa are documented here.

## v0.5.27 — 2027-01-02

- Ask HuXa works again on Mid and High: OpenAI retired the models behind them, which made the backend answer 502. The tiers now use gpt-6-luna (`low`) and gpt-6.1-terra at low and medium reasoning (`mid`, `high`); the benchmark in `02_backend/README.md` is re-run on them. The diary day summary and `import_diary.py` moved to gpt-6-luna as well.
- Ask HuXa knows today's date, so "yesterday" and "last week" resolve correctly. Weeks run Monday to Sunday, "last week" is the most recent full one, and an answer about a period states the dates it covers.
- The effort picker's hints show the new timings.

## v0.5.26 — 2026-12-25

- Dictation shows the first words sooner: the app fetches the transcription session secret before the mic is pressed (on open, after each take and every 90 s while visible), so a take only has to open the socket. A stale or failed secret falls back to fetching on the tap.

## v0.5.25 — 2026-12-25

- The page (`index.html` and its `/quick` copy) is served with `Cache-Control: no-cache`, so browsers and the home-screen apps check for a new version on every load and a deploy shows up at once.

## v0.5.24 — 2026-12-25

- Opening `huxa.is/quick` starts a quick log without a tap, and again each time the page comes back to the front. If the browser holds the audio back until a tap, the box says "Tap anywhere to start".
- `/quick` saved to the phone's home screen is its own app, "HuXa Quick", with the HuXa icon and a microphone badge.
- While a quick log is recording, the space under the live text is one big "Stop and save" button.

## v0.5.23 — 2026-12-07

- Pressing Submit, Ask, Review, Next or Prev while dictating ends the take and keeps what was heard so far, instead of sending the field without it.

## v0.5.22 — 2026-12-07

- The Sleep form fills sleep score and time asleep from a screenshot of the Health app's Sleep screen. New `POST /events/sleep-screenshot` reads the two values with the `mid` query model; the image is not stored. Production nginx allows 10 MB uploads under `/events`.

## v0.5.21 — 2026-11-28

- Dictation records from the moment the mic is live, so the first words are not lost. Audio from before the transcription connection opens is held and sent when it opens; stopping before then still transcribes it.

## v0.5.20 — 2026-11-23

- Multiline text fields (compose, diary answers, Ask HuXa, feedback) grow with their text on the web, up to 240 px, then scroll.

## v0.5.19 — 2026-11-23

- Feedback history shows as soon as the feedback screen opens, instead of after tapping View All Feedback.
- Sending feedback no longer hangs on Submitting: the history refreshes with the new entry, and a failed image upload says so instead of stalling.

## v0.5.18 — 2026-11-23

- Version bump only, no changes to the app.

## v0.5.17 — 2026-11-21

- Version bump only, no changes to the app. Shipping now bumps the patch digit without asking, and server sessions explain each command that needs approval before running it.

## v0.5.16 — 2026-11-21

- Feedback attachments show the whole image instead of a cropped strip: wide images fill the card, tall ones are capped at 420 px high.

## v0.5.15 — 2026-11-21

- The scroll bar sits at the right edge of the screen on every screen (new entry, Ask HuXa, diary, feedback and history), not next to the content.

## v0.5.14 — 2026-11-21

- Version bump only, no changes to the app.

## v0.5.13 — 2026-11-21

- Version bump only, no changes to the app.

## v0.5.12 — 2026-11-21

- Ask HuXa question wraps over several lines (three lines high, Enter still sends), and the live text wraps while dictating.

## v0.5.11 — 2026-11-08

- Hip pain is logged with sleep instead of in the diary: the Sleep category gets "Hip pain in the night" and a new "Stomach in the night" (both 1–10). The diary no longer asks about hip pain.
- New `05_scripts/migrate_diary_to_sleep.py` copies the old diary hip pain and 1–10 sleep ratings into Sleep events (`meta.source: "diary"`) and adds the two fields to the Sleep category. Diary lines are left as they are.
- Ask HuXa knows about the new Sleep metrics and counts the moved ratings from the events only.

## v0.5.10 — 2026-11-05

- Tetris cubes keep full colour after the landing shadow passes over them: the shadow no longer uses opacity, and a board cell is redrawn from scratch when it changes between empty, shadow and cube.

## v0.5.9 — 2026-11-05

- New `duration` field type: entered as HH:MM with hour buttons 1–12 and :00/:15/:30/:45 buttons, no keyboard, stored as decimal hours (7:30 is `7.5`). The category field editor switches a number field to HH:MM and back.
- Sleep form starts with the Apple Watch values: sleep score, then hours slept as HH:MM, followed by quality, rested and dreams.

## v0.5.8 — 2026-11-05

- Dark mode browser extensions (Noir and similar) no longer repaint the app: the page declares its own dark theme, so the dictation cancel and stop icons stay visible.

## v0.5.7 — 2026-11-05

- Tetris landing shadow is easier to see: a solid 2px outline in the piece colour with a 30% tinted fill, instead of a faint 1px outline.

## v0.5.6 — 2026-11-04

- Dictation shows the transcript while you speak: the mic streams audio to an OpenAI Realtime transcription session (Icelandic and English) and the words appear in the field as they are spoken.
- The field stays visible while dictating, grows to seven lines and follows the newest words; cancel, level graph and stop sit in a bar below. Stop replaces the live draft with the final transcript.
- Quick log shows the live text under the bar.
- New `POST /transcribe/session` mints a short-lived client secret; the audio goes straight from the browser to OpenAI. `POST /transcribe` stays but the app no longer uses it.

## v0.5.5 — 2026-11-04

- Diary quick entry parses dictated text with the mid tier model (gpt-5-mini, low reasoning) instead of gpt-4o-mini, so details are less likely to be dropped when sorting a day into fields.

## v0.5.4 — 2026-11-04

- On web the token is also kept in a cookie on `huxa.is`, so one login covers huxa.is and every `dev-<topic>.huxa.is` preview

## v0.5.3 — 2026-11-04

- Sleep is a default category with sleep quality and how rested I feel (both 1-10), hours slept and dreams. Defaults only seed a missing `categories.json`
- Ask HuXa knows the Sleep fields, and that early Sleep events carry an Apple Watch `sleep_score` instead

## v0.5.2 — 2026-11-04

- On web the content is capped at a 600px column and the side gutter grows with the window, so wide desktop windows no longer stretch the app edge to edge

## v0.5.1 — 2026-11-04

- Ask HuXa answers come back in Markdown and the app renders them: bold, italics, code, links, headings, lists and narrow tables. Simple lookups stay one or two sentences; open questions get a structured answer with a short takeaway

## v0.5.0 — 2026-11-02

- Dictation in text fields (compose, diary text answers, Ask HuXa): a mic button records in the browser, shows a live level graph with cancel and stop, and appends the transcript to the field. After 5 minutes it asks "Still talking?" and stops and transcribes if there is no answer within 10 s. Web only for now
- Quick log on the home screen: dictate, the transcript is saved as an Event straight away and shown with an Edit button
- New `POST /transcribe` endpoint (bearer token, multipart audio up to 25 MB) that transcribes with OpenAI `gpt-4o-transcribe`. Nginx routes `/transcribe` with a 25 MB body limit, previews too
- Delete button on the edit event screen

## v0.4.9 — 2026-11-02

- Fix toggling a category on or off dropping its structured fields

## v0.4.8 — 2026-11-02

- Hidden Tetris game: long-press the version number on the home screen. Runs entirely on the device, needs no token, and keeps the best score on the device (`08_app/Tetris.js`)

## v0.4.7 — 2026-11-02

- Diary summary, Rate Your Day and Review screens use the full screen width, with the scroll area reaching the screen edge

## v0.4.6 — 2026-11-02

- The daily diary no longer asks about sleep quality. Sleep is logged as Sleep events instead
- Ask HuXa knows that older diary entries still carry a 1-10 sleep rating and that newer sleep data lives in Sleep events

## v0.4.5 — 2026-11-02

- Version bump only, no functional changes

## v0.4.4 — 2026-11-02

- Version bump only, no functional changes

## v0.4.3 — 2026-11-02

- Preview environments on the server: `05_scripts/preview.sh up` builds a worktree and serves it at `https://dev-<topic>.huxa.is` with its own backend on a copy of production data
- Deploys run on the server through `05_scripts/deploy.sh` (build, commit dist, install requirements, restart, push). `fab deploy` now calls it
- Phone workflow (Remote Control on the server) documented in `01_docs/phone-workflow.md`

## v0.4.0 — 2026-11-02

- Ask HuXa gets a Low / Mid / High effort selector (remembered on the device, default Mid). `POST /query` takes an `effort` field: `low` keeps gpt-4o-mini (about 1 s, guesses at counts), `mid` uses gpt-5-mini with low reasoning (about 3-5 s, 96/100 on a counting test), `high` uses gpt-5-nano with medium reasoning (10-20 s, 99/100). Model map in `QUERY_MODELS` in `main.py`, measurements in `02_backend/README.md`
- Ask HuXa system prompt now tells the model that counting questions refer to event entries, not diary mentions. Free-text diary mentions were the main cause of off-by-one counts
- Backend requires `openai>=1.60.0` for the `reasoning_effort` parameter
- Local dev runs without an auth token: with `HUXA_AUTH_TOKEN` empty the backend accepts requests with no Authorization header and logs a warning at startup. `GET /health` reports `auth_required` and the app skips the token screen when it is false. `dev_server.sh` no longer sets `dev-token`
- Fix View All Feedback failing with HTTP 403 when no token was set: it now asks for a token like the other screens
- Worktree setup documented in `CLAUDE.md`

## v0.3.3 — 2026-09-24

- Fix AI failures (e.g. OpenAI out of credits) surfacing as an unhandled 500 without CORS headers, which showed as "Load failed" in the desktop app and "HTTP 500" on the PWA. OpenAI errors now return a 502 with a readable `detail` message (Ask HuXa, diary quick-entry parsing, diary summary)
- Ask HuXa and diary quick-entry now display the server's error message instead of just the HTTP status

## v0.3.2 — 2026-07-11

- Fix `/diary/parse-text` prompt dropping information from quick-entry text: instruct the model not to summarize/shorten, to reuse content across overlapping fields, and to append unmatched text to the closest field instead of discarding it

## v0.3.1 — 2026-07-10

- Fix delete confirmations (field, category, event, diary, queue item) silently doing nothing in the Tauri desktop app — `window.confirm` isn't implemented in Tauri's embedded webview, so `confirmAction` now shows a custom in-app modal on web/desktop instead

## v0.3.0 — 2026-07-08

- User-defined categories: add, toggle on/off, reorder, and delete categories in the app (Manage Categories screen)
- New backend endpoints `GET/PUT /categories`, stored in `/var/lib/huxa/categories.json` separate from the event stream
- Event `type` now accepts any category key (fixed backend enum removed)
- Per-category structured fields with in-app editor: scale (1–10), number, yes/no, and text
- Field inputs render on the log screen; values stored in `event.metrics` and shown in history
- Category list cached locally so offline logging keeps working
- Nginx `/categories` proxy location; dev server sets `HUXA_CATEGORIES_FILE`

## v0.2.17 — 2026-03-30

- Update dark color profile inspired by app icon (deeper navy bg, coral accent, cyan success)
- Fix auto swatch in settings to show dark/light background colors instead of accent colors

## v0.2.16 — 2026-03-30

- Add image attachment support to feedback/bug reports (pick from photo library, preview, upload)
- Backend: new attachment upload and serve endpoints, images stored in /var/lib/huxa/attachments/
- Nginx: /attachments proxy location, 10MB upload limit on /reports

## v0.2.15 — 2026-03-28

- Fix dark bar below safe area in light mode by setting native root background via expo-system-ui

## v0.2.14 — 2026-03-28

- Add color profiles: Dark (icon-inspired), Light, and Auto (follows OS dark/light mode)
- Color profile selector in Settings screen, persisted across restarts
- Auto mode uses `useColorScheme` to reactively follow macOS/iOS appearance
- Install `expo-system-ui` for proper simulator dark mode support

## v0.2.13 — 2026-03-24

- Fix diary scale grid to show 5 numbers per row consistently across web and native
- Remove separate diary date screen; add inline date picker to diary summary
- Fix web date picker not opening (showPicker() fix)
- Add spacing between date arrow and time picker on web

## v0.2.12 — 2026-03-24

- Add back/forward date arrows on compose and history screens
- Fix native spacing on date arrow controls

## v0.2.11 — 2026-03-24

- Fix delete not working on web — `Alert.alert` replaced with cross-platform `confirmAction`
- Remove unused `localhost:3000` from CORS origins
- Add Enter key submit on token input
- Change version bump and changelog rules to deploy-time only

## v0.2.10 — 2026-03-24

- Add `CHANGELOG.md` with full version history extracted from git
- Add changelog and version bump rules to `CLAUDE.md`
- Change rules: version bump and changelog update happen before deploy, not every commit

## v0.2.9 — 2026-03-24

- Add `CHANGELOG.md` with full version history extracted from git
- Add changelog update rule to `CLAUDE.md`

## v0.2.8 — 2026-03-24

- Rename SSH alias `mnemo` → `huxa` across codebase and fabfile
- Add `05_scripts/update_server.sh` for patching the server
- Server hardening: fail2ban, UFW firewall, SSH password auth disabled
- Update git remote on server to new repo URL

## v0.2.7 — 2026-03-23

- Switch production domain from `mnemo.axex.is` to `huxa.is`
- Cloudflare DNS, SSL origin certificate, nginx all updated
- CORS and app API_BASE updated for new domain

## v0.2.6 — 2026-03-23

- Add PWA manifest for standalone mode (fullscreen on Add to Home Screen)
- Custom `index.html` with apple-mobile-web-app meta tags
- Red "H" icon for home screen (SVG + PNG apple-touch-icon)
- Dark theme status bar with `viewport-fit=cover`

## v0.2.5 — 2026-03-23

- Fix input focus outline overflowing screen edges on web (`outlineOffset: -2`)

## v0.2.4 — 2026-03-23

- Add token validation on feedback submit — shows error if token missing or invalid

## v0.2.3 — 2026-03-23

- Rename `/feedback` endpoint to `/reports` to avoid Cloudflare WAF 403 block

## v0.2.2 — 2026-03-23

- Add feedback feature — bug reports and feature requests
- Long-press HuXa title from any screen to open feedback
- `POST /reports`, `GET /reports`, `DELETE /reports/{id}` endpoints
- View all feedback with inline delete
- Offline queue support for feedback

## v0.2.1 — 2026-03-22

- Add "Ask HuXa" query screen in Expo app

## v0.2.0 — 2026-03-22

- Rebrand Mnemo → HuXa across entire codebase

## v0.1.12 — 2026-03-21

- Soft-delete for events and diary entries
- Deduplicate events in diary summary and query endpoints
- Sort events newest-first in history
- Fix delete not working for past dates

## v0.1.11 — 2026-03-20

- Edit events and diary entries from history view

## v0.1.10 — 2026-03-19

- Fix datetime input text visibility on iOS Safari

## v0.1.9 — 2026-03-19

- Allow user to change date when logging
- Remove Metrics option from logging form
- Add "Submit & New" flow for rapid-fire logging

## v0.1.7 — 2026-03-18

- Add diary quick entry (bulk mode) with AI text parsing
- Remove Diary from event type categories
- Route review Edit button to step-by-step mode

## v0.1.6 — 2026-03-17

- Add history view for browsing past events and diary entries
- Add offline queue for write operations (events, diary)

## v0.1.5 — 2026-02-16

- Fix PWA refresh on iOS with cache-busting navigation

## v0.1.2 — 2026-02-16

- Add fabfile for deployment
- Add dev server script
- Add version display and version bump rule

## v0.1.0 — 2026-02-15

- AI query endpoint (GPT-4o-mini against event log)
- Structured diary with step-by-step wizard and AI-generated daily summary
- Diary quick entry with AI text parsing
- Existing diary detection with keep/edit options
- Offline queue for write operations
- Make title clickable to return to home screen

## v0.0.1 — 2026-02-14

- Initial scaffold: repository structure, docs, backend, infrastructure
- FastAPI backend with JSONL event store
- PWA frontend with logging flow (category → compose → submit)
- Nginx + systemd deployment
- Cloudflare DNS and TLS
- Syncthing sync to Mac
