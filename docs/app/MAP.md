# Map tab: design spec

Owner: Map tab (`app/(tabs)/map.tsx`). Replaces the Around / Overview / group views and the
`react-native-svg` canvas. DESIGN.md 4.9 points here. Contract between the two builders:
`apps/mobile/src/features/more/graph/mapTypes.ts`.

## 0. Now 3D (2026-11-17) — read this first

The 2D Skia canvas was replaced by a 3D map. Where this note and the sections below disagree,
this note wins; the sections below describe the earlier 2D design (search, cards, cache and
stable placement still work as described).

- **Layout** (`layoutEngine.ts`): d3-force-3d. Groups are found with **Louvain** (label
  propagation merged everything into one group on dense maps) and placed as islands on a gently
  tilted plane; pages with no lines sit on rings around the edge. Cache keys `map.*.v4`.
- **Drawing** (`gl/engine.ts`, three.js through expo-gl): bubbles are **sphere impostors** (one
  point each, shaded in the fragment shader), lines are **screen-space triangle strips** (GL
  lines were ~50 ms/frame on the iOS Simulator), both opaque with colours pre-mixed with the
  background and fog. Names are Skia-drawn textures on billboards (canvas 2D on web), always on
  top, at most 36, landmarks (best connected 40) named at any zoom. Draws only when something
  changes.
- **Controls**: drag turns, pinch zooms toward the fingers, two fingers move, tap a bubble.
- **expo-gl pitfalls (iOS)**: keep the GLView *outside* the GestureDetector (moving it in the
  view tree stops presentation for good); GPU objects made in the first moments of a context can
  be lost, so the engine rebuilds at 0.4 s and 1.5 s and keeps drawing for 1 s after start,
  resize and refocus; a new `onContextCreate` gets the old engine's scene and camera; MSAA only
  on real devices (5× slower on the Simulator); `getParameter(FRAMEBUFFER_BINDING)` throws.
- **Zoom levels** (2026-11-17): the renderer finds the layout's islands again (`islandsOf`,
  same Louvain groups) and names each one after its central person (most lines inside the island; ties by overall rank;
  no people: its best page). An open island names its people first, and company and idea
  bubbles are drawn a little smaller. Tags travel with the map and its device cache. An island smaller than `ISLAND_OPEN_PT` (80 pt radius)
  on screen shows only its name; bigger, its 3 best pages are named, then any page whose bubble
  is big enough, small things up close. Names pop in (grow from 70% with a slight overshoot).
  Tapping a name selects its page; tapping an island's name flies in until it opens. Tilt is kept
  between `PITCH_MIN` (0.35) and `PITCH_MAX`; Fit returns to `PITCH_DEFAULT`. A colour key
  (`MapKey.tsx`) sits bottom left: the main kinds, and every kind with counts when opened.
- **Island name size** follows island size (pages passing the filter, against the biggest):
  ≥60% `islandBig` 19 pt, ≥25% `island` 15 pt, else `islandSmall` 12 pt (muted).
- **Island name count**: at most 10 island names with the whole map in view, rising to 20 at
  twice as close (`ISLAND_NAMES`, `ISLAND_NAMES_MAX`), biggest islands first.
- **Stress demo** (`demo_server.sh --stress`, `STRESS_LINES`): 1,000 people in 25 circles plus
  ~3,800 companies, ideas, places, talks, events, photos, PDFs and opinions. Measured 2026-11-17
  in the iOS Simulator: 20k person lines -> 25 islands, first arrange ~2 min; 100k -> one clump,
  ~3 min; every pair (499,500, people only) -> one ball, 86 MB, ~9 fps on a Mac. /graph is
  gzip-compressed (7.2 MB -> 2.2 MB at 20k) and fetches line tags in parts past 32,767 lines.
- **Filter**: tapping kinds in the key (`filterKinds` on MapCanvas) keeps those bright and dims
  the rest like focus does; only pages of those kinds are named, and only islands holding some
  keep their names (sized by how many they hold). "Show all" clears it. Focus wins over filter.
- **Simulator speed** (measured 2026-11-17, big demo): with nothing drawn a frame costs ~4 ms;
  bubbles ~3 ms; names ~1.5 ms; the ~8,600 line strips ~30 ms. It is per triangle, not per pixel:
  drawing at 1× and stretching (18 ms floor), 1 px lines and 16-bit indices barely helped, and
  splitting lines made it worse. So on the Simulator only (`lightMotion`) lines hide while the map
  moves and the idle spin is off: 60 fps in motion, lines back 120 ms after it rests. Phones draw
  everything.
