import base64
import json
import logging
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, Depends, HTTPException, Query, UploadFile, File, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials

import openai
from openai import OpenAI

from app.models.event import (
    Category, CategoryField,
    EventIn, EventStored, QueryIn, QueryOut,
    DiaryIn, DiaryOut, DiarySummaryOut,
    DiaryParseIn, DiaryParseOut,
    FeedbackIn, FeedbackOut,
    TranscribeOut, TranscribeSessionOut,
    SleepScreenshotOut,
)

import uuid

app = FastAPI(title="HuXa", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["https://huxa.is", "http://localhost:8081", "tauri://localhost"],
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)
security = HTTPBearer(auto_error=False)

EVENTS_FILE = Path(os.environ.get("HUXA_EVENTS_FILE", "/var/lib/huxa/events.jsonl"))
CATEGORIES_FILE = Path(os.environ.get("HUXA_CATEGORIES_FILE", "/var/lib/huxa/categories.json"))
DIARY_FILE = Path(os.environ.get("HUXA_DIARY_FILE", "/var/lib/huxa/diary.jsonl"))
FEEDBACK_FILE = Path(os.environ.get("HUXA_FEEDBACK_FILE", "/var/lib/huxa/feedback.jsonl"))
ATTACHMENTS_DIR = Path(os.environ.get("HUXA_ATTACHMENTS_DIR", "/var/lib/huxa/attachments"))
AUTH_TOKEN = os.environ.get("HUXA_AUTH_TOKEN", "")
OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY", "")

# /query model per effort tier, see 02_backend/README.md for measured speed and accuracy.
# Diary quick-entry parsing (/diary/parse-text) always uses the mid tier.
QUERY_MODELS = {
    # ~2s. Summaries, "what did I log yesterday", finding an entry. Miscounts. 56/80 in testing.
    "low": {"model": "gpt-6-luna", "reasoning_effort": "low"},
    # ~3-6s. Counting, comparisons, anything that needs the whole log read carefully. 80/80 in testing.
    "mid": {"model": "gpt-6.1-terra", "reasoning_effort": "low"},
    # ~4-10s. Same model with more reasoning, for patterns across months. 80/80 in testing.
    "high": {"model": "gpt-6.1-terra", "reasoning_effort": "medium"},
}

# /transcribe model. whisper-1 is cheaper but mishears more in mixed Icelandic/English.
TRANSCRIBE_MODEL = "gpt-4o-transcribe"
# Live dictation (/transcribe/session): streams transcript deltas while speaking, final text on
# commit. Takes a list of expected languages instead of one; both come through in a mixed take.
TRANSCRIBE_LIVE_MODEL = "gpt-live-transcribe"
TRANSCRIBE_LIVE_LANGUAGES = ["is", "en"]
# How long a client secret can open a session; the session itself may outlive it
TRANSCRIBE_SESSION_SECRET_S = 120
# Container type as the browser's MediaRecorder reports it -> file extension OpenAI recognises
AUDIO_EXT = {
    "audio/webm": ".webm",
    "audio/mp4": ".mp4",
    "audio/mpeg": ".mp3",
    "audio/ogg": ".ogg",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/flac": ".flac",
    "audio/x-m4a": ".m4a",
}
MAX_AUDIO_BYTES = 25 * 1024 * 1024  # OpenAI's upload limit
# /events/sleep-screenshot reads score and time asleep with QUERY_MODELS["mid"]
SCREENSHOT_MIME = {"image/jpeg", "image/png", "image/webp"}
MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024


if not AUTH_TOKEN:
    logging.getLogger("uvicorn.error").warning("HUXA_AUTH_TOKEN is empty: authentication is disabled")


def verify_token(credentials: Optional[HTTPAuthorizationCredentials] = Depends(security)):
    if not AUTH_TOKEN:
        return  # No token configured: auth disabled (local dev)
    if credentials is None or credentials.credentials != AUTH_TOKEN:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token",
        )


