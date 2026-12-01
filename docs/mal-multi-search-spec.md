# MetaAnime — MAL Multi-Search & Multi-Add: implementation specification

**Repo:** `/home/phx/RiderProjects/meta-anime` · **Branch:** `develop` · **State:** implemented, uncommitted
**Surface:** Angular 21 standalone component inside the MAL Search page + one HTTP endpoint.
**Purpose of this document:** hand an external model (Gemini) the exact current behaviour, contracts and
open defects so it can fix/revamp the feature without re-deriving the codebase.

Read §2 (invariants) and §11 (defects) first if you only have one pass.

---

## 1. What the feature is

Inside **MAL Search only**, the user pastes a list of anime titles — one per line, no cap — and the app:

1. parses the block into unique queries (markers stripped, dupes dropped, <3-char lines flagged),
2. runs them through a throttled queue (2 workers, 400 ms pacing, Retry-After-aware 429 back-off,
   pause/resume/cancel),
3. renders results as a flowing canvas of `fit-content` clusters, each holding the **standard**
   `app-anime-card` (320 × 400 horizontal card),
4. filters cards by list status (All / Not in list / Already in list) with live counts,
5. opens the standard `app-anime-detail-panel` from any card,
6. batch-adds selected cards to MAL (`POST /api/v1/mal/bulk-add`, per-id success, live card flip).

Everything else in the app is untouched: My Animes, Seasonal, Library, Activity, the global quick
search, and the single-query MAL search.

---

## 2. Invariants (a rewrite must not break these)

| # | Invariant | Why |
|---|---|---|
| I1 | Feature is reachable only from the MAL Search page | Scope: no other view may gain multi-query behaviour |
| I2 | `app-anime-card` and `app-anime-detail-panel` are used **as-is** | Visual/behaviour consistency with the rest of the app |
| I3 | Card slot is pinned to 320 × 400 px (native geometry) | The card is horizontal with a 175 px cover; free height collapses it |
| I4 | No input cap; throttling is the queue's job | Users paste 200+ lines |
| I5 | Three separate counter vocabularies: **titles** (input) / **queries searched** (progress) / **matched cards** (filters) | Mixing them produced "20/20 titres" style bugs before |
| I6 | Selection is keyed by `malId` across all queries | The same anime must never be added twice |
| I7 | Owned (`inMal`) cards are dimmed, badged, not selectable — but still open the panel | |
| I8 | Clicking the checkbox must never open the panel (`stopPropagation`) | |
| I9 | Changing the status filter never clears the selection | |
| I10 | Empty/errored/too-short queries never render as empty frames — they collapse into an issues bar | |
| I11 | Batch add keeps successes on partial failure; failed ids stay recoverable | Server reports per-id |
| I12 | French copy must read native (`Recherche multiple`, `requêtes`, `masqués`, `trop court`) | French-first app; calques are rejected |
| I13 | No SQL migrations anywhere (schema = `EnsureCreatedAsync()`) | Project policy |

---

## 3. File map (current implementation)

