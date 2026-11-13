# Personal Knowledge App

A private app where anything I know goes into one capture box and an AI turns it into a
connected map. The full brief is in [docs/SPEC.md](docs/SPEC.md).

**Status:** M1 (the brain) and M2 (all inputs) are built on the backend. M3 to M5 are not started.

## Layout

```
apps/api/            FastAPI backend
  app/ai/            Claude extraction and Voyage embeddings, behind small interfaces
  app/services/      retrieval (matching), pipeline (filing an entry), mapping (lines)
  app/routers/       HTTP endpoints
  app/cli.py         the `kb` command
  migrations/        SQL schema, applied in order
  tests/             run against a real Postgres, never a real AI
docs/SPEC.md         the project brief
```

## Setup

Needs Postgres 17 with pgvector (`brew install postgresql@17 pgvector`) and Python 3.12.

```bash
# start the database (not set up to start at login)
/opt/homebrew/opt/postgresql@17/bin/pg_ctl -D /opt/homebrew/var/postgresql@17 \
  -l /opt/homebrew/var/log/postgresql@17.log start

cd apps/api
python3.12 -m venv .venv && .venv/bin/pip install -e '.[dev]'
cp .env.example .env        # then add ANTHROPIC_API_KEY and VOYAGE_API_KEY
.venv/bin/kb init           # creates the database and tables
```

## Using the brain from the terminal

```bash
.venv/bin/kb add "Selin is dating Mehmet"
.venv/bin/kb add --file entries.txt     # one entry per line, # for comments
.venv/bin/kb things
.venv/bin/kb show Selin                 # page for one thing: facts, links, history, sources
.venv/bin/kb tags
.venv/bin/kb remap                      # have the map model review every line
.venv/bin/kb retry                      # file again any entries that failed
.venv/bin/kb suggestions                # possible duplicates waiting for a decision
.venv/bin/kb check                      # lists any things that share a name
```

## API

```bash
.venv/bin/uvicorn app.main:app --reload
curl -H "Authorization: Bearer $API_TOKEN" -d '{"text":"Selin is dating Mehmet"}' \
  -H 'Content-Type: application/json' localhost:8000/capture
```

Everything returns at once with status `pending`; the entry is filed in the background.

| Endpoint | What it takes |
|---|---|
| `POST /capture` | JSON with `text`, or with `url` for a link |
| `POST /capture/file` | a photo or screenshot (JPEG, PNG, GIF, WebP), a PDF, or a voice recording |
| `GET /entries` | the feed, each entry with what was extracted |
| `GET /entries/{id}` | one entry |
| `POST /entries/retry` | give failed entries another go |

Anything that is not text is turned into text first, then goes through the same pipeline:
a photo is read by Claude, a PDF has its text extracted (a scan is read by Claude), a link
is fetched and summarised by Claude, and a voice note is transcribed. The original file is
kept in storage. What a saved link says is recorded as coming from the web, with its
address, not as something I said.

The server also files waiting entries by itself every few minutes, so an entry that failed,
or that arrived before the AI keys were set, never needs re-running by hand.

## Hosting

The app is for a phone, so the database and the API live online, not on this Mac. Same
setup as ScentGraph: Supabase for the database, Railway for the API.

**Database (Supabase)**
1. Create a new project. Keep the database password somewhere safe.
2. Project Settings > Database > Connection string > **Session pooler**. Copy it, change
   `postgresql://` to `postgresql+asyncpg://`, and put it in `apps/api/.env` as `DATABASE_URL`.
3. `.venv/bin/kb init` creates the tables there. From then on `kb` and the API both use it.

The tables have row level security switched on with no policies, so Supabase's automatic
web API cannot read them. Only the backend's own connection can.

**API (Railway)**
1. New service from this repo, root directory `apps/api`. It builds from the `Dockerfile`
   and applies new migrations on every start.
2. Variables: `ENVIRONMENT=production`, `DATABASE_URL`, `API_TOKEN` (long and random),
   `ANTHROPIC_API_KEY`, `VOYAGE_API_KEY`, `TIMEZONE`, `OWNER_NAME`.

The iOS app will talk to the Railway URL and send `API_TOKEN` with every request.

## Tests

```bash
.venv/bin/pytest
```

Uses a local database (`knowledge_test`, created automatically) and fake AI services, so
tests never touch the hosted database. They need the local Postgres running.

## Pages

Everything has a page, and an object can be anything: a person, a company, an event, a place,
an idea, an item, a day, a quote, or any other kind the AI names. One sentence can produce
many objects. I have a page too.

Things people said are objects (type `quote`), whether I give the exact words or only report
them. A quote has exactly one line, from the person who said it; its tags say what it is about.

Things people think, mine included, are objects too (type `opinion`). An opinion has a line
from the person who holds it, and a line to each thing it is about.

Days are objects (type `day`, named by date) and are only ever joined to events. A page holds
every fact recorded about that thing, its lines, its tags, and the entries it came from.
`kb show <name>` prints one.

My own page is made automatically (named by `OWNER_NAME`, default "Me"). "I", "me" and "my"
in an entry point to it, so details about my own life have somewhere to go.

## Three models, three jobs

| Job | Model | What it does |
|---|---|---|
| The map | `claude-fable-5-2` | Shown the part of the map relevant to each entry. Owns every line: adds them, changes them. |
| Filing | `claude-opus-5-5` | Turns one entry into things, facts and tags, and matches names to existing pages. |
| Questions | `claude-sonnet-5-5` | Ask (M3, not built yet). |

Set with `MAP_MODEL`, `EXTRACTION_MODEL` and `ASK_MODEL` in `.env`.

## Lines

Every line in the map is drawn by the map model. Two rules always hold:

- **Every line has a tag.** If none is given, the relation itself becomes the tag.
- **Lines change, they do not disappear.** When a couple breaks up, "dating" becomes
  "ex-partner of". The old line is kept as history and the new one points back at it.

An object does not have to have a line. If nothing in the map relates to it yet, it stays
unconnected, and it keeps being shown to the map model so it gets connected once something
related arrives. No line is drawn just to avoid leaving something alone.

The map is dynamic: each new entry is a chance for the map model to add lines and to
reword existing ones, not only to connect what the entry mentions.

The map model is not sent the whole database. For each entry it is shown, in order of
priority: the things the entry mentions, the things those are already connected to, the
things most similar to each of them, the things most similar to the entry as a whole, and
things that still have no line. The total is capped by `MAP_LIMIT` (default 60 things), so
the cost of an entry stays flat however large the map gets. `kb remap` reviews the whole
map the same way, a few things at a time.

## How matching works

Entity matching is the part the spec says deserves the most care.

1. Before the model runs, the existing things an entry might mention are retrieved by four
   signals: the name appears word for word, a word of the name appears ("Selin Y." finds
   "Selin Yılmaz"), similar spelling (typos), and similar meaning (embeddings). Names are
   compared without case, accents or punctuation.
2. The model sees those candidates under short handles (C1, C2) and either reuses one,
   declares a new thing, or says it is unsure.
3. The code checks the answer. Unsure, or a new thing with the same name as an existing one,
   creates the page and a "possible duplicate" suggestion. Nothing is merged on a guess.

Tags work the same way: the model is shown the current list, and the code collapses near
duplicates (startup, startups, start-up) onto the existing tag.