@app.exception_handler(openai.APIError)
def openai_error(request, exc: openai.APIError):
    # Return a readable error (with CORS headers) instead of an unhandled 500
    code = getattr(exc, "code", None)
    if code in ("insufficient_quota", "credit_balance_exhausted"):
        detail = "AI unavailable: OpenAI account is out of credits"
    else:
        detail = f"AI unavailable: {exc.__class__.__name__}"
    return JSONResponse(status_code=502, content={"detail": detail})


@app.get("/health")
def health():
    return {"status": "ok", "auth_required": bool(AUTH_TOKEN)}


DEFAULT_CATEGORIES = [
    Category(key="Event", label="Event"),
    Category(key="Intervention", label="Intervention"),
    Category(key="Symptom", label="Symptom"),
    Category(key="Decision", label="Decision"),
    Category(key="Thought", label="Thought"),
    Category(
        key="Sleep",
        label="Sleep",
        fields=[
            CategoryField(key="sleep_score", label="Sleep score (Apple Watch)", type="number"),
            CategoryField(key="sleep_hours", label="Hours slept (Apple Watch)", type="duration"),
            CategoryField(key="sleep_quality", label="Sleep quality", type="scale"),
            CategoryField(key="rested", label="How rested I feel", type="scale"),
            CategoryField(key="hip_pain", label="Hip pain in the night", type="scale"),
            CategoryField(key="stomach", label="Stomach in the night", type="scale"),
            CategoryField(key="dreams", label="Dreams", type="text"),
        ],
    ),
]


@app.get("/categories", dependencies=[Depends(verify_token)])
def list_categories() -> list[Category]:
    if not CATEGORIES_FILE.exists():
        return DEFAULT_CATEGORIES
    return [Category(**c) for c in json.loads(CATEGORIES_FILE.read_text())]


@app.put("/categories", dependencies=[Depends(verify_token)])
def replace_categories(categories: list[Category]) -> list[Category]:
    keys = [c.key for c in categories]
    if len(keys) != len(set(keys)):
        raise HTTPException(status_code=400, detail="Duplicate category keys")
    for c in categories:
        field_keys = [f.key for f in c.fields]
        if len(field_keys) != len(set(field_keys)):
            raise HTTPException(status_code=400, detail=f"Duplicate field keys in category {c.key}")
    CATEGORIES_FILE.parent.mkdir(parents=True, exist_ok=True)
    CATEGORIES_FILE.write_text(json.dumps([c.model_dump() for c in categories], indent=2) + "\n")
    return categories


@app.get("/events", dependencies=[Depends(verify_token)])
def list_events(
    date: Optional[str] = Query(None),
    from_date: Optional[str] = Query(None, alias="from"),
    to_date: Optional[str] = Query(None, alias="to"),
) -> list[EventStored]:
    if not EVENTS_FILE.exists():
        return []

    # Determine date filter
    if from_date and to_date:
        filter_from = from_date
        filter_to = to_date
    elif date:
        filter_from = date
        filter_to = date
    else:
        filter_from = filter_to = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    # Use dict to deduplicate by ID (latest version wins)
    # Scan all lines so delete markers (which have the deletion timestamp,
    # not the original event timestamp) are always picked up.
    by_id = {}
    for line in EVENTS_FILE.read_text().strip().splitlines():
        if not line.strip():
            continue
        entry = json.loads(line)
        by_id[entry["id"]] = entry

    results = [EventStored(**e) for e in by_id.values()
               if not e.get("meta", {}).get("deleted")
               and filter_from <= e.get("client_timestamp", "")[:10] <= filter_to]
    results.sort(key=lambda e: e.client_timestamp, reverse=True)
    return results


@app.post("/events", status_code=201, dependencies=[Depends(verify_token)])
def create_event(event: EventIn) -> EventStored:
    received_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    stored = EventStored(
        id=event.id,
        client_timestamp=event.client_timestamp,
        received_at=received_at,
        type=event.type,
        text=event.text,
        metrics=event.metrics,
        meta=event.meta,
    )

    EVENTS_FILE.parent.mkdir(parents=True, exist_ok=True)

    with open(EVENTS_FILE, "a") as f:
        f.write(json.dumps(stored.model_dump(), default=str) + "\n")

    return stored


