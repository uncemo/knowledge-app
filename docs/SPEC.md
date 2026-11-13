# Personal Knowledge App: Project Spec

Owner: Doruk
Status: idea agreed, nothing built yet
Date: 13 November 2026

This file is the brief for building the project with Claude Code. Read it fully before writing code. Build in the milestone order at the bottom.

---

## 1. What it is

A private iOS app where I put in anything I know, in any form, and an AI turns it into a connected map of my life and ideas. The AI organises it, links it, and suggests new ideas and connections back to me.

It covers everything in one place: personal life, people I know, startup ideas, business ideas, things I learn, companies, places.

**Example.** I type "Selin is dating Mehmet". The app creates a page for Selin and a page for Mehmet if they don't exist, stores the relation "dating" between them with today's date, and tags it. Later I add "idea: rent splitting app for student houses" and "Mehmet works in payments". The AI suggests: "Mehmet could be worth talking to about your rent app idea."

## 2. Principles

1. **One input, zero forms.** A single capture box. I never choose a category or fill in fields. The AI does the filing.
2. **Any form of input.** Text, photos, screenshots, voice, links, PDFs. Everything is converted to text first, then goes through the same pipeline.
3. **Everything can link to everything.** People, ideas, companies and topics live in one graph, not in separate sections.
4. **Many tags.** No limit per item. The AI tags generously and keeps the tag list clean.
5. **Suggestions are not facts.** Anything the AI guesses stays in a separate suggestions feed until I accept it. Only what I entered or accepted is stored as true.
6. **History, not overwriting.** When a fact changes (a couple breaks up, someone changes job), the old fact is marked as ended with a date. It is not deleted.
7. **Private by design.** Single user, login required, encrypted storage, no public pages, no sharing.
8. **Capture must take seconds.** If adding something is slow, the app fails.

## 3. Building blocks

| Block | What it is | Examples |
|---|---|---|
| **Entry** | The raw thing I put in, kept forever as the source | a sentence, a photo, a voice note, a link |
| **Thing** | Anything that can have its own page | person, company, idea, topic, place, event |
| **Link** | A named relation between two things, with dates | Selin → dating → Mehmet; Mehmet → works at → Stripe |
| **Fact** | A statement about one thing | "Stripe charges 1.5% for UK cards" |
| **Tag** | A group label, usable on things, links and entries | #friends, #fintech, #ideas/startup |
| **Suggestion** | An AI proposal waiting for my decision | an idea, or a possible link |

Difference between a link and a tag: a link says how two specific things relate. A tag says which group something belongs to.

## 4. Inputs (version one)

| Input | How it becomes text |
|---|---|
| Text | used directly |
| Photo or screenshot | Claude vision reads it (whiteboards, chat screenshots, business cards, book pages) |
| Voice note | speech to text, then treated as text |
| Link | page content is fetched and cleaned, then summarised |
| PDF | text extracted, or sent to Claude as a document for scanned files |

The original file is always stored alongside the extracted text.

**Internet access.** The AI can search the web when I ask a question or when it would help to enrich a thing (for example looking up what a company does). Anything it finds online is stored with its source URL and marked as coming from the web, separate from what I entered myself.

## 5. What the AI does

### 5.1 Organise (on every entry)
- Extract things, links, facts and tags from the entry.
- **Match against existing things first.** "Selin", "selin" and "Selin Y." must resolve to the same page. Before extracting, retrieve the most similar existing things and pass them to the model so it can reuse their IDs. When unsure whether two things are the same, create a "possible duplicate" suggestion instead of merging.
- **Reuse existing tags.** Pass the current tag list to the model. Avoid near duplicates such as #startup, #startups, #start-up.
- Detect when an entry ends an earlier fact or link, and mark it as ended.

### 5.2 Connect
- Right after an entry is saved: a quick pass for links to related things already in the map.
- In the background (daily or weekly): a deeper pass looking for combinations across the whole map, especially across different areas of my life.

### 5.3 Think
- **Ask.** A chat that answers from my own knowledge, showing which entries the answer came from. Can use web search when my notes are not enough, and says which parts came from the web.
- **Idea suggestions.** Combine things from different areas into a proposed idea, always listing the source entries.
- **Personal link suggestions.** "These two people might know each other", "this person is relevant to this idea".
- **On demand.** A button on any page: "give me ideas from this", "who do I know relevant to this?"

### 5.4 Limits on the AI
- No speculation about people's private lives, feelings or health. Link suggestions about people stay harmless (shared school, shared industry, relevance to an idea).
- Dismissed suggestions are remembered so the same one is not proposed again.

## 6. Screens