| Path | Lines | Role |
|---|---:|---|
| `ui/meta-anime-ui/src/app/mal-search/multi-search-parse.ts` | 84 | Pure parsing, stable ids, `tooShort` flag, `RESULTS_PER_QUERY` |
| `ui/meta-anime-ui/src/app/mal-search/multi-search-queue.ts` | 213 | Pure queue: concurrency, pacing, pause/resume/cancel, 429 back-off |
| `ui/meta-anime-ui/src/app/mal-search/mal-multi-search/mal-multi-search.component.ts` | 490 | Signals, derived state, selection, batch add, persistence, panel |
| `…/mal-multi-search.component.html` | 344 | Workspace bar, head, progress, filters, issues bar, canvas, dock, review popover |
| `…/mal-multi-search.component.scss` | 616 | Canvas/clusters/cards/pills/dock/review + ≤640 px overrides |
| `ui/meta-anime-ui/src/app/mal-search/seasonal-item-details.ts` | 40 | `toAnimeDetails(SeasonalAnimeItem)` mapper shared with single search |
| `ui/meta-anime-ui/src/app/mal-search/mal-search.component.html` | ~975 | Host page: mode switch, `@if/@else`, lifted `#filterBodyTpl` (line ~491) |
| `ui/meta-anime-ui/src/app/mal-search/mal-search.component.scss` | — | `.mode-switch` styles |
| `ui/meta-anime-ui/src/app/services/anime.service.ts` | — | `searchMalAnimeWithDetails`, `bulkAddMalList` |
| `ui/meta-anime-ui/src/app/services/logs.service.ts` | — | unrelated, but same `HttpClient` conventions |
| `api/MetaAnime.Presentation/Controllers/MalController.cs` | ~254 | `POST /api/v1/mal/bulk-add` + records |
| `ui/meta-anime-ui/src/assets/i18n/{en,fr}.json` | 52 leaves | `malSearch.multi.*` + `malSearch.mode.*` |
| `mal-search/multi-search-parse.spec.ts` | 49 | 7 vitest cases |
| `mal-search/multi-search-queue.spec.ts` | 260 | 13 vitest cases |

Host wiring (in `mal-search.component.html`):

```html
<!-- line 9: mode switch -->
<div class="mode-switch" role="tablist">
  <button role="tab" [class.is-active]="!multiSearch()" (click)="multiSearch.set(false)">Single</button>
  <button role="tab" [class.is-active]="multiSearch()"  (click)="multiSearch.set(true)">Multi</button>
</div>

<!-- lines 33-35: real branch, no CSS hiding -->
@if (multiSearch()) { <app-mal-multi-search (closed)="multiSearch.set(false)" /> } @else { …single search… }
```

`#filterBodyTpl` was lifted to the end of the same file (line ~491) so the `@if` wrap compiles:
Angular template refs are lexical, and a `<ng-template>` declared inside a wrapped slice becomes
invisible to the mobile sheet that references it from outside (build error
`Property 'filterBodyTpl' does not exist on …`).

---

## 4. External contracts

### 4.1 Search (existing, unchanged)

```http
GET /api/v1/mal/anime-search?q={query}&limit={n}    [Authorize]
→ SeasonalAnimeItem[]
```

- Server rejects `q` shorter than **3 chars after trim** → `MalSearchQueryTooShort`.
- Client requests `limit = RESULTS_PER_QUERY = 6` and renders all 6.

```ts
searchMalAnimeWithDetails(query: string, limit = 100): Observable<SeasonalAnimeItem[]>;
// GET /api/v1/mal/anime-search?q=…&limit=… (malBase = '/api/v1/mal')
```

### 4.2 Batch add (new)

```http
POST /api/v1/mal/bulk-add    [Authorize]
{ "items": ["1","5114"], "status": "plan_to_watch" }
→ 200 { "succeeded": ["1"], "failed": ["5114"] }
```

| Aspect | Value |
|---|---|
| cap | 25 ids (`MaxBulkAddItems`) → `400 MalBulkAddInvalid` |
| status | one of `watching · completed · on_hold · dropped · plan_to_watch` → `400 MalStatusInvalid` |
| normalisation | trim, drop empties, `Distinct(OrdinalIgnoreCase)` |
| write | `UpdateMalListStatusAsync(id, status, 0, 0)` per id |
| pacing | **350 ms `Task.Delay` after every id** |
| failure | per-id; HTTP stays 200 with `failed[]`; no rollback of successes |

```ts
bulkAddMalList(items: string[], status = 'plan_to_watch'):
  Observable<{ succeeded: string[]; failed: string[] }>;
```

Client chunk size: **15** (`ADD_CHUNK`) — under the 25 cap, and two chunks per 30 items.

### 4.3 Reused components

`app-anime-card`:

```ts
anime = input.required<AnimeDetailsResponse>();
seasonalItem = input<SeasonalAnimeItem | null>(null);
glowSuccess = input(false); showOnboardingHint = input(false);
openDetails = output<string>();         // aniDbId route
openDetailsByMalId = output<string>();  // malId route
```

