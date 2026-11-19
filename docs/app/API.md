# Knowledge API: the contract the app codes against

Source of truth: `apps/api/app/schemas.py` and `apps/api/app/routers/*`. Every name and type
below is copied from there. If this file and the code ever disagree, the code wins; tell the lead.

## Basics

- **Base URL**: whatever the owner entered in Setup (no trailing slash). Local demo:
  `http://127.0.0.1:<PORT>` started with `apps/api/scripts/demo_server.sh`, token `demo-token`.
- **Auth**: every endpoint except `GET /health` needs `Authorization: Bearer <token>`.
  That includes file downloads (`GET /entries/{id}/file`), so images and PDFs can never be loaded
  by a bare URL. See "Files" below.
- **JSON**: request bodies are `Content-Type: application/json` except `POST /capture/file`
  (multipart). All ids are UUID strings. `datetime` = ISO 8601 with timezone
  (`"2026-11-15T09:12:03.123456Z"`). `date` = `"YYYY-MM-DD"` (a calendar day, no timezone: parse
  it as a local date, never through `new Date(str)`, which shifts it to UTC).
- **Errors**: the body is always `{"detail": ...}`.
  - From the app's own checks, `detail` is a **string** in plain English (e.g.
    `"Files can be up to 25 MB"`). It is safe to show.
  - From request validation (bad body, bad UUID in a path, query out of range), status is 422 and
    `detail` is an **array** `[{ "loc": [...], "msg": string, "type": string }]`. Never show this
    raw; it means the app sent something wrong. Show the generic copy and log it.
- **CORS (blocker for the web build)**: the API has no CORS middleware today. A browser on the
  Expo web dev server (`http://localhost:8081`) sending an `Authorization` header gets a preflight
  `OPTIONS` that fails, so every call from the web build fails with a network error. The lead must
  add `CORSMiddleware` to `apps/api/app/main.py` (allow the dev origin, `Authorization` and
  `Content-Type` headers) before the web build can be checked against the demo server. Builders
  must not edit `apps/api`.

### Status codes and what the app does

| Code | Meaning | App behaviour |
|---|---|---|
| 200 / 202 | OK (202 = accepted, filing continues in background) | Use the body |
| 401 | Token missing or wrong (`"Not authenticated"`) | Anywhere: clear the stored token and the query cache, keep the server address and any draft, go to Setup with the token field empty and the banner "Your token wasn't accepted. Enter it again." |
| 404 | The object, entry, suggestion, tag or file does not exist (any more) | Screen-level: "This page no longer exists. It may have been merged or deleted." with a Back button. For a pending decision: drop the card, toast "Already gone." |
| 409 | `POST /suggestions/{id}/accept` could not be carried out (`detail` says why, e.g. "One of the things in this suggestion no longer exists", "That page cannot be deleted") | Show `detail` in the card, keep the card, offer Dismiss |
| 413 | File over the upload limit (`"Files can be up to 25 MB"`) | Show `detail`; keep the attachment chip so the owner can remove it |
| 415 | File type not accepted | Show "This kind of file cannot be saved. Send a photo, a PDF or a voice note." |
| 422 (string detail) | Rule broken: empty text and no link, bad link, empty file, same page twice, a blank question or message | Show `detail` |
| 422 (array detail) | App bug: wrong shape | "Something went wrong on our side. Nothing was lost." + log |
| 503 | A server part is not set up: `"The AI keys are not set up yet"`, `"Voice notes are not set up yet"`, `"File storage is not set up yet"` | See per-endpoint notes. Never a dead end: anything typed is saved with `/capture` instead |
| 5xx other | Server error | "The server had a problem. Try again in a moment." + Try again |
| network / timeout | Offline or server down | "Can't reach your server. Check your connection." Drafts kept; queries keep showing cached data with an "Offline" pill |

Treat 503 with detail `"The AI keys are not set up yet"` as the state **AI not set up** (copy in
DESIGN.md). Match on status 503 for the endpoints that depend on AI (marked **AI** below), not on
the exact text.

Suggested client timeouts: 15 s for reads, 90 s for `POST /agent`, `/ask`, `/suggestions/run`,
`/things/{id}/suggest`, `/agent/tidy`, `/suggestions/{id}/accept`; 120 s for uploads.