@app.put("/events/{event_id}", dependencies=[Depends(verify_token)])
def update_event(event_id: str, event: EventIn) -> EventStored:
    received_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    stored = EventStored(
        id=event_id,
        client_timestamp=event.client_timestamp,
        received_at=received_at,
        type=event.type,
        text=event.text,
        metrics=event.metrics,
        meta=event.meta,
    )

    with open(EVENTS_FILE, "a") as f:
        f.write(json.dumps(stored.model_dump(), default=str) + "\n")

    return stored


@app.delete("/events/{event_id}", dependencies=[Depends(verify_token)])
def delete_event(event_id: str):
    deleted = {
        "id": event_id,
        "client_timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "received_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "type": "Event",
        "text": "",
        "metrics": {},
        "meta": {"version": 1, "deleted": True},
    }
    with open(EVENTS_FILE, "a") as f:
        f.write(json.dumps(deleted) + "\n")
    return {"status": "deleted"}


@app.post("/query", dependencies=[Depends(verify_token)])
def query_events(q: QueryIn) -> QueryOut:
    if not OPENAI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="OpenAI API key not configured",
        )

    events_text = ""
    if EVENTS_FILE.exists():
        by_id = {}
        for line in EVENTS_FILE.read_text().strip().splitlines():
            if not line.strip():
                continue
            entry = json.loads(line)
            by_id[entry["id"]] = (line, entry)
        events_text = "\n".join(line for line, entry in by_id.values() if not entry.get("meta", {}).get("deleted"))

    diary_text = ""
    if DIARY_FILE.exists():
        by_date = {}
        for line in DIARY_FILE.read_text().strip().splitlines():
            if not line.strip():
                continue
            entry = json.loads(line)
            by_date[entry["date"]] = line
        diary_text = "\n".join(by_date.values())

    if not events_text and not diary_text:
        return QueryOut(answer="No data has been logged yet.")

    today = datetime.now(timezone.utc).strftime("%A %Y-%m-%d")
    client = OpenAI(api_key=OPENAI_API_KEY)
    response = client.chat.completions.create(
        **QUERY_MODELS[q.effort],
        messages=[
            {
                "role": "system",
                "content": (
                    "You are analyzing a personal health/life log containing two data sources:\n"
                    "1. Events — each line is JSON with fields: id, client_timestamp, received_at, type, text, metrics, meta\n"
                    "2. Diary entries — each line is JSON with fields: id, date, answers (object with keys like "
                    "headaches, energy, gut, physical, mental, life, gratitude, activity), saved_at, meta. "
                    "Older diary entries also have a 1-10 sleep rating and a 1-10 hip_pain rating; both have been copied into Sleep events "
                    "(meta.source \"diary\"), so count them from the events only. Sleep is logged as Sleep events "
                    "with metrics.sleep_score (0-100, from Apple Watch), metrics.sleep_hours (decimal hours from Apple Watch, 7.5 is 7 h 30 min), metrics.sleep_quality (1-10), metrics.rested (1-10), metrics.hip_pain (1-10, hip pain in the night), metrics.stomach (1-10, stomach in the night), metrics.dreams (text) and a comment in text.\n\n"
                    "Events are the structured log: one line is one logged entry. Diary entries are free text. "
                    "When asked how many times something was logged, count event entries only; "
                    "do not count diary mentions as logged entries.\n\n"
                    "Work out relative dates from today's date, given before the question. Weeks run Monday to Sunday, "
                    "and \"last week\" is the most recent full week before the current one. When the question names a "
                    "period, state the dates it covers in the answer.\n\n"
                    "Answer the user's question based on this data. Be concise and helpful.\n\n"
                    "Format the answer in Markdown and match its depth to the question.\n"
                    "- A count, a date or a simple lookup: answer in one or two sentences with the number in **bold** "
                    "and nothing else, no headings, no sections, no advice.\n"
                    "- An open question about patterns, causes or what to do: a thorough answer formatted the way "
                    "ChatGPT formats one. Open with a one or two sentence direct answer, then ## headings "
                    "(for example: What stands out, Patterns in the data, What to try), bullet points that start "
                    "with a **bold lead-in**, specific dates, counts and scores in **bold**, numbered lists for steps "
                    "or ranked items, and a short final section headed ## Takeaway.\n"
                    "Use a table only to compare a few items in two or three columns, since the screen is narrow. "
                    "There is no follow-up conversation, so do not offer further help or ask what to do next."
                ),
            },
            {
                "role": "user",
                "content": f"Events:\n{events_text}\n\nDiary:\n{diary_text}\n\nToday is {today}.\n\nQuestion: {q.question}",
            },
        ],
    )

    return QueryOut(answer=response.choices[0].message.content)