Geometry: `:host { display:flex; flex-direction:column; height:100% }`, `.card-cover { width:175px }`
(130 px ≤768 px). Single-search grid uses `minmax(320px,1fr)` columns with `grid-auto-rows: 400px` —
that is where 320 × 400 comes from.

`app-anime-detail-panel`:

```ts
animeId = input<string|null>(null);
malId = input<string|null>(null);        // fallback lookup
seasonalItem = input<SeasonalAnimeItem|null>(null);
closed = output<void>(); addRequested = output<void>();
```

Multi-search binds `malId` + `seasonalItem` + `(closed)` only.

`SeasonalAnimeItem` fields used: `malId (string)`, `title`, `synopsis?`, `genres?`, `coverImageUrl?`,
`malScore (number)`, `startDate?`, `mediaType?`, `status?`, `malUrl?`, `inMal`, `inPlex`, `plexUrl?`,
`inSonarr`, `sonarrUrl?`, `malViewState?`, `aniDbId?`, `numEpisodes?`.

### 4.4 Card mapper

```ts
toAnimeDetails(item) → {
  aniDbId: item.aniDbId ?? item.malId, title, description: synopsis,
  malAnimes: [{ title, id: inMal ? malId : undefined, url, viewState, synopsis, genres,
                coverImageUrl, startDate, status, mediaType, rating: { myScore: 0, malMean } }],
  sonarrAnimes: inSonarr ? [{ title, url, exists: true }] : undefined,
  plexAnimes: inPlex ? [{ title, url }] : undefined
}
```

---

## 5. Architecture

```
rawInput (signal) ──parseMultiSearchInput──▶ queries: ParsedQuery[]
                                               │  { id, query, tooShort }
                                               ▼
                                 MultiSearchQueue (pure TS)
              search(q, AbortSignal) ──▶ Http GET /mal/anime-search
              onUpdate({id,status,results}) ──▶ component Map<id, LineState>
                                               │
                        computed: counts / visibleGroups / issues
                                               ▼
                                   template (canvas, dock, popover)
```

The queue has **no Angular dependency**: `search`, `sleep`, `random` are injected, so pause, pacing,
cancel and back-off are unit-testable (and are).

---

## 6. Behavioural requirements (normative)

### R1 — Parsing (`multi-search-parse.ts`)

1. Split on `/\r?\n/`; trim each line; drop blanks.
2. Strip leading list markers: `/^\s*(?:[-*•]|\d+[.)])\s+/` → `1. `, `2) `, `- `, `* `, `• `.
3. De-duplicate case-insensitively, preserve first-seen order, count removed lines in `duplicates`.
4. `id = 'q' + FNV-1a(lowercased query)` base36 — **stable across parses**, so retries and
   `@for` tracking never depend on array position.
5. `tooShort = query.length < MIN_QUERY_LENGTH (3)`; the line is **kept**, flagged, and never searched.
6. **No cap.** 200 lines → 200 queries.

```ts
parseMultiSearchInput(raw: string): { queries: ParsedQuery[]; duplicates: number; tooShort: number }
```

### R2 — Queue (`multi-search-queue.ts`)

| Setting | Value |
|---|---|
| concurrency | 2 |
| spacing between two starts | 400 ms |
| 429 retries per line | 3 (`maxAttempts`), then `error` |
| base back-off | 1500 ms × 2^(attempt-1), jitter ±25 % |
| `Retry-After` | honoured (delta-seconds **or** HTTP date), clamped to `maxBackoffMs` = 20 s |
| non-429 failures | no retry, immediate `error` |
| results per line | `slice(0, RESULTS_PER_QUERY)` |

Order of operations per line: `waitWhilePaused()` → `onUpdate(loading)` → search →
`onUpdate(success|empty|error, results)` → `sleep(spacingMs)`.