---

## Shared shapes

```ts
// ThingRef
{ id: string; name: string; type: string; created: boolean /* default false; true when this entry made the page */ }

// LinkOut: a line between two objects
{
  id: string;
  source: ThingRef;
  relation: string;          // e.g. "dating", "took part in", "about", "on", "shows", "mentions", "thinks", "draws on"
  target: ThingRef;
  note: string | null;
  started_at: string | null; // date
  ended_at: string | null;   // date; non-null = this line is history
  was: string | null;        // default null; the line's previous wording, e.g. "dating"
  tags: string[];            // default []
}

// FactOut: a free note on an object
{
  id: string;
  thing: ThingRef;
  text: string;
  started_at: string | null; // date
  ended_at: string | null;   // date; non-null = past note
  origin: string;            // default "user"; "web" = from a saved link, not something the owner said
  source_url: string | null; // set when origin is "web"
  entry_id: string | null;   // the entry it came from
}

// SuggestionOut
{
  id: string;
  kind: "idea" | "link" | "duplicate" | "delete"; // typed as str in the schema; these four exist
  title: string;
  body: string | null;
  status: "pending" | "accepted" | "dismissed" | "saved";
  things: ThingRef[];          // default []; what it rests on (see order rules below)
  source_entry_ids: string[];  // default []
  created_at: string | null;   // datetime
}

// EntryOut
{
  id: string;
  kind: "text" | "link" | "photo" | "pdf" | "voice";
  raw_text: string | null;   // text as typed; for photo/pdf/voice/link it is null until filed, then the text read from it
  source_url: string | null; // for kind "link"
  has_file: boolean;         // true for photo/pdf/voice: GET /entries/{id}/file works
  status: "pending" | "processing" | "done" | "failed";
  error: string | null;      // set when failed; format "ExceptionName: message" (see below)
  attempts: number;          // default 0
  created_at: string;        // datetime
}

// EntryDetail = EntryOut plus what was filed from it
EntryOut & {
  things: ThingRef[];            // objects it mentions; created=true for pages it made
  links: LinkOut[];              // lines it drew
  facts: FactOut[];              // notes it added
  ended_links: LinkOut[];        // lines it ended (turned into history)
  ended_facts: FactOut[];        // notes it ended
  tags: string[];
  thing_tags: Record<string, string[]>; // thing NAME -> tags
  suggestions: SuggestionOut[];  // NOTE: here things=[] and created_at=null always; only id/kind/title/body/status are filled
}

// ThingSummary
{
  id: string;
  name: string;
  type: string;              // see "Types" below
  main: boolean;             // true for person, company, idea
  summary: string | null;
  aliases: string[];
  is_self: boolean;          // the owner's own page ("Me" by default)
  is_agent: boolean;         // the agent's page ("Agent")
  tags: string[];
  file_entry_id: string | null; // photo/pdf objects: the entry that holds the file
}

// AttachedOut: an event, talk, photo, PDF or opinion as it appears on another profile
{
  id: string; name: string; type: string;
  summary: string | null;
  relation: string;            // how it joins this profile, e.g. "took part in", "shows", "thinks"
  day: string | null;          // date; events and talks only
  file_entry_id: string | null;
  tags: string[];
}

// AskSource
{ ref: string /* "E3": the marker used as [E3] in the text */; entry: EntryOut }

// TagCount
{ name: string; things: number; lines: number; entries: number } // all default 0
```

### Types

`type` is free text, normalised by the server to a lower-case singular word (hyphenated if
several). Core types: main `person`, `company`, `idea`; attached `event`, `talk`, `photo`, `pdf`,
`place`, `day`, `opinion`, `topic`, `item`, `other`. Any other value (e.g. `board-game`) can
appear and must render as "Other" kind with its type word shown.

### Fixed rules the data follows

- A **talk** is named `"Talk with <names> on YYYY-MM-DD"`; a second talk with the same name gets
  `" (2)"`, `" (3)"`. Those are separate conversations, never duplicates.
- A **day** object's `name` is `"YYYY-MM-DD"`. Events and talks join their day with relation `"on"`.
  `AttachedOut.day` already carries it.