@app.post("/transcribe", dependencies=[Depends(verify_token)])
async def transcribe_audio(file: UploadFile = File(...)) -> TranscribeOut:
    if not OPENAI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="OpenAI API key not configured",
        )

    mime = (file.content_type or "").split(";")[0].strip().lower()
    if mime not in AUDIO_EXT:
        raise HTTPException(status_code=400, detail=f"Unsupported audio type: {mime or 'unknown'}")

    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty recording")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=400, detail="Recording too large (max 25 MB)")

    client = OpenAI(api_key=OPENAI_API_KEY)
    result = client.audio.transcriptions.create(
        model=TRANSCRIBE_MODEL,
        file=("recording" + AUDIO_EXT[mime], data, mime),
    )
    return TranscribeOut(text=result.text.strip())


@app.post("/transcribe/session", dependencies=[Depends(verify_token)])
def transcribe_session() -> TranscribeSessionOut:
    """Short-lived client secret for a Realtime transcription session. The browser streams
    PCM audio straight to OpenAI over a WebSocket and gets the transcript back while speaking;
    the audio never passes through this server."""
    if not OPENAI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="OpenAI API key not configured",
        )

    client = OpenAI(api_key=OPENAI_API_KEY)
    secret = client.realtime.client_secrets.create(
        expires_after={"anchor": "created_at", "seconds": TRANSCRIBE_SESSION_SECRET_S},
        session={
            "type": "transcription",
            "audio": {
                "input": {
                    "format": {"type": "audio/pcm", "rate": 24000},
                    "noise_reduction": {"type": "near_field"},
                    "transcription": {"model": TRANSCRIBE_LIVE_MODEL, "languages": TRANSCRIBE_LIVE_LANGUAGES},
                    "turn_detection": None,
                }
            },
        },
    )
    return TranscribeSessionOut(client_secret=secret.value, expires_at=secret.expires_at)


@app.post("/diary/parse-text", dependencies=[Depends(verify_token)])
def parse_diary_text(body: DiaryParseIn) -> DiaryParseOut:
    if not OPENAI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="OpenAI API key not configured",
        )

    question_list = "\n".join(
        f'- key="{q["key"]}": {q["label"]}'
        for q in body.questions
    )

    client = OpenAI(api_key=OPENAI_API_KEY)
    response = client.chat.completions.create(
        **QUERY_MODELS["mid"],
        response_format={"type": "json_object"},
        messages=[
            {
                "role": "system",
                "content": (
                    "You extract structured diary answers from free-form text. "
                    "The user dictated or typed answers to these questions:\n"
                    f"{question_list}\n\n"
                    "Return a JSON object with exactly those keys. Each value must be a "
                    "string with the relevant answer, written using the user's own words "
                    "as closely as possible.\n\n"
                    "Rules:\n"
                    "- Do NOT summarize, shorten, or drop details. Include every relevant "
                    "detail, fact, or specific the user mentioned for a topic, even if the "
                    "answer becomes several sentences long.\n"
                    "- Only clean up obvious speech-to-text transcription errors "
                    "(mis-heard words, filler word repetition). Never paraphrase away "
                    "specifics like numbers, names, times, or causes.\n"
                    "- If a sentence is relevant to more than one question, include it in "
                    "full in every relevant field rather than picking just one.\n"
                    "- If a topic is not mentioned at all, use an empty string.\n"
                    "- If the text contains information that does not clearly match any "
                    "of the listed questions, append it to the field it is closest to "
                    "rather than omitting it."
                ),
            },
            {
                "role": "user",
                "content": body.raw_text,
            },
        ],
    )

    parsed = json.loads(response.choices[0].message.content)

    # Only keep expected keys, coerce values to strings
    expected_keys = {q["key"] for q in body.questions}
    answers = {
        k: str(v) for k, v in parsed.items()
        if k in expected_keys
    }
    # Fill missing keys with empty string
    for k in expected_keys:
        if k not in answers:
            answers[k] = ""

    return DiaryParseOut(answers=answers)