- `pause()` parks workers **between** requests (in-flight call completes);
- `resume()` releases them;
- `cancel()` aborts the shared `AbortController`, sets state `cancelled`, calls `onIdle('cancelled')`;
- `run(queries, only?)` cancels any previous run first, flags `tooShort` lines immediately
  (`status: 'too_short'`, no request), then drains the searchable subset.

Pure exports (unit-tested): `parseRetryAfter(value, now?)`, `retryDelay(attempt, retryAfterMs?, opts?)`.

### R3 — Component state

| Signal | Type | Notes |
|---|---|---|
| `rawInput` | `string` | restored from `sessionStorage` key `malSearch.multi.v1` |
| `parsed` / `queries` | computed | `ParseResult` / `ParsedQuery[]` |
| `lineStates` | `Map<id, { status, results }>` | private; `stateOf(query)` reads it |
| `collapsed` | `boolean` | true after `start()`; workspace bar replaces the head |
| `running` / `paused` | `boolean` | mirror the queue (queue itself is not reactive) |
| `listFilter` | `'all' \| 'missing' \| 'owned'` | |
| `selected` | `Map<malId, SeasonalAnimeItem>` | cross-query dedupe |
| `addStatus` | `string` | default `plan_to_watch`, persisted |
| `adding` / `addDone` / `addTotal` | numbers/flags | dock progress |
| `added` / `failed` | `string[]` | last batch |
| `issuesOpen` / `reviewOpen` | `boolean` | |
| `panelItem` | `SeasonalAnimeItem \| null` | |

Derived: `searchableQueries` (excludes too-short), `searchedQueries` (status ∈ success|empty|error),
`progressPercent`, `allResults`, `counts {all, owned, missing}`, `visibleGroups` (filter applied,
empty groups dropped), `visibleCount`, `hiddenByFilter`, `issues {empty, tooShort, error, total, retryable}`,
`selectedItems`.

### R4 — Search lifecycle

1. `start()` — cancel any run, clear states/selection/summary, `running = true`, `collapsed = true`,
   `queue.run(queries)`.
2. `cancel()` — `queue.cancel()`, flags false. **See defect D1**: lines still `loading` are left
   `loading` forever.
3. `togglePause()` — flips the queue and the mirror signal.
4. `retry(id)` — sets that line `pending`, `queue.run(queries, [id])`.
5. `retryAll()` — same for `issues.error ++ issues.empty` (never for `too_short`).

### R5 — Selection & filtering

- `toggle(item)` no-ops when `item.inMal`; otherwise add/remove in the `Map`.
- `selectTopMatches()` — first `!inMal` item of every **visible** cluster.
- `selectOne(item)` — cluster-header `+` button target.
- `clearSelection()`, `removeFromSelection(malId)`.
- Filter changes recompute `visibleGroups` only; selection untouched (I9).

### R6 — Batch add

```
ids = [...selected.keys()]
for chunk of ids in slices of 15:
    result = bulkAddMalList(chunk, addStatus)
    succeeded ∪= result.succeeded ; failed ∪= result.failed
    applyAdded(succeeded)          // live flip, per chunk
    addDone = min(index + chunk.length, ids.length)
```

`applyAdded(Set<string>)` rewrites the affected `LineState` lists to `{...item, inMal: true}` (only when
not already owned) and removes those ids from the selection. Idempotent. On partial failure the failed
ids remain selectable and `retryFailed()` re-selects and re-adds them.

### R7 — Persistence

`sessionStorage['malSearch.multi.v1'] = { rawInput, addStatus }`, written by an `effect()`.
Results are **not** persisted (size); after a reload the workspace bar shows `N requêtes · 0 résultats`.

---

## 7. Rendering spec

### 7.1 Block order

1. `@if (collapsed())` workspace bar — `{{queries}} requêtes · {{results}} résultats` + `Modifier la liste`.
2. `@else` head — title, hint, `<textarea rows=6>` (monospace), then tags:
   `44 titres` · `3 doublons ignorés` · `2 trop courts — 3 caractères minimum`, and `Tout rechercher`.