- An **opinion** is held only by the owner (line `Me —thinks→ opinion`) or the agent
  (`Agent —thinks→ opinion`) and points `—about→` what it concerns.
- **Photo/PDF** objects join what they show with `"shows"` (photo) / `"mentions"` (pdf).
  The file is at `GET /entries/{file_entry_id}/file`.
- **Ideas from suggestions** join what they draw on with `"draws on"` and carry the tag `ideas`.
- Lines are never deleted: an ended line has `ended_at` set; its replacement has `was`.

### Entry `error` text

`error` is `"<ExceptionName>: <message>"`, up to 2000 chars (e.g.
`"ModelError: Images of type image/heic cannot be read"`). Show the part after the first `": "`,
trimmed to 200 chars, under the plain heading "Couldn't file this". Never show the exception name.

---

## Endpoints

### `GET /health` (no auth)
Response 200: `{ "status": "ok" }`. Used only to tell "server unreachable" from "token wrong".

### `POST /capture`
Save text or a link. Returns at once; filing happens in the background.

Body `CaptureIn`: exactly one of
```ts
{ text?: string | null /* max 50,000 */; url?: string | null /* max 2,000 */ }
```
Response **202** `EntryOut` (`status: "pending"`).
Errors: 422 `"Send either some text or a link"` (both or neither, after trimming),
422 `"Only http and https links can be saved"`, 401.
Works without AI keys: the entry is saved and stays `pending` until keys exist (the server files
waiting entries every few minutes, so nothing needs re-sending).

### `POST /capture/file`
Multipart form, one field named **`file`** (filename + content type required).

Accepted content types: `image/jpeg`, `image/png`, `image/gif`, `image/webp` → kind `photo`;
`application/pdf` → `pdf`; any `audio/*` (send `audio/m4a` or `audio/mp4` for `.m4a`) → `voice`.
HEIC is **not** accepted: convert to JPEG on the phone first.

Response **202** `EntryOut`.
Errors: 415 (other types), 413 `"Files can be up to 25 MB"` (limit is `MAX_UPLOAD_MB`, default 25),
422 `"The file is empty"`, 503 `"Voice notes are not set up yet"` (voice only, when transcription
is not configured; the demo server always returns this for audio), 503
`"File storage is not set up yet"`, 401.

Native: `FormData.append('file', { uri, name: 'note.m4a', type: 'audio/m4a' } as any)`.
Web: append a `Blob`/`File`. Do not set `Content-Type` yourself (the boundary must be added).

### `GET /entries`
The feed, newest first. Query: `limit` (1–100, default 30), `offset` (≥0, default 0).
Response 200: `EntryDetail[]`. End of list = fewer than `limit` items.

### `GET /entries/{id}`
Response 200: `EntryDetail`. 404 `"Entry not found"`, 422 for a malformed id.
Poll this after capture: every 2 s for 30 s, then every 10 s, stop at `done`/`failed`, when the
screen loses focus, or after 5 min (then leave it `pending`; the server keeps trying).
With no AI keys an entry stays `pending` forever: say so (DESIGN.md), stop polling after 5 min.

### `GET /entries/{id}/file`
The original bytes, `Content-Type` = what was uploaded, `Cache-Control: private, max-age=86400`.
404 `"This entry has no file"`, 503 `"File storage is not set up yet"`, 401.
See "Files" below for how to load it with the token.

### `POST /entries/retry`
No body. Every `failed` entry, and every `pending` one that has used up its tries, goes back to
`pending` with `attempts` 0.
Response 200: `{ "requeued": number }`. The server files them within minutes (if AI is set up).

### `POST /agent` **AI**
The one box.