@app.post("/events/sleep-screenshot", dependencies=[Depends(verify_token)])
async def read_sleep_screenshot(file: UploadFile = File(...)) -> SleepScreenshotOut:
    """Read sleep score and time asleep off a screenshot of the Health app's Sleep screen.
    The image is not stored."""
    if not OPENAI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="OpenAI API key not configured",
        )

    mime = (file.content_type or "").split(";")[0].strip().lower()
    if mime not in SCREENSHOT_MIME:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG and WebP images are allowed")
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty image")
    if len(data) > MAX_SCREENSHOT_BYTES:
        raise HTTPException(status_code=400, detail="Image too large (max 10 MB)")

    client = OpenAI(api_key=OPENAI_API_KEY)
    response = client.chat.completions.create(
        **QUERY_MODELS["mid"],
        response_format={"type": "json_object"},
        messages=[
            {
                "role": "system",
                "content": (
                    "The image is a screenshot from Apple Health or the Apple Watch Sleep app. "
                    "Return a JSON object with two keys:\n"
                    '- "sleep_score": the Sleep Score in points, an integer 0-100\n'
                    '- "time_asleep": the Time Asleep exactly as shown, as {"hours": int, "minutes": int}\n'
                    "Use null for a value that is not in the image. Do not guess."
                ),
            },
            {
                "role": "user",
                "content": [
                    {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{base64.b64encode(data).decode()}"}},
                ],
            },
        ],
    )

    parsed = json.loads(response.choices[0].message.content)
    out = SleepScreenshotOut()
    score = parsed.get("sleep_score")
    if isinstance(score, (int, float)) and 0 <= score <= 100:
        out.sleep_score = int(score)
    asleep = parsed.get("time_asleep")
    if isinstance(asleep, dict):
        h, m = asleep.get("hours") or 0, asleep.get("minutes") or 0
        if isinstance(h, (int, float)) and isinstance(m, (int, float)) and 0 < h * 60 + m < 24 * 60:
            out.sleep_hours = round(h + m / 60, 2)
    return out


@app.get("/diary/{date}", dependencies=[Depends(verify_token)])
def get_diary(date: str) -> DiaryOut:
    if not DIARY_FILE.exists():
        raise HTTPException(status_code=404, detail="No diary entry for this date")

    latest = None
    for line in DIARY_FILE.read_text().strip().splitlines():
        entry = json.loads(line)
        if entry["date"] == date:
            latest = entry

    if not latest or latest.get("meta", {}).get("deleted"):
        raise HTTPException(status_code=404, detail="No diary entry for this date")

    return DiaryOut(**latest)


@app.post("/diary", status_code=201, dependencies=[Depends(verify_token)])
def create_diary(diary: DiaryIn) -> DiaryOut:
    saved_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    stored = DiaryOut(
        id=str(uuid.uuid4()),
        date=diary.date,
        answers=diary.answers,
        saved_at=saved_at,
        meta={"version": 1},
    )

    DIARY_FILE.parent.mkdir(parents=True, exist_ok=True)

    with open(DIARY_FILE, "a") as f:
        f.write(json.dumps(stored.model_dump(), default=str) + "\n")

    return stored


@app.delete("/diary/{date}", dependencies=[Depends(verify_token)])
def delete_diary(date: str):
    deleted = {
        "id": str(uuid.uuid4()),
        "date": date,
        "answers": {},
        "saved_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "meta": {"version": 1, "deleted": True},
    }
    with open(DIARY_FILE, "a") as f:
        f.write(json.dumps(deleted) + "\n")
    return {"status": "deleted"}


@app.get("/diary/{date}/summary", dependencies=[Depends(verify_token)])
def get_diary_summary(date: str) -> DiarySummaryOut:
    if not OPENAI_API_KEY:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="OpenAI API key not configured",
        )

    # Deduplicate by ID (latest version wins)
    by_id = {}
    if EVENTS_FILE.exists():
        for line in EVENTS_FILE.read_text().strip().splitlines():
            entry = json.loads(line)
            if entry.get("type") == "Diary":
                continue
            ts = entry.get("client_timestamp", "")
            if ts.startswith(date):
                by_id[entry["id"]] = entry
    events = [e for e in by_id.values() if not e.get("meta", {}).get("deleted")]

    if not events:
        return DiarySummaryOut(summary="No events logged for this date.")

    events_text = "\n".join(json.dumps(e) for e in events)

    client = OpenAI(api_key=OPENAI_API_KEY)
    response = client.chat.completions.create(
        **QUERY_MODELS["low"],
        messages=[
            {
                "role": "system",
                "content": (
                    "List the key events from these personal log entries as brief bullet points for a daily diary. "
                    "Use the original wording — do not embellish, interpret, or add details that aren't in the entries. "
                    "Be concise."
                ),
            },
            {
                "role": "user",
                "content": events_text,
            },
        ],
    )

    return DiarySummaryOut(summary=response.choices[0].message.content)