3. `@if (running())` — 4 px progress bar, `Recherche 18 / 44 requêtes…`, `Pause/Reprendre`, `Annuler`.
4. Filter pills (All / Not in list / Already in list) with counts + summary text
   (`6 sur 44 résultats · 38 masqués`).
5. Issues bar — `3 sans résultat · 1 trop court · 2 erreurs` + `Voir`, expanding to per-query chips
   with `Réessayer` (empty/error only) and `Tout réessayer (N)`.
6. `@if (visibleGroups().length)` canvas of clusters; else `Aucune fiche ne correspond à ce filtre.`
7. Completion summary — `5 ajoutés` / `2 en échec` + `Réessayer les échecs (2)`.
8. `@if (counts().all > 0)` sticky dock (+ review popover when `reviewOpen()`).
9. Outside the section: `@if (panelItem())` → detail panel.

### 7.2 Cluster markup

```html
<section class="mc-cluster" [attr.data-status]="group.status">
  <header class="mc-cluster__head">
    <span class="mc-cluster__query" [title]="query">{{ query }}</span>
    @if (visible.length > 1) { <span class="mc-cluster__count">{{ visible.length }}</span> }
    @if (status === 'loading') { <span class="mc-cluster__spinner"></span> }
    @if (topUnowned(group); as best) { <button class="mc-cluster__pick">+</button> }
  </header>
  @defer (on viewport) {
    <div class="mc-cluster__cards">
      <div class="mc-card" [class.mc-card--owned]="item.inMal" [class.mc-card--selected]="isSelected(item)">
        <app-anime-card [anime]="detailsFor(item)" [seasonalItem]="item" (openDetailsByMalId)="openPanel(item)" />
        @if (item.inMal) { <span class="mc-badge">✓ Dans ma liste</span> }
        @else { <label class="mc-check" (click)="$event.stopPropagation()"> <input type="checkbox"> </label> }
      </div>
    </div>
  } @placeholder { <div class="mc-cluster__placeholder"></div> }
</section>
```

### 7.3 Numbers

| Element | Value |
|---|---|
| `.mc-canvas` | `display:flex; flex-wrap:wrap; align-items:flex-start; gap:16px` |
| `.mc-cluster` | `width:fit-content; max-width:100%; padding:10px; radius:14px` |
| cluster surface | `background: color-mix(in srgb, var(--text-primary) 3%, transparent)` |
| cluster border | `1px solid color-mix(… 8%)` → hover `22%` |
| `.mc-cluster__cards` | `display:flex; flex-wrap:wrap; gap:12px` |
| `.mc-card` | `flex:0 0 320px; width:320px; height:400px; position:relative` |
| selected ring | `box-shadow: 0 0 0 2px var(--accent-primary), 0 6px 20px -8px var(--accent-primary)` |
| owned | `opacity:.48; filter:saturate(.35)` → hover/focus `.85 / .75` |
| `.mc-check` | 34 × 34 (38 ≤640), top/left 6, `rgba(11,11,18,.72)` + `blur(6px)`, 18 px input |
| `.mc-badge` | `#10b981` on `#04211a`, 0.66 rem / 800, `max-width: calc(100% - 12px)` |
| pills | `min-height:36px`, radius 999, active = accent border + 16 % fill |
| progress bar | 4 px, accent, `transition: width 200ms` |
| dock | `position:sticky; bottom: calc(env(safe-area-inset-bottom) + .5rem); z-index:15; backdrop-filter: blur(10px)` |
| review popover | `position:absolute; bottom: calc(100% + .5rem); left:0; right:0; max-height: min(52vh,460px); overflow:auto` |
| ≤640 px | canvas gap 10; cluster `width:100%`; card `flex:1 1 100%; height:400px`; dock CTA `flex:1 1 100%` |

A single-result cluster is ≈ 342 px (320 + 2×10 padding + 1 px border), so five fit on a 1440 px row.

### 7.4 Accessibility