Body `AgentIn`:
```ts
{
  message: string;   // 1..50,000 chars (trim first; never send empty)
  history: { role: "user" | "assistant"; content: string /* 1..20,000 */ }[]; // max 30; the app sends the last 20 turns
  web: boolean;      // default false; the box does not expose this (always false)
}
```
Response 200 `AgentOut`:
```ts
{
  reply: string;            // may contain [E3]-style markers matching sources[].ref
  did: string[];            // what changed, plain words, e.g. "Merged: ...", "Tags on Selin: ..."
  pending: SuggestionOut[]; // kind "duplicate" or "delete" waiting for a yes
  sources: AskSource[];     // notes the reply cites
  saved_entry_ids: string[];// notes saved and being filed: poll each with GET /entries/{id}
}
```
Errors: 503 `"The AI keys are not set up yet"`, 422, 401.
Confirming a pending request: call `POST /suggestions/{id}/accept` (Yes) or `/dismiss` (No).
The agent also accepts "yes" in a later message, but the app uses the buttons.
History rules: skip turns with empty content, cut each to 20,000 chars.

### `GET /agent/log`
What the agent did on its own (daily tidy), newest first. Query `limit` (1–200, default 50).
Response 200: `{ text: string; created_at: string }[]`.

### `POST /agent/tidy` **AI**
No body. Runs the tidy now. Response 200: `string[]` (what it did; may be empty).
Merges are never done here: they appear as `duplicate` suggestions. 503 without AI keys.

### `POST /ask` **AI**
Body `AskIn`:
```ts
{ question: string /* 1..4,000 */; web: boolean /* default false */; history: AskTurn[] /* max 20 */ }
```
Response 200 `AskOut`:
```ts
{
  answer: string;              // [E3] markers cite sources; web material is in a paragraph starting "From the web:"
  sources: AskSource[];        // own notes cited
  things: ThingRef[];          // objects that were looked at
  web_sources: { url: string; title: string }[];
  used_web: boolean;
}
```
Errors: 503, 422, 401.

### `GET /things`
List and search. Query (all optional):
- `type` (≤40 chars; normalised, so `people` → `person`)
- `main` (`true` = person/company/idea only; `false` = everything else)
- `tag` (exact tag name, `#` stripped)
- `q` (≤200; matches name or any alias, ignoring case, accents, punctuation; substring)
- `limit` (1–200, default 50), `offset` (≥0, default 0)

Sorted by name (case-insensitive). Response 200: `ThingSummary[]`.
There is no "not one of these types" filter: the app filters days (and, for "Other", the core
types) out on the client.

### `GET /things/{id}`
Response 200 `ThingProfile` = `ThingSummary` plus:
```ts
{
  created_at: string;           // datetime
  facts: FactOut[];             // current notes, newest first
  past_facts: FactOut[];        // ended notes
  events: AttachedOut[];        // newest day first, undated last
  talks: AttachedOut[];         // same order
  photos: AttachedOut[];
  pdfs: AttachedOut[];
  opinions: AttachedOut[];
  lines: LinkOut[];             // current lines, newest first; includes lines to the attached objects above
  past_lines: LinkOut[];        // ended lines
  entries: EntryOut[];          // the entries it came from, newest first, max 200
}
```
404 `"Not found"`.
Note: `lines` also contains the lines behind events/talks/photos/pdfs/opinions. To avoid showing
them twice, the Lines section leaves out lines whose other end has type `event`, `talk`, `photo`,
`pdf` or `opinion` (they are shown in their own sections) and lines whose other end is a `day`
(shown as the date).

### `POST /things/{id}/suggest` **AI**
Body `{ "mode": "ideas" | "people" }` (default `"ideas"`; "people" = who is relevant).
Response 200: `SuggestionOut[]` (new pending suggestions; empty when nothing new or fewer than 3
objects to work with). 404, 503.

### `GET /tags`
Response 200: `TagCount[]`, sorted by name. Tags may contain `/` (`ideas/start-up`).

### `GET /tags/{name}`
`name` may contain `/`; encode with `encodeURIComponent` (the server decodes `%2F`).
Response 200 `TagPage`:
```ts
{
  name: string;
  things: ThingSummary[];   // max 200
  lines: LinkOut[];         // current lines with this tag, max 200 (tags = [this tag] only, was = null)
  entries: EntryOut[];      // max 100
  related: TagCount[];      // tags on the same objects, most common first, max 15 (only `things` count filled)
}
```
404 `"No such tag"`.