- **Cheaper work** (2026-11-19; same picture, same names, checked against the old engine frame
  by frame; Node times on the stress map, the Simulator is ~12× slower):
  - *Fit and pinch*: the map's centre and spread (the sorts) are worked out once per scene;
    `fitCamera` / the pinch's zoom limit are then only trigonometry (a pinch event 1.9 ms -> ~0).
  - *Islands*: `islandsOf` and the layout's Louvain groups are cached per graph object (WeakMap),
    so opening the tab runs Louvain once, not three times (~25-40 ms each).
  - *Rebuild at 0.4 s / 1.5 s* remakes only the GPU buffers (new attribute objects over the same
    arrays): 26 ms -> ~0.
  - *Lines*: colour = `uBase + uTint * aShade` (background, the line colour's step from it times
    the opacity, and each line's long-line fade), so focus, filter and theme change uniforms only;
    a settling scene rewrites the same buffers in place; no per-line garbage. Focus 5.5 -> 0.7 ms,
    filter 3.9 -> 0.2 ms, a settling scene 4.3 -> 1.7 ms; the strips are made again only when the
    lines themselves change.
  - *Frame loop*: runs only while there is something to draw (motion, spin, fades, names still to
    draw, warm-up, a camera to save); stops at rest and while the tab is hidden, and the engine
    starts it again (`onWake`) whenever anything marks it dirty.
  - *Names*: choosing them allocates nothing per frame (reused arrays, cached name keys, no Map).
  - *First layout*: every chunk is one piece of work (a tick, a published scene, or the finish),
    so touches and frames run between any two. Past `BIG_CORE` (2,500 core pages) it gets fewer
    ticks (`MAX_TICKS × BIG_CORE / core`, at least 130) and cools to `ALPHA_MIN` by the last one:
    stress map 10.2 -> 7.5 s in Node, same islands and spacing; the big seed and smaller maps lay
    out exactly as before. A stress-map tick is still ~35 ms (~0.45 s in the Simulator), so
    gestures there still stall between ticks: the real fix is laying out off the JS thread (a
    worklet runtime or a worker) or on the server, sending positions with /graph.
  - */graph*: writes only mark the map stale (`refetchType: 'none'`; dismissing or saving a
    suggestion leaves it alone); `useGraph` is fresh for 5 minutes and fetches and re-renders only
    while the Map tab is focused, so a 7 MB answer is never parsed behind another tab.

## 1. What it is

One simple map of everything, like a city map: pan and pinch around it. No modes, no overview,
no groups, no "Centre here", no back bar, no filters. Zoomed out it is calm (main pages and You,
a few names); zooming in reveals more names, then the small things and their lines.

2D, drawn on the GPU with Skia. Pages keep their place over time: the map you saw yesterday is
the map you see today, with new pages grown next to their neighbours.

## 2. Packages (checked against Expo SDK 57, New Architecture)

| Package | Version | Status | Use |
|---|---|---|---|
| `@shopify/react-native-skia` | **2.6.2** (what `npx expo install` picks for SDK 57; in `expo/bundledNativeModules.json`) | to install | Canvas, Picture, paths, text. Peer: react >= 19, RN >= 0.78, reanimated >= 3.19.1. New Arch supported. Ships prebuilt iOS binaries (`react-native-skia-apple-ios`). |
| `react-native-reanimated` | 4.5.1 | installed | camera as shared values, UI-thread transforms. Skia 2 reads shared/derived values as props directly. |
| `react-native-worklets` | 0.10.1 | installed | `scheduleOnRN` (replaces `runOnJS` in Reanimated 4) to call JS from gestures. |
| `react-native-gesture-handler` | 2.32.0 | installed | Pan, Pinch, Tap (single + double), composed. Root view already in `app/_layout.tsx`. |
| `d3-force` | 3.0.x | installed | layout (first run, and placing new pages locally). |
| `d3-quadtree` | 3.0.x | present only as a d3-force dependency; **add it explicitly** (+ `@types/d3-quadtree` dev) | hit testing and label collision. |
| `@expo-google-fonts/inter` | latest | to install | one TTF (Inter 500 and 600) for map labels, loaded with Skia `useFont`. Skia's `matchFont` (system fonts) does not work on web, and one font file makes labels identical on iOS and web. |

Install (RENDERER builder only, first thing, so `package.json` has one writer):
```
npx expo install @shopify/react-native-skia d3-quadtree @expo-google-fonts/inter
npx expo install @types/d3-quadtree -- --save-dev
npx setup-skia-web public      # copies canvaskit.wasm to apps/mobile/public/
```
`react-native-svg` is then unused by the app (only the old MapCanvas used it). Leave it in
`package.json`; removing it is the lead's call.

**Native rebuild needed.** Skia is native code: the current dev build and TestFlight build do not
contain it, so the new Map tab only runs after a new native build (`expo run:ios` / EAS). Builders
check on web; the lead does the native build.

### Skia on web (for checking in a browser)
- CanvasKit (WASM) must load before any Skia module runs. With expo-router and `"output": "static"`,
  routes are also rendered in Node, so **no file on the screen side may import Skia**.
- `MapCanvas.web.tsx` wraps the real canvas:
  ```tsx
  import { WithSkiaWeb } from '@shopify/react-native-skia/lib/module/web';
  export function MapCanvas(props: MapCanvasProps) {
    return (
      <WithSkiaWeb
        opts={{ locateFile: (file) => `/${file}` }}
        getComponent={() => import('./canvas/SkiaMap')}   // default export = the canvas
        componentProps={props}
        fallback={<Loading />}
      />
    );
  }
  ```
  `MapCanvas.tsx` (native) just re-exports `./canvas/SkiaMap`. Metro picks `.web.tsx` on web.
  The fallback (spinner while CanvasKit loads) is labelled "Loading the map" for screen readers.
- `public/canvaskit.wasm` comes from `npx setup-skia-web public` (served at `/canvaskit.wasm` by
  `expo start --web` and `expo export`). It is about 8 MB, web only, never in the iOS bundle; whether
  to keep it in git or add it to `.gitignore` and run the script in a web build step is the lead's call.
- Gestures and Reanimated work on web (animations run on the JS thread there, which is fine for
  checking). Add wheel / trackpad zoom on web (as the old canvas did).

## 3. Visual spec

All colours from theme tokens (`useTheme()`); kind colours and icons from `t.kind(node.kind)`.
Screen sizes below are in points at any zoom (the renderer converts with `k`).

**Background:** `colors.bg`, edge to edge. No grid.

**Bubbles**
| What | Fill | Outline | Inside |
|---|---|---|---|
| Main page (person, company, idea) | kind colour (light mode: mixed 20% toward `colors.bg`, so solid blue is not so heavy) | 1.5 pt `colors.bg` (separates overlaps) | kind glyph in `colors.bg` when screen radius >= 10 pt |
| Small thing (talk, event, photo, pdf, opinion, place, other kinds) | kind colour at 70% | 1 pt `colors.bg` | glyph when screen radius >= 8 pt |
| Assistant | `t.kind('agent').color` at 70% (a small thing) | 1 pt `colors.bg` | chip glyph |
| You (`is_self`) | `colors.text` (stands apart from the blue of people) | 2 pt `colors.bg` gap, then a 2 pt `colors.accent` ring | person glyph in `colors.bg` |

- Screen radius = `min(max(r * k, min), max)`: min 9 pt You, 4 pt main, 2.5 pt small; max 16 pt You,
  14 pt main, 9 pt small. Far out, main pages are still readable dots; close up, markers stay about
  the same size and the space between them grows, like a city map.
- Bubbles are drawn as round-capped zero-length strokes, one path per (tier, kind, world radius,
  fresh) group, built once per scene; a zoom step only re-draws them with a new stroke width.
- Glyphs: `glyphs.ts` path data (24 x 24 grid), parsed once per kind, placed with `PathBuilder` and
  a matrix, one path per bubble group, rebuilt only when the group's on-screen size changes.
  Glyph size = 1.1 x screen radius.

**Lines**
- Straight, `colors.textFaint`, 0.5 pt on screen. Opacity follows the zoom: 0.07 below k 0.35,
  0.10 below 0.9, 0.16 above (dark mode +0.04).
- Only between two drawn bubbles (an edge's `tier` <= the visible tier). No arrows, no relation
  words in the base map.
- Lines that touch You or the Assistant are never in the base map (they link to almost everything
  and made a starburst); they show only when one of them is focused.

**Labels**
- Font: Inter. Main pages: 12 pt, weight 600, `colors.text`. You: "You", 12 pt, weight 700,
  `colors.text`. Small things: 11 pt, weight 500, `colors.textMuted`.
- Four spots, tried in order: below, right, above, left of the bubble (3 pt gap; You's outside its
  ring). The first spot that fits wins; if none fits, no name.
- A 3 pt halo of `colors.bg` behind each label (stroke the text in bg, then fill), so lines never
  cut through words.
- Text = `node.label` (already cut at 22 chars by the screen).
- **Labels never overlap** each other, never sit on a higher-priority bubble, and never stick out
  of the fit area (the map's fit bounds plus the fit padding), so no name is cut off at fit (section 5).

**Focus state** (a page tapped or found)
- Everything else dims: a full-screen `colors.bg` veil over the base layers at opacity
  `1 - dim`, dim = 0.12 (light) / 0.15 (dark), 200 ms fade (Reduce Motion: 150 ms fade).
- On top, at full strength: the focused page, its neighbours (even small things that the current
  zoom hides), and the lines between the focused page and them: kind colour of the focused page,
  1.25 pt, opacity `min(0.55, 4 / sqrt(neighbours))` (about 0.15 for You's 700 lines).
- The focused bubble gets a 2.5 pt ring in `colors.text` at radius + 3 pt.
- Labels: the focused page (always, below, 13 pt 600) and every neighbour that fits in one of the
  four spots without covering a name or any highlighted bubble, by `rank`. Other labels hide.
- The camera frames the page and its neighbours (section 6).

**Dark mode**: everything comes from tokens; re-record pictures when `useTheme()` changes.

## 4. Level of detail (semantic zoom)

Zoom `k` = screen points per world unit. Range: `kMin = max(0.02, min(fitK * 0.7, 1))` to `kMax = 3`,
where `fitK` is the zoom that fits what is drawn at fit zoom (main pages and You on a big map,
everything on a small one) in the clear area.

| Zoom (big map) | Bubbles | Lines | Names |
|---|---|---|---|
| k < 0.35 | You + main (tier 0) | between tier-0 bubbles | You, plus main pages with degree >= 3, by rank, only where they fit |
| 0.35 <= k < 0.75 | You + main | between tier-0 bubbles | any tier-0 page that fits, by rank |
| 0.75 <= k < 0.9 | small things fade in (opacity follows k from 0 to 1, on the UI thread) | small things' lines fade in with them | as above |
| 0.9 <= k < 1.6 | everything | everything | tier 0 that fits; small things only when degree >= 3 and they fit |
| k >= 1.6 | everything | everything | anything that fits, by rank |

- Below k 0.75, the collision box of a name is bigger (10 pt side padding, 22 pt tall instead of
  4 pt and 15 pt), so the outer edge, where there is room, does not fill with low-ranked names.
- **Small maps** (under 300 pages): small things start fading in at `min(0.75, fitK * 0.8)`, are
  fully drawn at `min(0.9, fitK)`, and every name that fits may show from there. A small map that
  fits on one screen is then not mostly hidden.

Constants and `lodFor(pages, fitK)` live in `canvas/lod.ts`. Days are never drawn (the screen drops them).

## 5. Rendering approach (RENDERER)

**Layers** (world coordinates, recorded with `createPicture` on the JS thread):
1. `lines0`: lines between tier-0 bubbles (no lines to You or the Assistant).
2. `small`: small things' lines, bubbles and glyphs.
3. `nodes0`: main bubbles, You last (on top).
4. `fresh1` / `fresh0`: pages new since the last scene (fade in, 220 ms).
5. the dim veil: a full-screen `colors.bg` rect at opacity `1 - dim`, in screen space.
6. `focus`: only when focused (section 3), in its own camera group above the veil.
7. `labels`: screen space, see below.

Pictures ignore a group's `opacity`, so fades need a layer (`<Group layer={<Paint opacity={sv} />}>`),
and a full-screen layer costs GPU time every frame. Layers are therefore used only while something
fades: `small` gets one only in the buckets where small things are fading (`smallMode`: nothing
below the fade, a plain picture once fully drawn), `fresh*` only while the new pages fade in. The
dim needs no layer: the veil over the base looks the same, because the base is drawn on `colors.bg`.

**Zoom buckets.** Pictures depend on k (minimum radii, 0.75 pt line width = `0.75 / k` world
units, glyph threshold). Re-record them only when the zoom bucket changes:
`bucket = round(log2(k) * 4)` (steps of about 19%). `useAnimatedReaction` on the bucket ->
`scheduleOnRN(setBucket)`. Within a bucket the GPU scales the picture; that is invisible. The
bucket starts as `null`: nothing is recorded until the camera has its first place (from the saved
camera or fit), so opening never records a zoom that is not shown.

Fast recording (3,000 bubbles / 8,000 lines):
- Lines: ONE path per layer. Build it in one JSI call (`Skia.Path.MakeFromSVGString` of a
  `M x y L x y ...` string, or `Skia.Path.MakeFromCmds`), not 16,000 `moveTo/lineTo` calls.
- Bubbles: section 3 (round-capped dots per group, geometry built once per scene).
- Glyphs: one path per bubble group (`PathBuilder.addPath(glyph, matrix)`).
- Budget: one full re-record (all layers) <= 16 ms on an iPhone 13. If it is over on device,
  record the neighbouring buckets ahead of time (idle callback).

**Camera.** Shared values `tx, ty, k` (screen = world * k + t). `cameraTransform` is a derived
value `[{ translateX: tx }, { translateY: ty }, { scale: k }]`. Nothing on the JS thread runs per
frame. Use `.get()` / `.set()` on shared values (React Compiler friendly), never `.value` in render.

**Labels (screen space, per frame on the UI thread).**
- Which labels show depends only on the zoom bucket and focus, never on panning: label boxes have a
  fixed screen size, and screen distances only change with k. So, per bucket (cached by
  bucket+scene+focus), on the JS thread:
  greedy placement in `rank` order with a `d3-quadtree` of placed boxes, using box size / `kLow`
  in world units, where `kLow` is the smallest k of the bucket. Zooming in within the bucket
  only spreads labels apart, so nothing can overlap. Boxes: text width (measured with the font)
  + 4 pt each side, 15 pt tall (wider below k 0.75, section 4), in the four spots of section 3.
  Also reject a spot that covers a bubble of higher rank or leaves the fit area.
  Result: flat arrays (position, radius limits, spot, half width) + text blobs.
- Text widths and blobs are cached per graph and fonts (`LabelCache`), not per scene, so the
  scenes of a settling first layout share them; only the choice re-runs (it reads the scene's positions).
- A derived picture (`useDerivedValue(() => createPicture(...))`) draws, each frame, only the
  chosen labels whose anchor is inside the viewport (+ 100 pt margin), at
  `world * k + t`. At most ~200 per frame: cheap.

**Hit testing.** One quadtree per tier of world positions, rebuilt per scene. Tap (screen) ->
world = (screen - t) / k, with t and k read on the UI thread when the tap happened and passed
along (the JS thread's copy can lag). A tap inside a drawn bubble always hits it (main pages over
small things). A near miss, within the drawn radius + 8 pt, hits only when exactly one bubble is
that close; otherwise it is a tap on empty space and clears focus (on a dense map, a 44 pt target
round every bubble left no empty space at all). Tier 1 only counts when it is drawn, except a
focused page's neighbours, which always count. Taps before the camera's first place are ignored.

**Native memory.** Scene geometry (line, dot and glyph paths) replaced by a newer scene is freed
600 ms later; only recording uses it. Pictures and text blobs are left to the GC: the canvas can
still draw a replaced one when a frame is late, and freeing them crashed ("Cannot pass deleted
object"). Check memory in Instruments on the device build.

**Performance budget.**
- Pan / pinch / fly-to: 60 fps with 3,000 pages and 8,000 lines; zero React renders per frame.
- Bucket change: one re-record <= 16 ms, at most one per bucket crossed.
- Tap to focus visible: <= 100 ms (focus picture + label set).
- Open with a cache: map drawn in < 300 ms from tab focus.
- Check on web with the big seed (section 9); on device later.

## 6. Interactions

| Input | Does |
|---|---|
| Pan (1 finger / mouse drag) | moves the map; on release, `withDecay` momentum (kept under Reduce Motion: it follows the finger). |
| Pinch (2 fingers) | zooms around the focal point, clamped to [kMin, kMax]. Only zooms: moving the fingers is the pan's job (`averageTouches`), so the map is not moved twice. |
| Wheel / trackpad (web) | pinch, ctrl+wheel or a mouse wheel zoom around the pointer (each step x0.8 to x1.25); a two-finger trackpad scroll pans. |
| Double tap | zoom in x2 around the tap point, 250 ms (Reduce Motion: jump). Single and double tap are `Gesture.Exclusive(double, single)`, double `maxDelay` 200 ms. Both taps have `maxDistance(10)`, so a drag is never a tap. They run alongside pan and pinch (making taps wait for the pan to fail stopped them on web). |
| Tap a bubble | focus it (screen sets `focusId`, shows PeekCard) and frame it (below). |
| Tap the focused bubble again | opens NodeCard ("See everything"). |
| Tap empty space | clears focus. |
| Fit button | whole map in the clear area, 360 ms. |
| Search "Find a page" | live list of matching pages; pick one -> fly to it and focus it. |

**Framing a focus** (tap, or camera request `fly` from search): the camera frames the page and
its neighbours, leaving out You and the Assistant (they link to everything), in the clear area
with the fit padding. Zoom = the group's fit zoom, kept between `max(0.6, 0.5 x current k)` and 2
(and at most `max(2 x current k, 1.2 small / 0.8 main)`, so a tap never jumps far in). Centred
on the group, but never so far off that the page itself leaves the clear area. A page alone gets
`max(current k, 1.2)` (small thing) or `max(current k, 0.8)` (main page). One `withTiming` over
(centre x, centre y, log k), 450 ms, `Easing.inOut(Easing.cubic)`; more than 3 screens away it
zooms out on the way and takes 1.5 x as long. Reduce Motion: jump, then the 150 ms focus fade.

**Fit**: separate side and top/bottom padding, 72 pt (room for names) and 40 pt. Fit shows what is
drawn at fit zoom: main pages and You on a big map, everything on a small one. Panning may still
reach every bubble (its centre of the screen stays inside all bubbles' bounds). While the first
layout settles, and on its final scene, the camera keeps fitting until the owner touches the map.

**Camera memory.** The screen saves `onCameraIdle` to kv (`map.camera.v2`) and passes it back as
`initialCamera`, so reopening the tab shows the same place, clamped to the map's bounds (a stale
camera never opens on empty space). No saved camera: fit.

**Accessibility**
- The canvas is one element: `accessibilityRole="adjustable"`, label from props, increment /
  decrement = zoom in / out x1.5 around the centre (renderer). There is no per-bubble VoiceOver
  navigation with 3,000 bubbles; search is the way to reach a page.
- Focusing a page announces "<name>, <kind> focused" (screen, `AccessibilityInfo.announceForAccessibility`).
- Fit button, search field, PeekCard buttons: 44 pt targets, labels ("Fit the whole map",
  "Find a page", existing PeekCard labels).
- Reduce Motion: camera moves jump, fades stay (150 ms), no momentum change needed.

## 7. Screen layout (SCREEN)

```
+-------------------------------------+
| [ Find a page               ] (fit) |  <- floating over the canvas, under the safe area
|                                     |
|          the map, edge to edge      |
|          (under the search bar      |
|           and down to the tab bar)  |
|                                     |
|  [ PeekCard when focused          ] |
+-------------------------------------+
```
- No large "Map" title (the tab bar says Map). The canvas fills the whole tab screen.
- Top bar: `SearchField` (placeholder "Find a page") and a 44 pt round fit button
  (`scan-outline`, `colors.surface`, hairline `colors.border`, the PeekCard shadow), 16 pt gutter,
  over a `colors.bg` strip at 92% opacity so names do not show through the field.
- Search results: dropdown card under the field (as now), max 8 rows, local search over the loaded
  map (instant, and every result is on the map): match on `displayName`, case and accent
  insensitive; starts-with first, then word-start, then contains; ties by degree. Days excluded.
  "No pages match “…”." when empty. Return key picks the first.
  Rows show the kind icon and name only (`ObjectRow hideBadge`: the icon already says the kind).
  The field has no browser focus ring on web (its own rounded box shows focus).
- PeekCard at the bottom (12 pt from the edges) when focused. Remove its "Centre here" button
  (and the `onCentre` prop); "See everything" stays primary.
- `insets`: top = bottom of the top bar + 8; bottom = PeekCard height + 24 when focused, else 16.
- States:
  - first open, no cache, loading: centred spinner + "Loading the map..."
  - first layout running: the map draws as it settles (`settling: true`), small pill under the
    search bar "Arranging..." (footnote, muted, `accessibilityLiveRegion="polite"`).
  - refreshing with a cache shown: small `ActivityIndicator` top right under the bar, nothing else.
  - 0 pages: EmptyState `git-network-outline` "Your map is empty" / "Pages and lines appear here
    as you add notes."
  - fetch failed, cache shown: keep the map; pill "Couldn't update the map." with "Try again".
  - fetch failed, no cache: ErrorState with retry.
  - server returned exactly 5,000 pages: pill "Showing the oldest 5,000 pages." (rare).

## 8. Layout and device cache (SCREEN)

Goal: stable. A page never moves once placed, unless it is deleted and comes back.

**Prepare** (`prepare.ts`): `GraphOut` -> `MapGraph`. Drop days and their lines; drop self
loops and lines to missing pages; `kind`, `tier` (`tierOf`), `degree`, `r` (`nodeRadius`),
`label`, `rank`, `index`, `adj`, `selfIndex`, `signature` (hash of sorted node ids + edge ids).

**Place** (`layoutEngine.ts`), given the graph and the cached positions by id:
1. Known pages keep their cached position, exactly.
2. Leaves = tier-1 pages with exactly one line. They are not simulated: they sit on rings around
   their one neighbour (`LEAF_RING`, then `+ LEAF_RING_STEP` per ring; ring capacity from its
   circumference / 18 units), sorted by type then name, angles by the golden angle from the
   neighbour's id hash. New leaves take the next free slots; old leaves do not move. A leaf whose
   neighbour changed is placed again.
3. Core = everything else with lines.
   - **No cache (first run):** full `d3-force` simulation of the core. You is pinned at (0, 0).
     Lines that touch You or the Assistant are left out of the links: You has ~700 lines and,
     pulling at full strength, squashed every page into one even disc around You. Link distance
     `LINK_MAIN` between main pages (60 when one end is tier 1) plus leaf-ring room; link strength
     `min(0.7, 8 / lines at the busier end)`, so busy pages (big companies, places) do not drag every
     circle together; many-body `-30 - r * 3` with `distanceMax(400)`; collide leaf-ring room + 8 at
     strength 0.5 (soft, so neighbourhoods can form); x/y pull to 0 at 0.06. Up to 300 ticks or
     alpha < 0.005, then 60 collide-only ticks (room + 3, 3 iterations) that push overlapping
     bubbles apart. Seeded randomness (`sim.randomSource(lcg(42))`) so it is deterministic. Work
     runs in chunks of under 8 ms (`setTimeout(0)` on the phone, a MessageChannel on web, where
     background tabs slow timers); a scene is published every ~250 ms and only after ~120 ms of
     layout work (`settling: true`). Then the leaves.
     On the big seed (2,497 pages): of each person's 5 nearest people, 36% share their friend
     circle (old rules 20%, chance 9%); overlapping main bubbles 24 (was 620); ~3.3 s in Node.
   - **With cache:** new core pages start at the mean of their placed neighbours + a small offset
     from their id hash, then a local simulation where every known page is fixed (`fx`, `fy`) and
     only new pages move (collide + links, 80 ticks; lines to You and the Assistant do not pull,
     and a new page starts at its other placed neighbours, You only when it has no other). Never a
     global re-layout.
4. Pages with no lines: on a loose spiral below and to the right of everything else, its edge
   40 units past the map, in name order; placed once and kept. The spiral's centre and next step
   are saved with the map, so new ones continue the same spiral.
5. Removed pages are simply gone (their spot stays empty; no reshuffle).

**Cache** (kv, `src/storage` `kvGet` / `kvSet`; a JSON file on iOS, localStorage on web):
- `map.snapshot.v2`: `{ v: 2, savedAt, nodes: [id, name, type, flags, holder][], edges: [id, s, t, relation][], x: number[], y: number[], loose: [ox, oy, next] | null }`
  with positions rounded to 0.1. About 0.7 MB at 3,000 / 8,000. Enough to draw the map before
  the network answers. Written after every layout (debounced 1 s). v2 came with the
  neighbourhood layout rules: every device lays its map out once more; the v1 keys are deleted.
- `map.camera.v2`: last `MapCamera` (v1 pointed at the old places and is deleted).
- Open: read the snapshot -> scene on screen at once -> `useGraph()` (existing hook, key
  `['graph', [], []]`, limit 5000) refreshes in the background -> if the signature differs, place
  incrementally -> new scene (with `fresh` = new indexes) -> save.
- A bad or old-version snapshot is ignored (deleted), never an error.

## 9. Testing at size

`apps/api/scripts/seed_big_map.py` (SCREEN builder): fills a **separate** demo database,
`knowledge_demo_big`, with ~3,000 pages (about 900 main, the rest small things, plus days) and
~8,000 lines, deterministic (seeded). `demo_server.sh --big` uses that database (the guard accepts
only `knowledge_demo` and `knowledge_demo_big`), so the normal demo data other builders use is
never touched. Both builders check the map on web against it.

## 10. File plan (two builders at the same time, no shared files)

Directory: `apps/mobile/src/features/more/graph/`.

| File | Owner | What |
|---|---|---|
| `mapTypes.ts` | design (done) | the contract. Changes only by agreement of both. |
| `MapCanvas.tsx` | RENDERER (rewrite) | native entry: `export { default as MapCanvas } ...` from `canvas/SkiaMap` (or a thin wrapper). Props = `MapCanvasProps`. |
| `MapCanvas.web.tsx` | RENDERER (new) | `WithSkiaWeb` wrapper, same export name and props. |
| `canvas/SkiaMap.tsx` | RENDERER | the Canvas, layers, gestures, camera requests, accessibility. Default export. |
| `canvas/camera.ts` | RENDERER | camera shared values, fit, fly-to, clamp, focal zoom (worklets). |
| `canvas/pictures.ts` | RENDERER | records layers 1 to 5 for a scene + bucket + theme + focus. |
| `canvas/labels.ts` | RENDERER | font loading, text blobs, per-bucket greedy collision, per-frame label picture. |
| `canvas/hit.ts` | RENDERER | quadtrees per tier, `hitTest(world point, k, focus)`. |
| `canvas/lod.ts` | RENDERER | zoom thresholds, minimum radii, opacities from MAP.md 3 and 4. |
| `glyphs.ts` | RENDERER | keep path data and `glyphFor`; drop `placeGlyph` / `circlePath` (SVG only). |
| `public/canvaskit.wasm` | RENDERER | from `npx setup-skia-web public`. |
| `package.json`, `package-lock.json` | RENDERER | the installs in section 2. SCREEN installs nothing. |
| `app/(tabs)/map.tsx` | SCREEN (rewrite) | the screen in section 7. |
| `prepare.ts` | SCREEN (new) | `GraphOut` -> `MapGraph`, local search ranking. |
| `layoutEngine.ts` | SCREEN (new) | section 8 placement, chunked, cancellable. |
| `mapCache.ts` | SCREEN (new) | snapshot + camera read/write. |
| `layout.ts` | SCREEN (delete) | replaced by `prepare.ts` + `layoutEngine.ts`. |
| `focus.ts` | SCREEN | keep `fullName`, `kindLine`, `peekCounts` (now on `MapGraph` / `MapNode` from mapTypes); drop what the renderer now does (`adjacency`, `focusOf`, `mapLabel` move into prepare). |
| `PeekCard.tsx` | SCREEN | type import from `mapTypes`; remove `onCentre` / "Centre here". |
| `NodeCard.tsx`, `facets.ts` | nobody | unchanged. |
| `src/api/endpoints.ts`, `hooks.ts`, `types.ts`, `index.ts` | SCREEN | remove `graphAround`, `graphGroups`, `graphGroup`, their hooks, keys, `AROUND_LIMIT`, `GROUP_LIMIT`, `GraphGroup`, `GroupEdge`, `GroupsOut`, and the around/group-only fields on `GraphNode`/`GraphOut` (`depth`, `hidden`, `group`, `center`, `total`). Keep `useGraph`. |
| `docs/app/API.md` | SCREEN | only if it mentions the removed client calls. |
| `apps/api/scripts/seed_big_map.py`, `demo_server.sh` | SCREEN | section 9. |
| `docs/app/MAP.md`, `docs/app/DESIGN.md` 4.9 | design | this file. Builders do not edit it while building; each lists any deviation from it in their final answer, and the lead folds them in. |

**Order and checks.** RENDERER installs packages first and tells the lead when done. Until
the renderer lands, the SCREEN builder can type-check against `MapCanvasProps` (the native
`MapCanvas.tsx` export name and props are fixed by this plan). Final checks by each builder in
`apps/mobile`: `npx tsc --noEmit`, `npx expo lint`, web check at its own ports.

**Screen-side usage, for reference:**
```tsx
<MapCanvas
  scene={scene}
  focusId={focusId}
  onTapNode={onTapNode}
  camera={cameraRequest}            // setCameraRequest({ kind: 'fly', id, nonce: n + 1 })
  initialCamera={savedCamera}
  onCameraIdle={saveCamera}
  insets={{ top: barBottom + 8, bottom: focusId ? peekH + 24 : 16 }}
  reduceMotion={reduceMotion}
  accessibilityLabel={`Map of ${formatCount(scene.graph.nodes.length)} pages. Use Find a page to go to one.`}
/>
```