`aria-labelledby` on the section, `role="status" aria-live="polite"` on progress/dock count/summaries,
`role="group"` + label on filters, `role="region"` on the dock, `role="dialog"` on the review popover,
`aria-label` per checkbox (`Sélectionner {{title}}`), `title` on truncated query text, `aria-hidden` on
decorative spinner/chevron.

---

## 8. i18n

Namespace `malSearch.multi.*` (49 leaves) + `malSearch.mode.*` (3) = **52 keys**, identical in
`en.json` and `fr.json`, **zero unused**:

```
title, hint, placeholder, exit, queryCount, duplicates, tooShortHint, search, cancel, pause, resume,
progress, workspace, editList, retry, alreadyInList, select, cluster.pick,
state.empty, state.error, state.tooShort,
issues.empty, issues.tooShort, issues.error, issues.view, issues.hide, issues.retryAll,
filter.label, filter.all, filter.missing, filter.owned, filter.empty,
summary.showingAll, summary.showingFiltered, summary.added, summary.failed, summary.retryFailed,
dock.region, dock.selected, dock.selectTop, dock.clear, dock.status, dock.add, dock.adding, dock.review,
review.title, review.remove, review.cancel, review.confirm
mode.label, mode.single, mode.multi
```

Placeholders in use: `{{count}} {{queries}} {{results}} {{done}} {{total}} {{visible}} {{hidden}} {{title}}`.
MAL statuses reuse `seasonal.malStatus.*`.

---

## 9. Test coverage today

| Suite | Runner | Count |
|---|---|---|
| `multi-search-parse.spec.ts` | `npx vitest run` | 7 |
| `multi-search-queue.spec.ts` | `npx vitest run` | 13 |
| **No component test** | — | 0 |

Covered: markers, dedupe, too-short, 200-line batch, stable ids, concurrency peak, pacing, too-short
skip, results cap, 429 + Retry-After, retry exhaustion, non-429, pause/resume, cancel, update order.
Not covered: filter maths, `applyAdded`, review flow, persistence, the component itself.

API side: `POST /bulk-add` has **no test** (248 → 261 backend tests exist overall, none for it).

---

## 10. Verification commands

```bash
export PATH=/home/linuxbrew/.linuxbrew/bin:$PATH
cd ui/meta-anime-ui && npm run build          # expect: Application bundle generation complete
npx vitest run src/app/mal-search/multi-search-parse.spec.ts src/app/mal-search/multi-search-queue.spec.ts
cd ../../api && dotnet test MetaAnime.sln --no-restore      # baseline 261 passing
```

Manual (needs the API on `:5090`; use `:5091` for a second instance):

| Viewport | Assert |
|---|---|
| 1440 × 900 | 4–5 single-result clusters per row; no cluster wider than its cards + 20 px |
| 1440 × 900 | owned card: `opacity ≈ .48`, `saturate ≈ .35`, emerald badge, no checkbox |
| 1440 × 900 | selected card: 2 px accent ring; pill counts move after each 15-id chunk |
| 390 × 844 | one column, card fills width, `scrollWidth === clientWidth` |
| any | card click opens the panel; checkbox click does not |
| any | `All == Not in list + Already in list` |
| any | 44-line paste → `44 titres` in the input, `X / 44 requêtes` in progress |

---

> **Status after the revamp pass — all twelve addressed:** D1 (cancel emits `cancelled` for every
> queued/in-flight line before aborting), D2 (`inFlight` mirrored into the UI → `Mise en pause…`),
> D3 (placeholder sized from `--card-count`), D4 (`hasSearched` gates the workspace bar), D5
> (`failedItems` keeps the real objects), D6 (`ADD_CHUNK = 5` + dock shimmer), D7
> (`content-visibility` + 40-cluster window with "Afficher plus"), D8 (fixed viewport-bounded review
> + backdrop + Escape), D9 (`toggleTopUnowned`, `+` ⇄ `✓`), D10 (`requestModeSwitch` + inline leave
> confirmation), D11 (`MalControllerBulkAddTests`, 7 cases), D12 (`clearSummary()` on
> start/retry/edit + `×`).
>
> Still open: **no TestBed component suite** — `ng test` cannot compile the repo today
> (`lucky-pick.component.spec.ts` calls the removed `spin()` and a `protected close()`), so the
> component-level assertions in §7.3 remain unautomated; parse + queue are covered by 23 vitest cases.