### `GET /graph`
Query: `tags` (repeat: `?tags=friends&tags=london`; an object must carry **all**),
`types` (repeat; an object of **any**), `limit` (1–5000, default 1000; oldest objects first).
Response 200:
```ts
{
  nodes: { id: string; name: string; type: string; main: boolean; is_self: boolean; tags: string[]; lines: number }[];
  edges: { id: string; source: string; target: string; relation: string; tags: string[] }[]; // current lines between returned nodes only
}
```
`nodes.length === limit` means the map was cut off. Day nodes are included; the app hides them.
The response carries a weak `ETag`; send it back as `If-None-Match` and an unchanged map is
answered with 304 and no body (keep showing the cached one).

### `GET /suggestions`
Query: `status` (`pending` default | `accepted` | `dismissed` | `saved`),
`kind` (`idea` | `link` | `duplicate` | `delete`, optional), `limit` (1–200, default 50).
Newest first. Response 200: `SuggestionOut[]`.

Meaning by kind, and the order of `things`:
| kind | title looks like | `things` | Accept does |
|---|---|---|---|
| `idea` | the idea's name | what it draws on | creates an `idea` page joined by "draws on", tagged `ideas` |
| `link` | `"Selin → could help with → Rent app"` | `[source, target]` | draws that line |
| `duplicate` | `Is "A" the same as "B"?` or `Merge "A" into "B"?` | `[goes, stays]` | merges `things[0]` into `things[1]` (the second page stays) |
| `delete` | `Delete "X"?` | `[X]` | deletes the page; body says how many notes and lines go with it |

### `POST /suggestions/{id}/accept` (**AI** for `idea` only)
Response 200 `SuggestionOut` with `status: "accepted"` (already-accepted returns the same; a
double tap is applied once).
404 `"Suggestion not found"`, 409 with a plain `detail`, 503 without AI keys **only for an
`idea`** (its new page is embedded). Merges (`duplicate`), deletes and lines (`link`) need no AI
and work without keys. Accepting a `link` that the map already has draws nothing twice.

### `POST /suggestions/{id}/dismiss`
Response 200 `SuggestionOut` (`status: "dismissed"`). Remembered; not proposed again. Works without AI.

### `POST /suggestions/{id}/save`
Response 200 `SuggestionOut` (`status: "saved"`). Kept for later, not in the map. Works without AI.

### `POST /suggestions/run` **AI**
No body. Response 200: `SuggestionOut[]` (only the new ones; may be empty). 503 without keys.

### Not used by the app
`POST /things/merge` and `POST /tags/merge` exist but are manual edits; the app never calls them.
Merges happen through suggestions and the agent.

---

## Files (photos, PDFs, voice)

The file URL needs the token, so:
- **Native images**: `expo-image` with `source={{ uri, headers: { Authorization: 'Bearer ' + token } }}`
  and `cachePolicy="memory-disk"`, `recyclingKey={entryId}`.
- **Web images**: `fetch` with the header → `blob` → `URL.createObjectURL`; revoke on unmount.
- **PDFs**: native, download to the cache directory with the header (`expo-file-system`) then show
  it (WebView on the local file, or the system share/preview sheet); web, fetch → blob → object URL
  in an `<iframe>`, with "Open in new tab" as fallback.
- **Voice**: show the transcript (`raw_text`); playback is optional.

Foundation provides one helper, `fileUrl(entryId)` + `authHeaders()`, and an `<AuthImage>` that
hides the platform difference.

## Query keys and cache invalidation (react-query)

| Key | Endpoint | Invalidate when |
|---|---|---|
| `['entries']` (infinite) | GET /entries | capture, file capture, agent saved anything, retry, an entry reaches done/failed |
| `['entry', id]` | GET /entries/{id} | polling |
| `['things', params]` | GET /things | agent `did` non-empty, any accept, entry reaches done |
| `['thing', id]` | GET /things/{id} | same as above |
| `['tags']`, `['tag', name]` | GET /tags, /tags/{name} | same as above |
| `['graph', tags, types]` | GET /graph | same as above |
| `['suggestions', status]` | GET /suggestions | any accept/dismiss/save/run/suggest, agent reply with `pending` |
| `['agentLog']` | GET /agent/log | tidy |

Simplest correct rule: after any write that the server confirms, invalidate everything except
`['entry', id]` polls. Do not use optimistic updates for decisions.
