# Personal Knowledge App

A private app where anything I know goes into one capture box and an AI turns it into a
connected map. The full brief is in [docs/SPEC.md](docs/SPEC.md).

**Status:** M1 (the brain), M2 (all inputs) and M3 (Ask and suggestions) are built on the backend.
M4 (the app) and M5 are not started.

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
| `GET /things`, `GET /things/{id}` | list and search objects; one object's profile |
| `GET /entries/{id}/file` | the original photo, PDF or recording |
| `POST /ask` | a question answered from my notes, with the notes it cites |
| `GET /suggestions` | ideas, possible connections and possible duplicates |
| `POST /suggestions/{id}/accept`, `/dismiss`, `/save` | decide on one |
| `POST /suggestions/run` | look across the map for suggestions now |
| `POST /things/{id}/suggest` | from a page: ideas from this, or who is relevant to it |
| `POST /things/merge` | two pages that are the same thing become one |
| `GET /tags`, `GET /tags/{name}` | all tags with counts; everything under one tag |
| `POST /tags/merge` | fold one tag into another, or rename it |
| `GET /graph?tags=&types=` | nodes and lines for the map view; filters combine |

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

## Objects

**Main objects** are the pages I go to: people, companies and ideas.

**Attached objects** hang off them: events, talks, photos, PDFs, places, days and opinions.
An attached object can also float on its own. Nothing has to be connected.

- **Event:** anything that happened or will happen. Joined to who was involved, where, and its day.
- **Talk:** anything someone said, a whole conversation or one remark. Named "Talk with Zed
  on 2026-11-12". The people who said it are joined to the talk, and the talk is joined on to
  what it was about (Zed → took part in → talk → about → Nimbus), and to its day. What was
  said is kept as notes on it.
- **Photo / PDF:** the file itself is an object, joined to the people, companies and ideas
  it shows or mentions. `file_entry_id` leads to the original.
- **Opinion:** something I think, or something the agent thinks. Joined to whoever holds it
  and to what it is about. What other people think is a talk, not an opinion.
- **Day:** named by its date, joined only to the events and talks that happened on it.

A profile (`GET /things/{id}`) shows an object's free notes, its lines, and sections for
its events, talks, photos, PDFs and opinions, newest first. I have a page too (`OWNER_NAME`,
default "Me"), and so does the agent.

## The agent

`POST /agent` is the one box. I type a note, a question or an instruction, and the agent
(Sonnet, with tools over the map) works out which:

- **Something to remember** is saved word for word and filed in the background.
- **A question** is answered from my notes, with the notes it cites.
- **An instruction** changes the map: add or correct a note on an object, rename it, draw,
  reword or remove a line, change tags. Old notes and lines are kept as history.

Nothing in the app is edited by hand; this is how corrections are made. Deleting an object
or merging two is never done without a yes: the request comes back under `pending`, and a
later message ("yes") or `POST /suggestions/{id}/accept` carries it out.

**Tidying on its own.** Once a day (and on `POST /agent/tidy`) the agent looks over the
map for problems. Tags that mean the same are merged and objects filed as the wrong kind are
corrected straight away, and each fix is written to `GET /agent/log`. Two pages that look
like the same thing are never merged on its own: that becomes a request waiting for my yes.

## Ask and suggestions

**Ask** answers a question from my own notes. It finds the relevant objects and notes,
gives them to Sonnet, and returns the answer with the notes it cites (`[E3]` markers map to
entries). With `web: true` it may search the web when my notes are not enough; anything
from the web comes in a separate "From the web:" paragraph with its pages listed.

**Suggestions** are proposals, never part of the map until accepted: an idea that combines
things from different parts of my life, a possible connection between two things, or two
pages that might be the same. Accepting an idea makes it an object joined to what it draws
on; accepting a connection draws the line; accepting a duplicate merges the pages. A
dismissed suggestion is remembered and not proposed again. The server looks for new
suggestions by itself once a day (`SUGGEST_EVERY_HOURS`), only when notes were added.

## Three models, three jobs

| Job | Model | What it does |
|---|---|---|
| The map | `claude-fable-5-2` | Shown the part of the map relevant to each entry. Owns the lines, and proposes suggestions. |
| Filing | `claude-opus-5-5` | Turns one entry into things, facts and tags, and matches names to existing pages. |
| Questions | `claude-sonnet-5-5` | Ask, and reading photos, scans and links. |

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