1. **Capture and feed.** The capture box (text, camera, photo library, microphone, paste link, file). Below it, recent entries with what the AI extracted from each, and quick edit if it got something wrong.
2. **Page per thing.** Everything known about one person, company or idea: facts, links, tags, source entries, history.
3. **Tag page.** Everything under one tag, with counts and related tags.
4. **Graph.** The visual map, filterable by tag, type and area. Filters combine (#friends + #london).
5. **Ask.** Chat over my knowledge.
6. **Suggestions.** Feed of idea and link suggestions with accept, dismiss, save for later.

Also needed: search with tag autocomplete, merge two things, merge and rename tags, share sheet extension so I can send things to the app from other apps.

## 7. Tech stack

Same stack as ScentGraph, so nothing new to learn.

- **App:** React Native with Expo, iOS first, distributed through TestFlight.
- **Backend:** FastAPI (Python).
- **Database:** Postgres with the pgvector extension. One database holds the graph, the text and the embeddings.
- **File storage:** object storage (S3 compatible) for photos, audio and PDFs.
- **AI:** Claude API.
  - `claude-haiku-5-5` for routine extraction and tagging (cheap, runs on every entry)
  - `claude-sonnet-5-5` or `claude-opus-5-5` for idea generation, the deep connection pass and Ask
  - Structured output: use `client.messages.parse(..., output_format=PydanticModel)` so extraction always returns valid data. No beta header needed.
  - Web search: the built in server tool, `{"type": "web_search_20250305", "name": "web_search", "max_uses": 5}`. Newer versions of the tool exist, check the docs when implementing.
- **Embeddings:** Voyage AI, `voyage-4` at 1024 dimensions (Anthropic has no embedding model of its own). Use `input_type="document"` when storing and `input_type="query"` when searching.
- **Speech to text:** not decided. Options: on device iOS speech recognition (free, private) or a hosted transcription API.

Check current details at https://platform.claude.com/docs before implementing, since model names and tool versions change.

**Database size.** Small. Years of daily use is a few hundred megabytes including embeddings. The cost is AI calls, not storage.

## 8. Data model (first draft)

```
entries       id, kind (text|photo|voice|link|pdf), raw_text, file_url,
              source_url, created_at, status, embedding

things        id, name, type (person|company|idea|topic|place|event|other),
              summary, aliases[], embedding, created_at, updated_at

links         id, source_thing_id, target_thing_id, relation, note,
              started_at, ended_at, entry_id, origin (user|accepted_suggestion|web)

facts         id, thing_id, text, started_at, ended_at, entry_id,
              origin (user|accepted_suggestion|web), source_url

tags          id, name (unique, lowercase, "/" for nesting), created_at
thing_tags    thing_id, tag_id
entry_tags    entry_id, tag_id
link_tags     link_id, tag_id

entry_things  entry_id, thing_id            (which things an entry mentions)

suggestions   id, kind (idea|link|duplicate), title, body, payload (json),
              source_entry_ids[], source_thing_ids[],
              status (pending|accepted|dismissed|saved), created_at
```

Rules:
- Every link and fact points back to the entry it came from.
- Ending a fact sets `ended_at`. Nothing is hard deleted except by me.
- Accepting a link suggestion creates a row in `links` with origin `accepted_suggestion`.

## 9. Entry pipeline

```
capture → convert to text → embed entry
        → retrieve similar existing things and current tags
        → Claude extraction (structured output)
        → resolve to existing things or create new ones
        → save things, links, facts, tags
        → quick suggestion pass
        → show result in feed
```

Auto-save by default, with easy editing afterwards. The capture call should return immediately and the pipeline should run in the background, so the app never makes me wait.

## 10. API (first draft)

```
POST   /capture                 text, file or url
GET    /entries                 feed
GET    /things?type=&tag=&q=    list and search
GET    /things/{id}             page for one thing
PATCH  /things/{id}             edit
POST   /things/merge            merge duplicates
GET    /tags                    all tags with counts
GET    /tags/{name}             tag page
POST   /tags/merge              merge or rename
GET    /graph?tags=&types=      nodes and edges for the map
POST   /ask                     question over my knowledge, optional web search
GET    /suggestions             pending suggestions
POST   /suggestions/{id}/accept
POST   /suggestions/{id}/dismiss
POST   /suggestions/run         trigger the deep pass
```

Single user auth: one account, token based, every endpoint protected.

## 11. Privacy and security

- Login required, single user only.
- HTTPS everywhere, database encrypted at rest, files in a private bucket.
- No public pages, no sharing features.
- Use an AI provider that does not train on API data, and confirm this in the provider's terms.
- It is my own notebook: anything can go in.
- If this ever becomes a product for other users or companies, data protection law applies in full and privacy has to be designed in properly. That is a later decision.

## 12. Milestones

**M1. The brain (backend only).**
Database schema, capture endpoint for text, extraction with entity matching and tag reuse, fact history. A command line script to add entries and print what was extracted. Tests that run without calling the real AI.
*Done when:* I can add 30 real entries from the terminal and the things, links and tags come out right, with no duplicate people.

**M2. All inputs.**
Photos, voice, links, PDFs, file storage.

**M3. Ask and suggestions.**
Ask endpoint with sources and web search, quick suggestion pass, deep pass, accept and dismiss.

**M4. The app.**
Expo app: capture screen, feed, thing pages, tag pages, search.

**M5. Graph and polish.**
Graph view with filters, suggestions feed, share sheet extension, TestFlight.

**Later.** Input from my phone assistant bot, resurfacing old notes, widgets, import from other apps.

## 13. What has to be proven

Everything depends on suggestion quality. If most suggestions are obvious or wrong, the feed gets ignored and this becomes another notes app. So the first real test, after M3, is: after a few weeks of entries, does the AI give me suggestions I find useful?

The second risk is duplicates. If the same person ends up as three pages, the graph stops being trustworthy. Entity matching in M1 deserves the most care.

## 14. Open decisions

- App name
- Speech to text option
- Where to host the backend and database
- How often the deep suggestion pass runs
- Whether enrichment from the web happens automatically or only when I ask