## 11. Known defects (fix these)

| # | Severity | Defect | Where |
|---|---|---|---|
| **D1** | **High** | **Cancel leaves lines stuck on `loading`** — their spinner and the cluster `data-status` never resolve, and `searchedQueries` excludes them so the progress bar freezes. `queue.cancel()` only calls `onIdle('cancelled')`; no status update is emitted for in-flight lines. Fix: on cancel, map every `loading`/`pending` line to `error` (or a new `cancelled` status) before stopping. | `multi-search-queue.ts cancel()` + component `cancel()` |
| D2 | Low | Pause does not abort the in-flight request; it only defers the next start. Documented, but the label says "Pause", not "Pause after current". | queue `pause()` |
| D3 | Medium | `@defer` placeholder is a fixed 320 × 400 box, but a cluster with N cards is N× wider → the canvas reflows when it hydrates. Placeholder should reserve `grid`/`flex` width of the real card count. | `.mc-cluster__placeholder` |
| D4 | Low | Session restore brings back the textarea but not results; the workspace bar then reads `44 requêtes · 0 résultats`, which looks like a failed search. | `restore()` |
| D5 | Low | `retryFailed()` drops ids that are no longer in `allResults()` (e.g. filter changed / cluster not re-rendered) silently. | component `retryFailed()` |
| D6 | Low | Dock progress advances per chunk (15), so the user sees `Ajout 15 / 30…` jump; server pacing (350 ms/id) means ~5 s of silence per chunk. | `confirmAdd()` |
| D7 | Medium | Beyond `@defer`, there is no virtualization: 200 queries × 6 cards ≈ 1200 card components once everything is scrolled into view. | canvas |
| D8 | Low | Review popover is absolutely positioned above a sticky dock; on very short viewports (~400 px) it can extend past the top edge with no max-height guard relative to the viewport. | `.mc-review` |
| D9 | Low | The cluster `+` button only adds; it cannot toggle its candidate off. | `selectOne()` |
| D10 | Low | Switching to Single Search destroys the multi component (real `@if`), losing results; that is intended, but there is no warning. | host page |
| D11 | Low | `POST /bulk-add` has no backend test despite being destructive (writes the user's MAL list). | `MalController` |
| D12 | Low | `results, progress and counters` are correct but the completion summary (added/failed) never clears when a new search starts — it does clear on `start()`, but not when the user edits the list and re-runs via `retryAll`. | component |

---

## 12. Acceptance checklist for a revamp

- [ ] No cap on pasted lines; counter shows the exact unique-title count.
- [ ] Lines under 3 chars flagged `trop court` and never sent to the API (no red errors).
- [ ] Queue: concurrency ≤ 2, ≥ 350 ms spacing, 429 honours `Retry-After`, pause/resume/cancel all
      leave **no stuck `loading` state** (D1).
- [ ] Results render the real `app-anime-card` at 320 × 400 with no stretching or clipped metadata.
- [ ] Single-result clusters pack 4–5 per row at 1440 px; zero horizontal scroll at 390 px.
- [ ] Owned cards dimmed + desaturated + emerald badge + non-selectable, still open the panel.
- [ ] Checkbox click never opens the panel; selection is deduped by `malId` across clusters.
- [ ] Filter pills accurate (`All = missing + owned`), empty clusters hidden, selection preserved.
- [ ] Batch add flips cards live per chunk, keeps successes on partial failure, retry-failed works.
- [ ] Issues bar lists `sans résultat / trop court / erreurs` with per-item and bulk retry.
- [ ] `en.json` and `fr.json` complete, natural French, no dead keys.
- [ ] `npm run build` green, `dotnet test` ≥ 261 passing, vitest parse+queue suites green.