@app.post("/reports", status_code=201, dependencies=[Depends(verify_token)])
def create_feedback(fb: FeedbackIn) -> FeedbackOut:
    created_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    stored = FeedbackOut(
        id=str(uuid.uuid4()),
        type=fb.type,
        text=fb.text,
        created_at=created_at,
    )

    FEEDBACK_FILE.parent.mkdir(parents=True, exist_ok=True)

    with open(FEEDBACK_FILE, "a") as f:
        f.write(json.dumps(stored.model_dump(), default=str) + "\n")

    return stored


@app.get("/reports", dependencies=[Depends(verify_token)])
def list_feedback() -> list[FeedbackOut]:
    if not FEEDBACK_FILE.exists():
        return []
    results = []
    for line in FEEDBACK_FILE.read_text().strip().splitlines():
        if not line.strip():
            continue
        results.append(FeedbackOut(**json.loads(line)))
    # Deduplicate by ID (latest wins), filter deleted
    by_id = {}
    for r in results:
        by_id[r.id] = r
    final = [f for f in by_id.values() if not f.meta.get("deleted")]
    final.sort(key=lambda f: f.created_at, reverse=True)
    return final


@app.delete("/reports/{feedback_id}", dependencies=[Depends(verify_token)])
def delete_feedback(feedback_id: str):
    deleted = {
        "id": feedback_id,
        "type": "bug",
        "text": "",
        "created_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "meta": {"version": 1, "deleted": True},
    }
    with open(FEEDBACK_FILE, "a") as f:
        f.write(json.dumps(deleted) + "\n")
    return {"status": "deleted"}


ALLOWED_MIME = {"image/jpeg", "image/png", "image/webp", "image/gif"}
MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024  # 10 MB


@app.post("/reports/{report_id}/attachment", dependencies=[Depends(verify_token)])
async def upload_attachment(report_id: str, file: UploadFile = File(...)):
    if file.content_type not in ALLOWED_MIME:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, WebP, and GIF images are allowed")

    ext = {
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp",
        "image/gif": ".gif",
    }[file.content_type]

    data = await file.read()
    if len(data) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(status_code=400, detail="File too large (max 10 MB)")

    ATTACHMENTS_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"{report_id}{ext}"
    dest = ATTACHMENTS_DIR / filename
    dest.write_bytes(data)

    # Append an updated record with the attachment field
    # Read current record to preserve fields
    current = None
    if FEEDBACK_FILE.exists():
        for line in FEEDBACK_FILE.read_text().strip().splitlines():
            if not line.strip():
                continue
            entry = json.loads(line)
            if entry["id"] == report_id:
                current = entry

    if not current:
        raise HTTPException(status_code=404, detail="Report not found")

    current["attachment"] = filename
    with open(FEEDBACK_FILE, "a") as f:
        f.write(json.dumps(current) + "\n")

    return {"attachment": filename}


@app.get("/attachments/{filename}")
def serve_attachment(filename: str):
    path = ATTACHMENTS_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="Attachment not found")
    return FileResponse(path)
