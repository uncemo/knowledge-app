# Knowledge (iPhone app)

Expo SDK 57, expo-router, strict TypeScript, @tanstack/react-query. The design is in
[docs/app/DESIGN.md](../../docs/app/DESIGN.md) and the API contract in
[docs/app/API.md](../../docs/app/API.md).

```bash
cd apps/mobile
npm install
npm run ios          # iPhone simulator (Expo Go or a dev build)
npm run web          # the web build, used to check the UI
npm run typecheck    # tsc --noEmit
npm run lint         # expo lint
npm run export:web   # expo export --platform web
```

On first launch the app opens **Setup** and asks for the server address and the token. They are
kept on the device (Keychain on iOS, localStorage on web). To switch servers: Settings > Sign out.
Set `EXPO_PUBLIC_SERVER_URL` in `apps/mobile/.env` to prefill the address (see `.env.example`).

## Against the local demo server

The demo server is a local API with made-up data and no AI keys. It cannot touch the real data.

```bash
# from the repo root; needs the local Postgres running (see the root README)
PORT=8100 apps/api/scripts/demo_server.sh            # http://127.0.0.1:8100
PORT=8100 apps/api/scripts/demo_server.sh --reset    # wipe the demo data and seed it again
```

In the app: address `http://127.0.0.1:8100`, token `demo-token`. The demo server listens on
127.0.0.1 only, so use the iOS simulator or the web build on this Mac, not a real iPhone.

The demo data (`apps/api/scripts/seed_demo.py`) covers every state the screens show: the "Me" and
"Agent" pages, people, companies, ideas, events with days, talks (two with Zed today, the second
one "(2)"), opinions held by Me and by the Agent, a photo and a PDF with real files, a past note
and a reworded line (Selin "was dating" -> "ex-partner of" Mehmet), notes from the web, tags,
notes that are filed / waiting / failed, and pending suggestions of every kind.

With no AI keys, `POST /agent`, `/ask`, `/suggestions/run`, `/things/{id}/suggest`, `/agent/tidy`
and accepting a suggestion return 503: the app shows "The assistant isn't set up on your server
yet." Notes sent from Home are saved and stay "Waiting". Dismiss and Save still work.

**Web build and CORS:** the API has no CORS middleware yet, so a browser on `localhost:8081`
cannot call it (the preflight gets 405). Until `CORSMiddleware` is added to `apps/api/app/main.py`,
check screens in the iOS simulator, or open the web build through a same-origin proxy.

## Against the real server

On the Setup screen, enter:

- **Address:** the API's public `https://` address (the Railway URL, or its custom domain).
  `https://` is added if you leave it off, and a trailing `/` is dropped.
- **Token:** the server's `API_TOKEN`.

Setup checks both before saving (`GET /health`, then `GET /entries?limit=1` with the token) and
says plainly which one is wrong. Nothing else is needed; the app never talks to Supabase
directly, and no address or token is built into the app. To switch between the demo and the
real server: Settings > Sign out, then Setup again.

## Building for TestFlight (later; not done yet)

Nothing here has been run. When it is time:

```bash
cd apps/mobile
npm install -g eas-cli
eas login                 # the uncemo Expo account (app.json "owner")
eas init                  # links the project and writes extra.eas.projectId into app.json
eas build:configure       # creates eas.json; keep a "production" profile with "autoIncrement": true
eas build --platform ios --profile production   # signs with the Apple account, bundle id com.uncemo.knowledge
eas submit --platform ios --latest              # uploads the build to App Store Connect / TestFlight
```

No server address goes into `eas.json` or the build: the owner enters the address and token on
the Setup screen on the phone, as above. Before the first build, check `version` in `app.json`
and that the icon and splash in `assets/images` are final.

## Where things live

| Path | What | Owner |
|---|---|---|
| `app/_layout.tsx` | providers, theme, 401 handling, redirect to Setup | foundation |
| `app/setup.tsx` | connect to a server | foundation |
| `app/(tabs)/_layout.tsx` | the five tabs, Suggestions badge | foundation |
| `app/(tabs)/index.tsx`, `app/entry/[id].tsx`, `app/file/[entryId].tsx` | Home, Note, Original file | HOME |
| `app/(tabs)/browse.tsx`, `app/thing/[id].tsx`, `app/tag/[name].tsx`, `app/tags.tsx` | Browse, Page, Tag, Tags | BROWSE |
| `app/(tabs)/ask.tsx`, `app/(tabs)/map.tsx`, `app/(tabs)/suggestions.tsx`, `app/settings.tsx` | Ask, Map, Suggestions, Settings | MORE |
| `src/api` | typed client, `ApiError`, types for every response, react-query hooks and keys | foundation |
| `src/theme` | colour tokens (light/dark), kind colours, type scale, spacing, `useTheme()` | foundation |
| `src/storage` | token/address (secure), plain key-value (drafts), session state, `signOut()` | foundation |
| `src/components/ui` | every shared component in DESIGN.md 5 | foundation |
| `src/lib` | dates, names, kinds, errors, nav helpers, haptics, AI status, offline flag | foundation |
| `src/features/<home|browse|more>` | screen-specific code | each builder |

### Notes for builders

- Import shared code from the barrels: `@/src/api`, `@/src/components/ui`, `@/src/lib`,
  `@/src/theme`, `@/src/storage`.
- Navigate only with the helpers in `src/lib/nav.ts` (`openThing`, `openTag`, `openEntry`,
  `openFile`, `openUrl`, `tellAgent`, `openSettings`, `openTags`, `openSuggestions`).
- After a write the server confirmed, the mutation hooks already refresh what changed
  (`invalidateAfterWrite`). `useEntry(id, { poll: true })` polls per API.md and refreshes
  everything when the note is filed; call `restartPolling()` after a retry.
- `useDecideSuggestion()` never refreshes the suggestion lists by itself (so a card can show
  "Accepted." first); pass `refreshList: true` or call `invalidateSuggestions(qc)`.
  `SuggestionCard` already does all of this.
- `toAppError(err)` gives a kind and plain words; `ErrorState` picks the shared copy.
- `useAiStatus()` / `setAiUnavailable()` hold the "assistant not set up" flag; `AiBanner` shows it.
- `onSignOut(cb)` (from `@/src/storage`) fires on Sign out and on a 401: clear in-memory
  conversations there. Drafts in `kvGet`/`kvSet` are kept.
- Stack screens have a native header; render `<Screen edges={[]}>` there. Tab screens use
  `<Screen>` (top safe area) with `<Header>`. For a FlatList, use `useListContentStyle()`.
