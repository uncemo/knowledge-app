# Knowledge app: experience design

Every builder follows this file. The API contract is [API.md](API.md). Where a choice is not
written here, pick the calmer, plainer option and mention it in your report.

## 1. Principles

1. **One box.** Anything goes in the box on Home. The app never asks "what kind of thing is this?".
2. **Nothing manual.** No edit, rename, delete, merge or tag controls anywhere. Corrections are
   made by telling the agent. The only direct controls are decisions (Accept, Dismiss, Save, Yes,
   No), Retry for failed notes, and navigation.
3. **Calm and tidy.** Near-neutral surfaces, one accent, colour only for object kinds. One primary
   action per area. Empty sections are hidden, not shown as "None".
4. **Plain words.** "Note", "page", "line", "talk", "suggestion". Never "entity", "node", "edge",
   "fact", "entry", "relation", "pipeline", "LLM", "503". In copy, an entry is a **note**; an
   object is a **page**; a link is a **line**.
5. **Never lose input.** Text, photos and recordings stay in the box until the server accepts them.
6. **The server decides.** The app never shows a result (accepted, merged, filed) before the server
   confirms it.

## 2. Navigation

### Tabs (`app/(tabs)/_layout.tsx`)

| Order | Route | Label | Ionicons (inactive / active) |
|---|---|---|---|
| 1 | `index` | Home | `home-outline` / `home` |
| 2 | `browse` | Browse | `search-outline` / `search` |
| 3 | `ask` | Ask | `chatbubble-ellipses-outline` / `chatbubble-ellipses` |
| 4 | `map` | Map | `git-network-outline` / `git-network` |
| 5 | `suggestions` | Suggestions | `sparkles-outline` / `sparkles` |

Suggestions shows a badge with the number of pending suggestions (`GET /suggestions?status=pending&limit=200`,
shown as "99+" above 99, hidden at 0). Refetched on app focus and after any decision.

### Stack routes (pushed over the tabs, native back button and swipe-back)

A stack page opened with nothing under it (a link opened directly, or a reload on web) shows a
`chevron-back` button labelled "Home" in place of the back button; it replaces the page with Home.
Going from a stack page to a tab ("Tell the agent", "All suggestions", a note's suggestion rows)
returns to the existing tabs (`router.dismissTo`), never pushes a second tab bar.

| Route | Title in header | Reached from |
|---|---|---|
| `setup` | none (full screen) | first launch, any 401, Sign out |
| `settings` | Settings | gear icon (`settings-outline`) in the Home header, top right |
| `entry/[id]` | Note | any note row, any source chip |
| `file/[entryId]` | Photo / PDF | a photo or PDF page's "Open original"; photo in a note |
| `thing/[id]` | (kind label, e.g. "Person") | any object chip, row, node, grid tile |
| `tag/[name]` | `#name` | any tag chip |
| `tags` | Tags | tag icon (`pricetags-outline`) in the Browse header; "All tags" on a tag page |

### Linking rules (everywhere, no exceptions)

- Tapping an **object** (ObjectRow, ThingChip, map node, photo tile, the other end of a line) opens
  `thing/[id]`. Exception: an object of type `day` is never a link; it is shown as a date.
- Tapping a **tag** opens `tag/[name]`.
- Tapping a **source** (SourceChip, a note's "from" link, a note row in a feed) opens `entry/[id]`.
- Tapping a **web link** (`source_url`, web sources) opens the system browser (`expo-web-browser`).
- "Tell the agent about this" goes to Home with the box prefilled (see 4.1).
- Helpers in `src/lib/nav.ts` (foundation): `openThing(ref)`, `openTag(name)`, `openEntry(id)`,
  `openFile(entryId)`, `openUrl(url)`, `tellAgent(name)`. Builders call these, never `router.push`
  with hand-built paths.

## 3. Visual system (`src/theme/**`)

### Colour tokens

| Token | Light | Dark | Use |
|---|---|---|---|
| `bg` | `#F7F7F5` | `#0F0F0E` | screen background |
| `surface` | `#FFFFFF` | `#1A1A19` | cards, box, rows |
| `surfaceAlt` | `#F0F0EC` | `#232321` | pressed rows, chips, secondary blocks |
| `border` | `#E4E4DF` | `#2E2E2B` | hairlines (StyleSheet.hairlineWidth) |
| `text` | `#1A1A18` | `#EDEDEA` | primary text |
| `textMuted` | `#5F5F5A` | `#A3A39E` | secondary text, labels |
| `textFaint` | `#8A8A84` | `#76766F` | timestamps, placeholders, "was ..." |
| `accent` | `#3B5BDB` | `#8EA2F2` | primary buttons, links, active tab, focus |
| `accentSoft` | `#E8EDFC` | `#1F2747` | accent backgrounds (own message, selected chip) |
| `onAccent` | `#FFFFFF` | `#0F0F0E` | text on accent |
| `danger` | `#C2410C` | `#F28B5B` | destructive confirm, failed status |
| `dangerSoft` | `#FCEDE5` | `#3A2117` | ConfirmBar background for destructive |
| `success` | `#2F855A` | `#6BCB8F` | Filed status, done ticks |
| `warning` | `#9A6B00` | `#E0B054` | Waiting status, "not set up" banners |
| `warningSoft` | `#FBF3DC` | `#33290F` | banner background |

### Object kinds (`src/theme/kinds.ts`)

Each kind has a colour (text/icon), a tint (badge background = colour at 12% alpha in light,
20% in dark), an Ionicons name and a label. Colour is never the only signal: icon and label go with it.

| type | Label | Icon | Light | Dark |
|---|---|---|---|---|
| person | Person | `person` | `#1D4ED8` | `#7AA7F7` |
| company | Company | `business` | `#6D28D9` | `#B49CF8` |
| idea | Idea | `bulb` | `#A16207` | `#F3C74B` |
| event | Event | `calendar` | `#0F766E` | `#4FD1C0` |
| talk | Talk | `chatbubbles` | `#BE123C` | `#FB7C93` |
| photo | Photo | `image` | `#0E7490` | `#4CC9E3` |
| pdf | PDF | `document-text` | `#C2410C` | `#FB9A5E` |
| place | Place | `location` | `#4D7C0F` | `#A8D95A` |
| opinion | Opinion | `scale` | `#A21CAF` | `#E58AF2` |
| day | Day | `today` | `textMuted` | `textMuted` |
| agent | Assistant | `hardware-chip` | `#475569` | `#94A3B8` |
| anything else | the type word, capitalised, hyphens as spaces ("Board game") | `ellipse` | `#52525B` | `#A1A1AA` |

Special pages: `is_self` shows a "You" badge (icon `person-circle`, accent colour); `is_agent`
shows an "Assistant" badge (icon `hardware-chip`, textMuted). These badges replace nothing; the
kind badge still shows. Lines, chips and other references (`ThingRef`) do not carry `is_self` yet,
so the assistant is recognised there by its type (`agent` → "Assistant"); a ThingChip whose ref has
`is_self` adds a small "You" label, which takes effect once the server sends the flag.

### Type scale (system font, Dynamic Type on, `maxFontSizeMultiplier` 1.4)

| Style | Size / line height | Weight | Use |
|---|---|---|---|
| `largeTitle` | 30 / 36 | 700 | tab screen titles |
| `title` | 22 / 28 | 600 | profile name (main), section-less headers |
| `titleSmall` | 18 / 24 | 600 | profile name (attached) |
| `headline` | 17 / 22 | 600 | card titles, section titles |
| `body` | 16 / 22 | 400 | notes, replies, box text |
| `callout` | 15 / 20 | 400 | row titles |
| `subhead` | 14 / 19 | 400 | row subtitles, consequences |
| `footnote` | 13 / 18 | 400 | metadata, dates |
| `caption` | 12 / 16 | 600 | badges, pills, section counts (uppercase NOT used) |

### Spacing, radii, sizes

- Spacing scale: `xs 4, sm 8, md 12, lg 16, xl 24, xxl 32, xxxl 48`. Screen side gutter 16.
  Between sections 24. Inside cards 16. Between rows 0 (hairline separators, inset 16).
- Radii: `sm 8` (chips, thumbnails), `md 12` (cards, box, buttons), `lg 16` (sheets), `pill 999`.
- Touch targets: minimum 44 x 44 pt. Chips are 32 high with `hitSlop` to reach 44.
- Max content width 680 on web/iPad, centred.

### Motion and haptics

- Durations 150 to 220 ms, ease-out. New turns and cards fade in with an 8 pt rise. Removing a
  decided card: fade + collapse 200 ms. No bounces, no spinners over 1 s without text.
  With Reduce Motion on, use fades only.
- Haptics (`expo-haptics`, no-op on web): `impactLight` on Send; `impactLight` on any decision tap
  (Accept, Dismiss, Save, Yes, No, first tap on a destructive accept); `notificationSuccess` when
  the server confirms an accept; `selection` on segmented / filter changes. Nothing else.

### Dates (`src/lib/dates.ts`)

- `date` fields (YYYY-MM-DD, parsed as local): "Today", "Yesterday", "Tomorrow", otherwise
  "12 Nov" this year, "12 Nov 2025" other years.
- `created_at` timestamps: today → time "14:05" (device 12/24 h); yesterday → "Yesterday"; within
  6 days → weekday "Tuesday"; else as above.
- Ranges on lines/notes: "since 3 Mar", "until 12 Nov", "3 Mar to 12 Nov".
- A day object's name (`2026-11-15`) is always shown through this formatter, never raw. Talk names
  contain ISO dates ("Talk with Zed on 2026-11-15 (2)"): `displayName()` rewrites the date part
  ("Talk with Zed on 15 Nov (2)") wherever the name is shown. The "(2)" stays.

## 4. Screens

Every screen uses `Screen` (safe area, bg, gutter) and pull-to-refresh where it lists server data.
Shared state copy (use exactly):

| State | Copy | Action |
|---|---|---|
| Loading (first) | skeleton rows matching the layout; no text | none |
| Offline / unreachable | "Can't reach your server." / "Check your connection, then try again." | Try again |
| Server error (5xx) | "The server had a problem." / "Try again in a moment." | Try again |
| 404 page | "This page no longer exists." / "It may have been merged or deleted." | Go back |
| 404 note | "This note no longer exists." / "The page it was on may have been deleted." | Go back |
| Stale data while offline | keep showing cached data, with an `Offline` pill in the header | none |
| AI not set up (banner) | "The assistant isn't set up on your server yet." | none |

### 4.0 Setup (`app/setup.tsx`, foundation)

Purpose: connect the app to the owner's server. Shown when no token is stored, after a 401, and
after Sign out.

Layout top to bottom: app name "Knowledge" (`largeTitle`), line "Connect to your server." (`textMuted`),
field **Server address** (prefilled from stored value, else `EXPO_PUBLIC_SERVER_URL`, else empty;
placeholder `https://your-server.example.com`; URL keyboard, no autocapitalise, no autocorrect),
field **Token** (secure entry, placeholder "Paste your token", eye toggle IconButton), primary
button **Connect** (full width, disabled until both fields non-empty), footnote "Your token is
stored only on this device."

On Connect: trim; strip trailing `/`; add `https://` if no scheme (keep `http://` if typed).
1. `GET /health`. Network failure → error under the address field: "Can't reach that address. Check
   it and your connection." Non-200 or body not `{status:"ok"}` → "That address answered, but it
   isn't a Knowledge server."
2. `GET /entries?limit=1` with the token. 401 → error under the token field: "That token wasn't
   accepted." 5xx → "The server had a problem. Try again in a moment." Network → as step 1.
3. 200 → store address and token (`expo-secure-store` on native, `localStorage` on web), clear the
   query cache, `router.replace('/')`.

Button shows "Checking..." with a small spinner while running. After a 401 elsewhere, Setup opens
with the address kept, the token empty, and a banner: "Your token wasn't accepted. Enter it again."

### 4.1 Home (`app/(tabs)/index.tsx`, builder HOME)

Purpose: put anything in; see what the agent did; see recent notes.

Layout top to bottom (one scroll, newest first everywhere):
1. **Header**: "Knowledge" (`largeTitle`). Right: IconButton `create-outline` "New conversation"
   (only when the session has turns and nothing is being sent; clears the session turns, not the
   feed), IconButton
   `settings-outline` → Settings. Under the title, the AI banner when AI is known to be not set up.
2. **The box** (Card, sticky at the top of the scroll):
   - Attachment chips row (only when there are attachments): thumbnail or icon, name, remove (x).
   - Multiline TextInput, placeholder "Write anything: a note, a question, a correction",
     grows to 6 lines then scrolls; `autoFocus` false.
   - Tool row: IconButtons `camera-outline` (Camera), `image-outline` (Photos), `document-outline`
     (PDF), `mic-outline` (Voice). Right: Send button (SendButton: 34 pt accent circle with
     `arrow-up` in a 44 pt hit area, shared with Ask), disabled when there is no text and no
     attachment, and while sending. While sending, only Send and the mic wait: the box and the
     attach buttons stay usable so the next thought can be written down. On 2xx exactly the sent
     words leave the box; anything typed after them stays.
3. **This conversation** (only when there are turns): AgentTurn cards, newest first.
4. **Recent**: section title "Recent", then EntryRows from `GET /entries` (infinite, 30 per page).
   Footer: "Load more" handled by end-reached; end of list shows nothing.

States:
- First launch (no entries, no turns): under the box, EmptyState icon `sparkles-outline`,
  title "Start with anything", body "Write a thought, who you met, an idea, or a question. Add a
  photo, a PDF or a voice note. It will be filed for you."
- Feed loading: 3 EntryRow skeletons. Feed error: inline ErrorState in the Recent section only;
  the box always works.
- Long content: EntryRow text clamps to 3 lines; reply text never clamps.

#### What Send does

Decide by content, in this order:
1. **Attachments first**, one `POST /capture/file` each, in order. Each becomes a turn line
   "Saving photo..." → EntryRow with status (polled).
2. **Text that is only a link** (trimmed text matches `^https?://\S+$`): `POST /capture {url}`.
   Turn shows the user's link and a line "Saving the link. It will be read and filed." plus the
   EntryRow (polled).
3. **Other text**: `POST /agent { message, history, web: false }`.

Draft rule: the text and attachments stay in the box until their request returns 2xx. Each
attachment chip disappears when its upload is accepted; the text clears when `/agent` or
`/capture` accepts it. The draft is saved to device storage on every change (debounced 500 ms) and
restored on launch.

While waiting for `/agent`: the new turn shows the owner's message and a "Thinking..." line with
three-dot animation. Send and the mic are disabled; the box stays editable. After 10 s the line becomes "Still working...".

`/agent` outcomes:
| Result | What the owner sees |
|---|---|
| 200 | AgentTurn: reply, did, filing, sources, pending (below) |
| 503 | Fall back: `POST /capture {text}`. On 202, the turn shows: "Saved as a note. The assistant isn't set up yet, so it will be filed once it is." + EntryRow. Set AI-unavailable flag. |
| 5xx other | Fall back the same way; copy: "Saved as a note. The assistant couldn't answer just now." |
| timeout / network | No fallback (the server may have it). Turn shows "No answer. Your text is still in the box." with buttons **Try again** (resend) and **Save as note** (`/capture`). Draft is kept. |
| 422 (string) | Show `detail` under the box; draft kept |
| 401 | Go to Setup; draft kept on device |
If the fallback `/capture` also fails: "Couldn't save. Your text is still in the box." Draft kept.

#### AgentTurn card (top to bottom)

1. Owner's message (`accentSoft` bubble, right-aligned, max 85% width; long text clamps to 6 lines
   with "Show more").
2. **Reply** (`body`, CitedText): `[E3]` markers become numbered SourceChips inline (1, 2, ... in
   order of first appearance); other bracket handles like `[O2]`, `[A1]` are removed.
3. **Done** (only if `did` non-empty): each item a row with `checkmark-circle` (success) and the text.
4. **Filing** (only if `saved_entry_ids` non-empty): one compact EntryRow per id, polled with
   `GET /entries/{id}` until `done`/`failed` (see API.md). When done, the row shows the pages it
   touched as ThingChips.
5. **Sources** (only if `sources` non-empty): "From your notes", SourceChips numbered as in the reply.
6. **Questions waiting for you** (one ConfirmBar per `pending` suggestion):
   - Question: the suggestion `title` ("Merge "Zed K." into "Zed Kaya"?"), body below in subhead.
   - Buttons: **Yes, merge** / **Yes, delete** (danger) and **No** (secondary).
   - Yes → `POST /suggestions/{id}/accept`, button shows a spinner, others disabled. On 200: bar
     becomes a done row "Merged." / "Deleted." with check; invalidate everything. On 409: show
     `detail`, keep No. On 503: "The assistant isn't set up yet, so this can't be done now. It is
     waiting in Suggestions." On 404: "Already decided."
   - No → `POST /suggestions/{id}/dismiss`; on 200 bar becomes "Left as it is."
   - Not answered: it stays in the Suggestions tab too.

Turn history sent to `/agent`: the last 20 turns (user + assistant messages) of this session, from
turns that reached the agent (fallback turns are left out). Assistant content = `reply`, plus
`"\n\nDone: " + did.join("; ")` when `did` is non-empty, plus "\n\n(The owner said yes.)" or
"(The owner said no.)" after a decision. Empty turns skipped. Session = until "New conversation"
or the app process ends (kept in memory, not on disk).

#### Inputs

- **Voice**: tap Mic → the input row becomes a recording bar: red dot, timer "0:12", **Cancel**
  (x) and **Send** (arrow). Or press and hold Mic: records while held, release sends; releases
  under 1 s are discarded with toast "Hold to record, or tap to start." Record AAC `.m4a`
  (`audio/m4a`), mono, 64 kbps; stop automatically at 10 minutes. First use asks microphone
  permission; denied → toast "Microphone access is off. Turn it on in Settings." with no retry loop.
  Upload via `/capture/file`. 503 "Voice notes are not set up yet" → turn line "Voice notes aren't
  set up on your server yet. Type it instead." (the recording is discarded after that message).
- **Photo**: Camera or Photos (`expo-image-picker`, up to 5 at once from Photos). Every image is
  converted with `expo-image-manipulator` to JPEG, longest side 2048 px, quality 0.8, before it is
  added as a chip. This handles HEIC. On web, the picked file is used as-is if it is JPEG, PNG,
  GIF or WebP; anything else shows "This kind of image can't be sent. Try a JPEG or PNG."
- **PDF**: `expo-document-picker`, type `application/pdf`. Over 25 MB is refused before upload:
  "This file is over 25 MB."
- Max 5 attachments in the box; the tool buttons disable at 5.
- **Prefill**: Home accepts the route param `prefill`. On arrival, if the box is empty, the text is
  set to it and the input is focused with the cursor at the end; if the box has text, `prefill` is
  added on a new line at the end. The param is cleared after use.

#### EntryRow (in Recent and anywhere notes are listed)

Left: kind icon (text `create-outline`, link `link-outline`, photo `image-outline`, pdf
`document-text-outline`, voice `mic-outline`) in a 32 pt surfaceAlt circle; for photos a 44 pt
AuthImage thumbnail instead. Middle: first 3 lines of `raw_text`, or for empty raw_text: link host
("nytimes.com"), "Photo", "PDF", "Voice note". Under it: up to 4 ThingChips from `things` (days
removed, `created` ones marked with a small "new" dot), "+3" if more. Right top: date; right bottom:
StatusPill. Tap on the icon, text, date or status → `entry/[id]`. The chips sit in their own row
under that area (aligned with the text), outside the tappable part, so each chip is its own button;
the same goes for FactRow's page chip and its "From the web" link.

### 4.2 Note (`app/entry/[id].tsx`, builder HOME)

Purpose: show one note and everything filed from it.

Layout:
1. Meta line: kind label ("Note", "Link", "Photo", "PDF", "Voice note") · date and time · StatusPill.
2. **Original**: text in full (selectable); link: card with host, full URL, "Open link"; photo:
   AuthImage full width, tap → `file/[entryId]`; PDF: row "Open PDF" → `file/[entryId]`;
   voice: transcript (`raw_text`) under "What was said".
3. **Status block** (only when not `done`):
   - `pending`: "Waiting to be filed." + subhead: AI-unavailable flag set → "The assistant isn't set
     up on your server yet, so this will be filed once it is."; waiting more than 10 minutes → "It will
     be filed once the assistant can get to it."; else "This usually takes under a minute."
   - `processing`: "Filing now..."
   - `failed`: Card with `alert-circle` danger, "Couldn't file this", the cleaned error (API.md),
     "Tried {attempts} times." and button **Try again** → `POST /entries/retry`, then toast
     "Trying again. It can take a few minutes." and resume polling.
4. Sections (hidden when empty), titled:
   - **New pages**: ObjectRows of `things` with `created: true`.
   - **Mentioned**: ObjectRows of the rest.
   - **Notes added**: FactRows (owner's page shown as ThingChip before the text).
   - **Lines drawn**: LineRows (sentence form, see 4.5), with "was ..." when set.
   - **Ended**: `ended_links` and `ended_facts`, muted, "until {date}".
   - **Tags**: TagChips.
   - **Suggestions it raised**: kind + title rows. Only pending and saved ones are tappable (with a
     chevron) and open Suggestions on New or Saved; accepted and dismissed ones are plain rows.
Polls while `pending`/`processing` (API.md). 404 → the "404 note" copy.

### 4.3 Original file (`app/file/[entryId].tsx`, builder HOME)

Full-screen dark background regardless of theme, close button (x) top left, share
(`share-outline`) top right on native only (shares the downloaded file). Photo: pinch to zoom,
double-tap to zoom 2x, AuthImage. PDF: native, WebView of the downloaded local file; web, iframe of
an object URL with "Open in a new tab". Loading: centered spinner with "Loading...". 404: "This file
isn't there any more." 503: "File storage isn't set up on your server."

### 4.4 Browse (`app/(tabs)/browse.tsx`, builder BROWSE)

Layout:
1. Header "Browse", right IconButton `pricetags-outline` → Tags.
2. SearchField, placeholder "Search names", 250 ms debounce, clear button.
3. Filter chips, one row, horizontally scrollable, single select:
   **All main** · People · Companies · Ideas · Events · Talks · Photos · PDFs · Places · Opinions · Other.
   Mapping: All main `main=true`; People `type=person`; Companies `company`; Ideas `idea`;
   Events `event`; Talks `talk`; Photos `photo`; PDFs `pdf`; Places `place`; Opinions `opinion`;
   Other `main=false` minus types event, talk, photo, pdf, place, opinion, day (client filter).
4. Results: ObjectRows (sorted by name as the server sends them), infinite scroll, 50 per page
   (200 for Other, because of the client filter). Photos filter shows a 3-column grid of tiles.
5. When searching with **All main**: main results first, then a section "Also found" with
   attached matches (`main=false&q=...`, days removed), max 20.

Days are never listed. Events and talks show their date in the row subtitle; talk rows show the
`displayName`.

States: empty map: EmptyState `search-outline` "Nothing here yet" / "Pages appear as you add notes
on Home." Empty filter: "No {plural label} yet." Search no match: "Nothing called "{q}"." / "Try a
shorter name, or ask on the Ask tab." Loading: 8 ObjectRow skeletons.

### 4.5 Page of an object (`app/thing/[id].tsx`, builder BROWSE)

Purpose: everything known about one object. No edit controls of any kind.

**Header**
- Main object (person, company, idea): KindIcon 56 pt in a tinted circle, name in `title`, kind
  badge, "You" / "Assistant" badge if `is_self` / `is_agent`. Feels primary: larger icon,
  `surface` card with the kind tint as a 4 pt top border.
- Attached object: KindIcon 32 pt, name in `titleSmall`, a line "{Kind} · {date}" (date from the
  day line if any), all on `bg` with no card. Feels secondary.
- Aliases: "Also called Zed K., Zeddy" (footnote, muted). Hidden when none.
- `summary` (body, muted) when present.
- Tags: TagChips, wrapping.
- Photo object: the image (AuthImage, 4:3, cover) right under the header; tap → file viewer.
  PDF object: button **Open PDF**.
- Shortcuts row (Buttons, secondary, small): **Tell the agent** (`chatbubble-outline`) →
  `tellAgent(name)` = Home with prefill `About {name}: `; **Ideas from this** (`bulb-outline`) →
  `POST /things/{id}/suggest {mode:"ideas"}`; **Who's relevant** (`people-outline`) →
  `{mode:"people"}`. On the Assistant's page, the two suggest shortcuts are hidden.
  - While running: the button shows "Thinking...", others disabled.
  - Result: an inline block under the row, "New suggestions" with SuggestionCards (same decisions
    as the Suggestions tab), or "Nothing new right now." (fades after 4 s). 503 → AI banner text in
    the block.

**Sections, in this fixed order, each hidden when empty, title with count ("Talks 4")**
1. **Notes**: `facts`. FactRow: text; date range if any; origin `web` → a line "From the web ·
   {host}" with `globe-outline`, tap opens `source_url`; tap the row → its note (`entry_id`).
2. **Talks**: AttachedRows (name via displayName, date, relation as subtitle e.g. "took part in").
3. **Events**: AttachedRows with date.
4. **Photos**: 3-column grid of square AuthImage tiles (`file_entry_id`), tap → photo's page.
5. **PDFs**: AttachedRows with `document-text` icon.
6. **Opinions**: AttachedRows; subtitle shows whose: "Yours" when the relation is "thinks" from
   the owner's page, "Assistant's" when from the Assistant's page (look it up in `lines`), else
   the relation.
7. **Lines**: `lines` minus lines to event/talk/photo/pdf/opinion/day (they live in sections
   above). Grouped by direction + relation. Group heading reads as half a sentence:
   outgoing "{this name} {relation}" ("Mehmet works at"), incoming "{relation} {this name}"
   ("dating Mehmet"). Rows: ObjectRow of the other end with kind badge; subtitle: date range,
   `note`, and "was {was}" in `textFaint` italic when `was` is set. Line tags as small TagChips.
8. **History** (collapsed by default, header "History {n}", chevron): past notes ("until 12 Nov",
   muted) and past lines (sentence form "Mehmet dating Selin", "ended 12 Nov", "was ..." when set).
9. **Sources**: compact EntryRows of `entries` ("The notes this page came from").

Long content: each section shows 10 items then "Show all {n}" (expands in place). Lines groups show
all. Notes never clamp.

States: loading → header skeleton + 2 section skeletons; 404 → standard 404 state (a merged or
deleted page). A `day` page reached by an old link: title is the formatted date, and it lists the
events and talks on it (from `lines`), nothing else.

### 4.6 Tag (`app/tag/[name].tsx`, builder BROWSE)

Header title `#name`. Sections: **Pages** (ObjectRows, days removed, main first then attached),
**Lines** (LineRows in sentence form), **Notes** (EntryRows), **Often with** (`related` as
TagChips with counts). Footer link "All tags" → Tags. 404: "This tag no longer exists." / "It may
have been merged into another." Empty sections hidden.

### 4.7 Tags (`app/tags.tsx`, builder BROWSE)

SearchField "Find a tag" (client filter), then rows: `#name` and "{things} pages · {entries} notes"
(zero parts left out). Sorted A to Z as served. Tags with `/` show the parent in textFaint
("ideas/**start-up**"). Empty: "No tags yet." / "Tags are added as notes are filed."

### 4.8 Ask (`app/(tabs)/ask.tsx`, builder MORE)

Layout:
Same shape as Home: the header and box stay fixed at the top and the turns scroll under them;
each turn is a Card with the question in the shared OwnerBubble (6 lines, then "Show more").
1. Header "Ask", right IconButton `create-outline` "New conversation" (when there are turns and no
   question is waiting).
2. Box (Card): TextInput "Ask about anything you've noted", SendButton (same as Home). Under it a row: Switch
   **Search the web too** (off by default, reset to off on each launch) and one line in footnote:
   "Only used when your notes don't have the answer. Web results are shown apart."
3. Turns, newest first. Each AskTurn:
   - The question (accentSoft bubble).
   - The answer (CitedText). The paragraph that starts "From the web:" and everything after it is
     rendered in a separate block with `globe-outline` and title "From the web".
   - **From your notes**: SourceChips numbered as in the answer.
   - **From the web** (when `web_sources`): rows title + host, open in browser.
   - **Looked at**: ThingChips of `things` (days removed), max 8 then "+n".
History: last 20 turns, same rules as Home. Draft kept until 200.

States: first use: EmptyState `chatbubble-ellipses-outline` "Ask your notes" / "For example: What
did Zed say about Nimbus? Who do I know in payments?" 503: question stays in the box, turn shows
"The assistant isn't set up on your server yet, so questions can't be answered. You can still
browse everything." Network: "Can't reach your server. Your question is still in the box."

### 4.9 Map (`app/(tabs)/map.tsx`, builder MORE)

Purpose: see the whole map and jump into it.

Layout:
1. Header "Map". Right: IconButton `funnel-outline` with a dot when filters are on.
2. Filter bar (always visible, one scroll row): type chips (multi-select) People, Companies,
   Ideas, Events, Talks, Places, Photos, PDFs, Opinions; then selected tags as removable TagChips;
   then "+ Tag" chip opening a sheet (searchable list from `GET /tags`, multi-select, line "Pages
   must have every tag you pick."). "Clear" chip when any filter is on.
   Request: `GET /graph?types=...&tags=...&limit=5000`.
3. Canvas (`react-native-svg`, pan and pinch with gesture-handler, double-tap to fit).
4. Footer pill when capped (see below).

Drawing:
- Day nodes and their edges are removed before anything else.
- Layout: force-directed computed in JS once per data set (cap 300 iterations, run in chunks so
  the UI never blocks; show "Arranging..." until done); unconnected nodes go on an outer ring.
  Positions cached per filter combination for the session.
- Node: main radius 10 + min(lines, 10) * 0.6; attached radius 5; fill = kind colour; `is_self`
  gets a 2 pt accent ring. Edges: hairline, `border` colour, 60% opacity.
- Labels: main nodes show name when zoom ≥ 0.7; attached only when zoom ≥ 1.6. Labels truncate at
  20 chars.
- Tap a node (hit area at least 44 pt) → its page. No long-press menus.

Scale:
- 0 nodes, no filters: EmptyState `git-network-outline` "Your map is empty" / "Pages and lines
  appear here as you add notes."
- 0 nodes with filters: "Nothing matches these filters." + **Clear filters**.
- Up to 300 nodes: show all.
- Over 300: keep the 300 with most lines (main objects first on ties), and the edges between
  them. Footer pill: "Showing 300 of 2,143. Add a filter to see the rest." If the server returned
  exactly 5000: "of more than 5,000".

### 4.10 Suggestions (`app/(tabs)/suggestions.tsx`, builder MORE)

Layout:
1. Header "Suggestions". Right: Button (small, secondary) **Look for new ones** (`sparkles-outline`)
   → `POST /suggestions/run`; while running "Looking..."; result toast "Found 3 new ones." or
   "Nothing new this time."; 503 → toast "The assistant isn't set up on your server yet."
2. Segmented: **New** (`status=pending`) · **Saved** (`status=saved`).
3. SuggestionCards, newest first. Pull to refresh.

SuggestionCard (shared component, see 5):
- Top line: kind icon + label: idea `bulb-outline` "Idea"; link `git-branch-outline`
  "Connection"; duplicate `copy-outline` "Possible duplicate"; delete `trash-outline` "Delete
  request". Right: date.
- Title (`headline`; for `link` the arrows render as `→` with the two names as ThingChips).
- Body (`subhead`, muted) when present.
- "Based on" + ThingChips of `things` (tappable).
- Consequence (footnote, textMuted), exact copy:
  - idea: "Accept adds this idea as a page, joined to what it draws on."
  - link: "Accept draws this line between {A} and {B}."
  - duplicate: "Accept merges {things[0]} into {things[1]}. Nothing on either page is lost."
  - delete: "Accept deletes {name} and its notes and lines. This can't be undone."
- Buttons:
  - idea / link: **Accept** (primary) · **Save** (secondary, New tab only) · **Dismiss** (plain).
  - duplicate: **Merge** (danger) · **Not the same** (plain).
  - delete: **Delete** (danger) · **Keep it** (plain).
- Destructive accept (Merge, Delete) needs a second tap in the card: the first tap replaces the
  button row with a ConfirmBar (dangerSoft): "Merge these two pages?" / "Delete this page?" with
  **Yes, merge** / **Yes, delete** and **Cancel**. Cancel or 6 s of no action restores the row.
- While a request runs: the tapped button shows a spinner, all buttons in the card are disabled.
- On 200: the card collapses out with "Accepted." / "Dismissed." / "Saved." for 1 s first.
  Accept on an idea: the collapsed line is "Added. Open page" linking to the new idea (find it by
  `GET /things?type=idea&q={title}`; if not found, just "Added.").
- 409: the card stays, shows `detail` in danger text, Accept hidden, Dismiss kept.
- 404: card removed, toast "Already decided."
- 503 on accept: card stays, text "The assistant isn't set up on your server yet, so this can't be
  accepted now." Dismiss and Save still work.

States: New empty: EmptyState `sparkles-outline` "Nothing to decide" / "Ideas and connections
appear here as your map grows." + **Look for new ones**. Saved empty: "Nothing saved" / "Save a
suggestion to come back to it."

### 4.11 Settings (`app/settings.tsx`, builder MORE)

Sections (grouped list rows):
1. **Server**: "Address" (value, selectable), "Token" (`••••` + last 4), "Status" ("Connected" /
   "Can't reach it", from `GET /health`). No edit fields here; to change, use Sign out.
2. **The assistant**: row **Tidy now** → `POST /agent/tidy`; while running "Tidying..."; result
   inline list of what it did, or "Nothing needed tidying."; 503 → "The assistant isn't set up on
   your server yet." Row **Try failed notes again** → `POST /entries/retry` → toast "{n} notes will
   be tried again." or "No notes had failed."
3. **What the assistant did on its own**: `GET /agent/log`, rows text + date, newest first, first 20
   then "Show all". Empty: "Nothing yet. Once a day it tidies tags and fixes misfiled pages, and
   lists what it did here."
4. **About**: "Version {expo-constants version} ({build})".
5. **Sign out** (danger text row). Tap → inline ConfirmBar "Sign out of this server? Your notes stay
   on the server." **Sign out** / **Cancel**. Clears the token, the query cache and the session
   turns, keeps the address, goes to Setup.

## 5. Component inventory (`src/components/ui/**`, foundation)

Props are the minimum; foundation may add optional ones. All take `style?` and `testID?`.

| Component | Props | Notes |
|---|---|---|
| `Screen` | `children, scroll?: boolean, refreshing?, onRefresh?, edges?` | safe area, bg, 16 gutter, max width 680 |
| `Header` | `title, large?: boolean, right?: ReactNode, offline?: boolean` | shows `Offline` pill when offline |
| `Text` | `variant: 'largeTitle'|'title'|'titleSmall'|'headline'|'body'|'callout'|'subhead'|'footnote'|'caption', tone?: 'default'|'muted'|'faint'|'accent'|'danger'|'success', numberOfLines?, selectable?` | the only text component |
| `Button` | `label, onPress, variant: 'primary'|'secondary'|'plain'|'danger', size?: 'md'|'sm', icon?, loading?, disabled?, fullWidth?` | 44 pt min height (sm: 36 + hitSlop) |
| `IconButton` | `icon, onPress, accessibilityLabel, tone?, badge?: boolean` | 44 x 44 |
| `Card` | `children, padded?: boolean, accentTop?: string` | surface, md radius, hairline border |
| `ListRow` | `title, subtitle?, left?, right?, onPress?, chevron?` | 44 pt min, hairline separator |
| `KindIcon` | `type, size?: number, tinted?: boolean` | icon from kinds table; tinted = circle background |
| `KindBadge` | `type` | icon + label pill in kind colours |
| `ObjectRow` | `thing: {id,name,type,summary?,tags?,file_entry_id?,is_self?,is_agent?}, subtitle?, onPress?` | KindIcon (or photo thumb), displayName, KindBadge, You/Assistant badge; default onPress = openThing |
| `ThingChip` | `thing: ThingRef, showNew?: boolean` | kind icon + name, kind tint; renders plain non-tappable date text for `day` |
| `TagChip` | `name, count?, onPress?, onRemove?` | `#name`, surfaceAlt; default onPress = openTag |
| `SourceChip` | `index: number, entryId` | small numbered circle chip; onPress = openEntry |
| `CitedText` | `text, sources: AskSource[]` | replaces `[E3]` markers with SourceChips numbered by first appearance; strips other `[X1]` handles; splits off "From the web:" block |
| `Section` | `title, count?, children, items?: unknown[], collapsible?, defaultCollapsed?, limit?` | renders nothing when `items` is empty; "Show all {n}" past `limit` |
| `EmptyState` | `icon, title, body?, action?: {label, onPress}` | centred, muted |
| `ErrorState` | `error: AppError, onRetry?` | picks copy from the shared state table by error kind |
| `LoadingState` / `Skeleton` | `Skeleton: {variant: 'row'|'card'|'header'|'tile', count?}` | shimmer off with Reduce Motion |
| `StatusPill` | `status: 'pending'|'processing'|'done'|'failed'` | Waiting (warning) / Filing (accent, dots) / Filed (success) / Couldn't file (danger) |
| `ConfirmBar` | `question, detail?, confirmLabel, cancelLabel, destructive?, onConfirm, onCancel, busy?` | inline Yes/No bar; never a system alert |
| `Toast` | `show(message, {tone?})` via `useToast()` | bottom, above tab bar, 2.5 s, one at a time |
| `Segmented` | `options: {value,label,badge?}[], value, onChange` | selection haptic |
| `FilterChips` | `options: {value,label}[], value: string|string[], multi?: boolean, onChange` | horizontal scroll |
| `SearchField` | `value, onChangeText, placeholder, autoFocus?` | search icon, clear button |
| `Banner` | `tone: 'warning'|'danger'|'info', text, action?` | used for AI not set up, offline |
| `EntryRow` | `entry: EntryOut | EntryDetail, compact?: boolean` | as in 4.1; default onPress = openEntry |
| `LineRow` | `line: LinkOut, from?: string /* this page id */` | sentence form, was, dates, tags |
| `FactRow` | `fact: FactOut, showThing?: boolean` | web origin line |
| `SuggestionCard` | `suggestion: SuggestionOut, showSave?: boolean, onDecided?: (s) => void` | all logic of 4.10 lives here, so Browse and Home reuse it |
| `AuthImage` | `entryId, style, contentFit?` | adds the token; native expo-image with headers, web blob URL |

Shared helpers (`src/lib/**`): `displayName(thing)`, `kindOf(type)`, `formatDate`,
`formatTime`, `formatRange`, `cleanError(entry.error)`, `isOnlyUrl(text)`, `hostOf(url)`,
`isDay(type)`, `withoutDays(list)`, nav helpers (2), `useAiStatus()` (flag set by any 503 from an
AI endpoint, cleared by any 2xx from one), `toAppError(err)` →
`{kind:'offline'|'auth'|'notFound'|'conflict'|'tooLarge'|'unsupported'|'invalid'|'aiOff'|'server', message}`.

Query hooks (`src/api/**`) wrap every endpoint in API.md, with the query keys listed there, and a
global 401 handler that clears the token and routes to Setup.

Packages foundation adds (builders do not): `expo-image`, `expo-image-picker`,
`expo-image-manipulator`, `expo-document-picker`, `expo-audio`, `expo-file-system`,
`expo-secure-store`, `expo-haptics`, `expo-web-browser`, `expo-constants`, `react-native-svg`,
`react-native-gesture-handler`, `react-native-webview` (PDF on native).

## 6. Interface logic rules

The app must keep every one of these. Each builder checks their screens against this list.

1. No control ever edits, renames, retags, merges or deletes anything directly. No swipe actions,
   no long-press menus with such actions, no "Edit" anywhere.
2. Delete and merge appear only as answers to a pending request (`duplicate` / `delete`
   suggestions), in a ConfirmBar or SuggestionCard. Nowhere else.
3. `POST /things/merge` and `POST /tags/merge` are never called.
4. A decision is shown as done only after the server returns 200. No optimistic removal.
5. Destructive accepts take two taps inside the card. Never `Alert.alert`.
6. Accept, Dismiss and Save can each be tapped once; the card is locked while a request runs.
7. After any confirmed write (accept, dismiss, save, agent `did`, capture, retry, tidy), invalidate
   the affected queries (API.md table). If the page on screen was merged or deleted, it shows the
   404 state on refetch, not stale data.
8. A duplicate is merged `things[0]` into `things[1]`; the card names both in that order.
9. Talks with the same name and "(2)", "(3)" are different conversations. Never group them, never
   mark them as duplicates, always show the suffix.
10. Days are not pages: never in Browse, search results, Map, chips or tag pages. Dates show on
    events and talks instead. No link ever points to a day.
11. Opinions are labelled "Yours" or "Assistant's", never attributed to anyone else. What someone
    else thinks is shown as a talk.
12. Only `facts` show as notes; `past_facts` and `past_lines` show only under History, marked with
    their end date. Nothing past is shown as current.
13. A line whose `was` is set shows "was {was}"; it is the same line reworded, not two lines.
14. Notes with `origin: "web"` always show "From the web" and the host; never presented as the
    owner's own words.
15. Lines to attached objects appear in their section (Talks, Events, ...) and not again under Lines.
16. An entry's status is shown exactly: Waiting, Filing, Filed, Couldn't file. A pending entry is
    never shown as failed, and a failed one always shows its cleaned error and **Try again**.
17. `pending` with no AI keys is normal: say it will be filed once the assistant is set up. Never
    suggest re-sending.
18. Polling stops at `done`/`failed`, when the screen is not focused, or after 5 minutes.
19. Typed text, attachments and recordings stay in the box until the server returns 2xx.
20. A message that is only a link goes to `/capture {url}`, never to `/agent`.
21. If `/agent` returns 503 or 5xx, the text is saved with `/capture` and the turn says so.
    On timeout/network, nothing is sent twice automatically.
22. Pending requests from the agent are answered with `/suggestions/{id}/accept` or `/dismiss`,
    not by sending "yes" as a message.
23. Photos are converted to JPEG before upload; HEIC is never sent.
24. Every request except `/health` carries the token, including images and PDFs. No bare file URLs.
25. A 401 anywhere clears the token and opens Setup with the address kept. The draft is kept.
26. Validation errors (422 with an array `detail`) are never shown raw.
27. Status codes, exception names, ids and words like "entity", "node", "fact", "LLM" never appear
    in the interface.
28. The owner's page and the Assistant's page are always labelled "You" and "Assistant", and have
    no delete request button (no page has one).
29. Web search is off by default in Ask, resets each launch, and the box on Home never uses it.
30. Every list hides empty sections; every screen has loading, empty, error and offline states.
31. Names always render through `displayName`; dates through `src/lib/dates.ts`.
32. Every tappable element is at least 44 pt and has an accessibility label.

## 7. Builder checklist

Before reporting done: light and dark mode; iPhone SE width (320 pt) and Pro Max; Dynamic Type at
the largest size without clipping; the web build at 390 px and 1280 px; the demo server with no
AI keys (every AI path shows the "not set up" copy, nothing hangs, nothing is lost); a 401 by
using a wrong token; airplane mode.
