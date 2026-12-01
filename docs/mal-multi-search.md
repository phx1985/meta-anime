# MAL Multi-Search & Multi-Add — Current Implementation (rewrite reference)

> **⚠️ Partially superseded (revamp pass).** The feature was rewritten after this document was
> written. What changed, in one paragraph: the queue moved out of the component into
> `mal-search/multi-search-queue.ts` (pure class, injected fetcher/clock/RNG, Retry-After-aware
> 429 back-off with jitter, real pause/resume, AbortController cancel); parsing moved to
> `mal-search/multi-search-parse.ts` (stable FNV ids, `too_short` detection at parse time, no cap);
> the host page now uses a `Single Search | Multi-Search` segmented control and a genuine
> `@if/@else` around the single-search UI (the `#filterBodyTpl` template was lifted to the end of
> `mal-search.component.html`, so the six-class `display:none` hack is gone); empty/errored/short
> queries collapsed into an issues bar; the sticky bar became a dock with an inline review popover
> (thumbnails + per-item removal + confirm); the raw input persists in `sessionStorage`
> (`malSearch.multi.v1`); clusters render through `@defer (on viewport)` with a 400 px placeholder;
> bulk chunks are 15 (server cap 25); and `applyAdded` uses a `Set<string>`.
> Unit tests now exist and run: `npx vitest run src/app/mal-search/multi-search-{parse,queue}.spec.ts`
> → **20 passing**.
>
> Everything below still describes the *first* implementation accurately (contracts, backend
> endpoint, layout numbers, invariants) and is useful colour for a rewrite — but read §5 and §6
> knowing the queue/parse/state code has since moved. Sections 3 (external contracts), 9 (defect
> list) and 10 (invariants) remain valid as-is.


**Repo:** `/home/phx/RiderProjects/meta-anime` · **Branch:** `develop` · **Status:** implemented, uncommitted
**Type:** feature (Angular 21 standalone component + 1 HTTP endpoint)
**Audience:** an agent rewriting this feature from scratch.

This document describes **exactly what exists today**, including the parts that are wrong or fragile.
It is not a wish list — §9 lists every known weakness, §10 states the invariants a rewrite must keep.

---

## 1. What the feature does

Inside the **MAL Search** page only, the user can:

1. Paste/type a list of anime titles, **one per line, no limit**.
2. Fire a **throttled queue** of MAL searches (2 concurrent, 400 ms pacing, 429 back-off).
3. Watch results stream in, grouped per query line in a flowing canvas of framed clusters.
4. Filter by list status (`All` / `Not in list` / `Already in list`) with live counts.
5. Open the standard **Anime Panel** from any card.
6. Tick cards (only ones not already in the list) and **batch-add** them to MAL,
   seeing each card flip to "already in list" as its chunk succeeds.

Out of scope: every other view (My Animes, Seasonal, Library, Activity), the global quick
search, and the existing single-query MAL search (which must keep working untouched).

---

## 2. File map

| Path | Lines | Responsibility |
|---|---:|---|
| `ui/meta-anime-ui/src/app/mal-search/mal-multi-search/mal-multi-search.component.ts` | 409 | state signals, parsing, queue, back-off, selection, batch add, panel |
| `ui/meta-anime-ui/src/app/mal-search/mal-multi-search/mal-multi-search.component.html` | 233 | collapsed bar, head, progress, filters, cluster canvas, problems chip bar, sticky bar, panel |
| `ui/meta-anime-ui/src/app/mal-search/mal-multi-search/mal-multi-search.component.scss` | 447 | canvas/cluster/card-overlay/pill/bar styles + ≤640 px overrides |
| `ui/meta-anime-ui/src/app/mal-search/seasonal-item-details.ts` | 40 | `toAnimeDetails(SeasonalAnimeItem) → AnimeDetailsResponse` (shared mapper) |
| `ui/meta-anime-ui/src/app/mal-search/mal-search.component.ts` | — | host page: `multiSearch` signal, component import |
| `ui/meta-anime-ui/src/app/mal-search/mal-search.component.html` | — | toggle chip + `<app-mal-multi-search>` mount |
| `ui/meta-anime-ui/src/app/mal-search/mal-search.component.scss` | — | `.mal-search-page--multi` hiding rules, `.multi-mode-toggle` |
| `ui/meta-anime-ui/src/app/services/anime.service.ts` | — | `searchMalAnimeWithDetails()`, `bulkAddMalList()` |
| `ui/meta-anime-ui/src/assets/i18n/{en,fr}.json` → `malSearch.multi.*` | 37 keys | all copy, both languages |
| `api/MetaAnime.Presentation/Controllers/MalController.cs` | ~254–257 | `POST /api/v1/mal/bulk-add`, `MalBulkAddRequest/Response` |
| `api/MetaAnime.Presentation/Constants.cs` | 14 | `MalBulkAddInvalid` message |

### 2.1 How it is mounted

`mal-search.component.html` line 1:

```html
<div class="mal-search-page" [class.mal-search-page--multi]="multiSearch()">
```

Header (lines 9–14) renders the entry chip **only outside multi mode**:

```html
@if (!multiSearch()) {
  <button type="button" class="multi-mode-toggle" (click)="multiSearch.set(true)">
    {{ 'malSearch.multi.enter' | translate }}
  </button>
}
```

Lines 16–18 mount the feature and wire its only output:

```html
@if (multiSearch()) {
  <app-mal-multi-search (closed)="multiSearch.set(false)" />
}
```

Single-search DOM is **not** removed by `@if` — only hidden, because several `ng-template`s
inside it (`#filterBodyTpl`) are referenced from the mobile filter sheet and would break scope:

```scss
.mal-search-page--multi {
  .search-card, .filter-card, .mal-search-result-count,
  .mal-search-grid, .mal-search-loading, .mal-search-error, .results-bar {
    display: none !important;
  }
}
```

> Coupling warning: six class names are hard-coded in that selector. Renaming them in the
> single-search template silently breaks multi mode (the whole single-search stays visible).

---

## 3. External contracts

### 3.1 Search (existing endpoint, unchanged)

`GET /api/v1/mal/anime-search?q={query}&limit={n}` — `[Authorize]`.

- Server rejects `q` shorter than **3 characters after trim** (`MalSearchQueryTooShort`).
- Returns `SeasonalAnimeItem[]`.
- Client calls it with `limit = 12` and displays only the first **6** (see §9.1).

```ts
// anime.service.ts
searchMalAnimeWithDetails(query: string, limit = 100): Observable<SeasonalAnimeItem[]> {
  const params = new HttpParams().set('q', query).set('limit', limit);
  return this.http.get<SeasonalAnimeItem[]>(`${this.malBase}/anime-search`, { params });
}
```

`malBase === '/api/v1/mal'`.

### 3.2 Batch add (new endpoint)

```ts
bulkAddMalList(items: string[], status = 'plan_to_watch'):
  Observable<{ succeeded: string[]; failed: string[] }> {
  return this.http.post<{ succeeded: string[]; failed: string[] }>(
    `${this.malBase}/bulk-add`, { items, status });
}
```

`POST /api/v1/mal/bulk-add`, `[Authorize]`, body:

```jsonc
{ "items": ["1", "5114", "…"], "status": "plan_to_watch" }
// status ∈ watching | completed | on_hold | dropped | plan_to_watch
```

Server behaviour (`MalController.BulkAdd`):

| Aspect | Value |
|---|---|
| cap | **25 ids** (`MaxBulkAddItems`) → `400 MalBulkAddInvalid` when 0 or > 25 |
| status validation | `400 MalStatusInvalid` |
| dedupe | `Distinct(StringComparer.OrdinalIgnoreCase)`, trimmed, empties dropped |
| write | `animeMediatorService.UpdateMalListStatusAsync(id, status, 0, 0)` per id |
| pacing | **350 ms `Task.Delay` after every id** (`BulkAddPacingMs`) |
| failures | per-id: `Result.IsFailure`, `MalAuthenticationException`, or any exception → `failed[]` |
| response | `{ succeeded: string[], failed: string[] }` — HTTP 200 even on partial failure |
| rollback | none: successful writes are never reverted when a later id fails |

Records live at the bottom of `MalController.cs`:

```csharp
public sealed record MalBulkAddRequest(IReadOnlyList<string> Items, string Status = "plan_to_watch");
public sealed record MalBulkAddResponse(IReadOnlyList<string> Succeeded, IReadOnlyList<string> Failed);
```

### 3.3 Components reused (do not fork them)

`app-anime-card` (`anime-list/anime-card/anime-card.component.ts`):

```ts
readonly anime = input.required<AnimeDetailsResponse>();
readonly seasonalItem = input<SeasonalAnimeItem | null>(null);
readonly glowSuccess = input<boolean>(false);
readonly showOnboardingHint = input(false);
readonly openDetails = output<string>();          // aniDbId route
readonly openDetailsByMalId = output<string>();   // malId route
readonly onboardingDismissed = output<void>();
```

Native geometry (from its SCSS): `:host { display:flex; flex-direction:column; height:100% }`,
`.card-cover { width: 175px; align-self: stretch }` (130 px ≤768 px), body fills the rest.
**It is a horizontal 320 × 400 card**, not a 2:3 poster. The single-search grid confirms it:
`grid-template-columns: repeat(auto-fill, minmax(320px,1fr)); grid-auto-rows: 400px;`
Multi-search therefore pins each slot to `320 × 400`.

`app-anime-detail-panel`:

```ts
readonly animeId = input<string | null>(null);
readonly malId = input<string | null>(null);       // fallback lookup
readonly seasonalItem = input<SeasonalAnimeItem | null>(null);
readonly sonarrBaseUrl = input<string | null>(null);
readonly noBackdrop = input<boolean>(false);
readonly closed = output<void>();
readonly addRequested = output<void>();
```

Multi-search only binds `malId` + `seasonalItem` + `(closed)`; `addRequested` is not handled.

### 3.4 Card data mapper

`toAnimeDetails(item)` builds the `AnimeDetailsResponse` the card requires:

```ts
malAnime = {
  title, id: item.inMal ? item.malId : undefined, url: item.malUrl,
  viewState: item.malViewState, synopsis, genres, coverImageUrl,
  startDate, status, mediaType,
  rating: { myScore: 0, malMean: item.malScore ?? 0 },
};
sonarrAnimes = item.inSonarr ? [{ title, url: item.sonarrUrl, exists: true }] : [];
plexAnimes   = item.inPlex   ? [{ title, url: item.plexUrl }] : [];
return { aniDbId: item.aniDbId ?? item.malId, title, description: item.synopsis,
         malAnimes: [malAnime], sonarrAnimes, plexAnimes };
```

Note `aniDbId` falls back to `malId`, and `id` is only set for in-list items — the card uses both.

---

## 4. State model

```ts
type LineStatus = 'pending' | 'loading' | 'success' | 'empty' | 'error' | 'paused';
type ListFilter  = 'all' | 'missing' | 'owned';

interface MultiLine { query: string; status: LineStatus; results: SeasonalAnimeItem[]; }
```

Signals (all `signal()`/`computed()`, `OnPush`):

| Signal | Type | Meaning |
|---|---|---|
| `rawInput` | `string` | textarea content, un-parsed |
| `parsed` | `computed<{lines: string[]; duplicates: number}>` | normalization result |
| `lines` | `MultiLine[]` | one entry per deduped query line |
| `running` | `boolean` | queue active (progress row visible) |
| `paused` | `boolean` | workers parked between requests |
| `collapsed` | `boolean` | head collapsed into the slim bar |
| `showProblems` | `boolean` | problems chip bar expanded |
| `listFilter` | `ListFilter` | active pill |
| `selected` | `Map<malId, SeasonalAnimeItem>` | cross-query unique selection |
| `addStatus` | `string` | MAL status for the whole batch |
| `adding` | `boolean` | batch in flight |
| `added` / `failed` | `string[]` | ids of the last batch |
| `panelItem` | `SeasonalAnimeItem \| null` | open detail panel |
| `totalQueries`, `searchedQueries`, `progressPercent` | computed | query counters |
| `counts` | `{all, owned, missing}` | **card** counters |
| `visibleGroups` | computed | clusters with filter applied, empty ones dropped |
| `visibleCount`, `hiddenByFilter` | computed | summary numbers |
| `problems` | computed | lines with status `error` \| `empty` (`{...line, index}`) |

Private, non-reactive: `cancelRequests$: Subject<void>`, `aborted: boolean`.

Lifecycle: `ngOnDestroy()` emits and completes `cancelRequests$` (unsubscribes every in-flight
HTTP request, since requests are piped through `takeUntil`).

---

## 5. Algorithms

### 5.1 Parsing — `parseMultiSearchInput(raw)`

```ts
for each rawLine of raw.split(/\r?\n/):
    cleaned = rawLine.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').trim()
    if empty: skip
    key = cleaned.toLowerCase(); if seen: duplicates++; skip
    lines.push(cleaned)
return { lines, duplicates }
```

- **No cap.** 200 lines → 200 queries (verified).
- Strips `1.`, `2)`, `-`, `*`, `•` prefixes.
- Case-insensitive dedupe, original order kept, duplicates counted for the UI.
- Does **not** strip surrounding quotes, year suffixes `(2024)`, or `S1`-style tags.

### 5.2 Queue — `runQueue(count, only?)`

- Queue = `only ?? [0..count)`; a shared `cursor` is incremented by each worker.
- `CONCURRENCY = 2` workers run `Promise.all`-style.
- Each iteration: `waitWhilePaused()` → `patch(index,{status:'loading'})` → `searchOne(index)` →
  `sleep(400)`.
- `waitWhilePaused()` loops `while (paused() && !aborted) await sleep(200)` — the **in-flight
  request is not aborted** by Pause; only the next one is deferred.
- On drain: `running=false`, `paused=false`.
- Cancel: `aborted=true`, emit `cancelRequests$`, `running=false`, every `loading`/`pending` line
  → `error`. The workers' pending promises reject and are swallowed by the `aborted` guard.

### 5.3 One query — `searchOne(index, attempt = 1)`

```ts
firstValueFrom(searchMalAnimeWithDetails(query, 12).pipe(takeUntil(cancelRequests$)))
  → patch(index, { status: items.length ? 'success' : 'empty', results: items.slice(0, 6) })
catch:
  if aborted: return
  status = error instanceof HttpErrorResponse ? error.status : 0
  if status === 429 && attempt <= 3: await sleep(1500 * attempt); return searchOne(index, attempt + 1)
  patch(index, { status: 'error' })
```

- `MAX_429_RETRIES = 3` → waits 1.5 s, 3 s, 4.5 s. `Retry-After` is ignored.
- A 400 (query < 3 chars after strip) becomes a permanent `error` line.
- Displayed results are capped at `TOP_RESULTS = 6` **after** fetching 12.

### 5.4 Selection

`selected: Map<malId, item>` — inherently cross-query deduped: the same MAL id returned by two
lines yields one entry and both cards render selected.

- `toggle(item)` no-ops when `item.inMal`.
- `selectTopMatches()` picks the first `!inMal` item of each **visible** cluster.
- `clearSelection()` replaces with a new empty `Map`.
- Filter changes never touch the selection; hidden-but-selected cards stay counted in the bar.

### 5.5 Counters (three vocabularies, deliberately never mixed)

| Where | Counts | Source |
|---|---|---|
| textarea footer | **titles** | `parsed().lines.length`, `parsed().duplicates` |
| progress | **queries searched** | `searchedQueries() / totalQueries()` |
| filter pills | **matched cards** | `counts()` over `allResults()` |
| summary | visible vs total cards | `visibleCount()`, `hiddenByFilter()` |
| collapsed bar | `queries · results` | `totalQueries()`, `counts().all` |
| sticky bar | **selected anime** | `selectedCount()` |

`searchedQueries()` counts statuses ∉ `{pending, loading, paused}`.
`hiddenByFilter() = counts().all − visibleCount()`.

### 5.6 Batch add — `addSelected()`

```
ids = [...selected.keys()]
for chunk of ids in slices of 10:
    result = bulkAddMalList(chunk, addStatus())         // 10 ≤ server cap 25
    succeeded += result.succeeded; failed += result.failed
    applyAdded(succeeded, failed)                        // live: flips cards mid-batch
  catch → failed += chunk; applyAdded(...)
added/failed signals set; adding=false
```

`applyAdded()` rewrites `lines` so matching items get `{...item, inMal: true}` (dim + badge +
unselectable) and deletes them from `selected`. Because it runs per chunk, pill counts and card
states update while the batch is still going. Failures stay selected; the sticky bar's
`Réessayer les échecs` simply calls `addSelected()` again.

---

## 6. Rendering

### 6.1 Block order

1. `@if (collapsed())` slim bar — `N requêtes · M résultats`, `Modifier la liste`, `Fermer`.
   `@else` head: title, hint, `textarea` (6 rows, `resize: vertical`), counter + duplicates,
   `Tout rechercher`.
2. `@if (running())` progress: 4 px bar, `Recherche X / Y requêtes…`, `Pause/Résumé`, `Annuler`.
3. `@if (lines().length)` filter pills + summary text.
4. `@if (visibleGroups().length)` `.mc-canvas` of `.mc-cluster` frames.
   `@else if (!running())` "no card matches this filter".
5. `@if (problems().length)` collapsible chip bar with per-query and bulk retry.
6. `@if (added() || failed())` completion summary (+ retry-failed button).
7. `@if (selectedCount() || adding())` sticky action bar.
8. Outside `<section>`: `@if (panelItem())` → `<app-anime-detail-panel>`.

### 6.2 Cluster markup

```html
<div class="mc-canvas">
  <section class="mc-cluster" [attr.data-status]="group.status">
    <header class="mc-cluster__head">
      <span class="mc-cluster__query" [title]="group.query">{{ group.query }}</span>
      @if (group.visible.length > 1) { <span class="mc-cluster__count">{{ group.visible.length }}</span> }
      @if (group.status === 'loading') { <span class="mc-cluster__spinner"></span> }
    </header>
    <div class="mc-cluster__cards">
      <div class="mc-card" [class.mc-card--owned]="item.inMal"
                          [class.mc-card--selected]="isSelected(item)">
        <app-anime-card [anime]="detailsFor(item)" [seasonalItem]="item"
                        (openDetailsByMalId)="openPanel(item)" (openDetails)="openPanel(item)" />
        @if (item.inMal) { <span class="mc-badge">✓ {{ 'alreadyInList' }}</span> }
        @else { <label class="mc-check" (click)="$event.stopPropagation()"> <input type="checkbox" …/> </label> }
      </div>
    </div>
  </section>
</div>
```

Zero-result and errored queries render **no frame** — they only appear in the chip bar.

### 6.3 Layout numbers (exact)

| Element | Value |
|---|---|
| `.mc-canvas` | `display:flex; flex-wrap:wrap; align-items:flex-start; gap:16px` |
| `.mc-cluster` | `width: fit-content; max-width:100%; padding:10px; border-radius:14px` |
| cluster surface | `background: color-mix(in srgb, var(--text-primary) 3%, transparent)` |
| cluster border | `1px solid color-mix(text-primary 8%)` → hover `22%` |
| `.mc-cluster__cards` | `display:flex; flex-wrap:wrap; gap:12px; align-items:flex-start` |
| `.mc-card` | `flex: 0 0 320px; width:320px; height:400px; position:relative` |
| selected ring | `box-shadow: 0 0 0 2px var(--accent-primary), 0 0 18px -4px var(--accent-primary)` |
| owned | `opacity:.5; filter:saturate(.4)` → hover/focus-within `.8 / .7` |
| `.mc-check` | `34×34` (38 on ≤640), top/left 6, `rgba(11,11,18,.72)` + `blur(4px)`, 18 px checkbox |
| `.mc-badge` | emerald `#10b981` on `#04211a`, 0.66 rem / 800, max-width `calc(100% - 12px)` |
| pills | `min-height:36px`, radius 999, active = accent border + 16% accent fill |
| progress bar | 4 px, accent fill, `transition: width 200ms` |
| sticky bar | `position:sticky; bottom: calc(env(safe-area-inset-bottom) + .5rem); z-index:15`, backdrop blur |
| ≤640 px | canvas gap 10, cluster `width:100%`, card `flex:1 1 100%; width:100%; height:400px`, bar CTA full width |

Because the cluster is `fit-content`, a **single-result query occupies ≈ 342 px** (320 + 2×10
padding + border), so five of them sit in one row on a 1440 px viewport with no dead space —
the exact problem the previous full-width-row layout had.

### 6.4 Interaction rules

- Card body click → `openPanel(item)` (both states).
- Checkbox `label` swallows the click (`stopPropagation`) → only selection toggles.
- In-list cards have no checkbox at all, so they cannot enter the selection.
- Batch completion only updates visuals — no navigation, no toast beyond the inline summary.

### 6.5 Accessibility

`aria-labelledby` on the section, `role="status" aria-live="polite"` on progress and summaries,
`role="group"` + label on the filter bar, `role="region"` on the sticky bar, `aria-label` on each
checkbox via `malSearch.multi.select` interpolation, `title` tooltip on truncated query text,
`aria-hidden` on the decorative spinner/chevron.

---

## 7. i18n catalogue (`malSearch.multi.*`, 40 declared keys, EN + FR complete, 37 used by the template)

```
enter*, exit, title, hint, placeholder, queryCount, duplicates, search, cancel, pause, resume,
progress, collapsed, editList, retry, retryAll, problems, alreadyInList, select,
state.loading*, state.empty, state.error, state.count*,
filter.label, filter.all, filter.missing, filter.owned, filter.empty,
summary.showingAll, summary.showingFiltered, summary.added, summary.failed, summary.retryFailed,
bar.region, bar.selected, bar.status, bar.selectTop, bar.clear, bar.add, bar.adding
```

`*` = declared but not consumed by this component right now: `enter` is read by the host page's
toggle chip, while `state.loading` and `state.count` are leftovers from the previous row layout.
Verified programmatically: 40 keys declared in both `en.json` and `fr.json`, 37 referenced in the
template, zero missing in either language.

Placeholders: `{{count}}`, `{{queries}}`, `{{results}}`, `{{done}}`, `{{total}}`,
`{{visible}}`, `{{hidden}}`, `{{title}}`.

Example FR copy: `Recherche 18 / 44 requêtes…`, `18 sur 44 résultats · 26 masqués`,
`12 animé(s) sélectionné(s)`, `Sans résultat / Erreurs (3)`.

MAL statuses reuse the existing `seasonal.malStatus.*` keys for the sticky-bar select.

---

## 8. Verified behaviour (what was actually run)

| Check | Result |
|---|---|
| `npm run build` (meta-anime-ui) | `Application bundle generation complete` |
| ESBuild harness on `parseMultiSearchInput` | 200 lines → 200 queries / 0 dupes; `Cowboy Bebop`×3 → 2 queries / 2 dupes; `1.`/`2)`/`-`/`•` markers stripped |
| i18n key audit | 37/37 present in `en.json` and `fr.json` |
| `dotnet test api/MetaAnime.sln` | 248 passed, 0 failed (bulk-add has **no** unit test yet) |
| Live browser run (any viewport) | **never done** — no API was available |

Pre-existing warnings, not caused by this feature: `SeasonalComponent` unused `ScoreBadgeComponent`,
initial bundle 2.69 MB vs 2.50 MB budget, `seasonal.component.scss` 60.39 kB vs 42 kB budget.

---

## 9. Known weaknesses — fix these in the rewrite

1. **Fetch/display mismatch** — requests `limit=12`, renders 6. Either render 12 or request 6.
2. **No virtualization** — 200 queries × 6 cards = up to 1200 `app-anime-card` instances mounted at
   once, every one with its own HTTP-driven state. This is the single biggest scalability risk.
3. **Short queries** — the client does not pre-validate `q.length >= 3`, so `86`, `K`, `Ai` become
   permanent red lines. Pre-filter or surface a specific "too short" state instead of `error`.
4. **Pause does not abort** the in-flight request; it only defers the next one. The `'paused'`
   status exists in the union but is never assigned.
5. **429 handling ignores `Retry-After`** and the back-off is not jittered, so 20 lines hitting the
   limit retry in lockstep.
6. **No `'success'` vs `'empty'` differentiation in the cluster canvas** — empty groups vanish into
   the chip bar silently; a user may not notice 12 of 44 queries matched nothing until they open it.
7. **Cluster header is not clickable** and has no "retry this one" affordance for `error`.
8. **Batch add is all-or-nothing on status** — one `addStatus` for the whole selection, no per-card
   status.
9. **`applyAdded` is O(n·m)** over `succeeded.includes` inside nested map; fine at 25, wasteful at
   200. Use a `Set`.
10. **No persistence** — collapsing/reloading/route-change loses the pasted list and results.
11. **Server cap 25 vs client chunk 10** — the client can never trip the cap, but the mismatch is
    undocumented in code and forces 10 sequential round-trips for 100 items (≈35 s of pure server
    pacing at 350 ms/item).
12. **The mode toggle lives in the host header** and is hidden in multi mode; the only way back is
    the component's own `Fermer`. Two different affordances for the same transition.
13. **CSS hiding of the single-search** depends on 6 class names; renaming any of them leaks the
    single-search UI into multi mode.
14. **`state.count` i18n key is now unused** (cluster badge replaced it) — dead copy.
15. **Mobile risk on ≤360 px**: the card is a horizontal layout with a 130 px cover; at
    `width:100%` on a 320 px viewport the metadata column can clip.
16. **No unit tests** for `parseMultiSearchInput`, the queue, `counts`, or `applyAdded`. Everything
    above was verified by ESBuild + manual harness only.
17. **Bulk add has no confirmation** of *what* will be added; the sticky bar shows only a count.
18. **`problems()` indexes are position-based** — the "Retry all" call patches pending lines, but if
    a new search starts while the chip bar is open the indexes no longer line up.

---

## 10. Invariants a rewrite must preserve

1. **MAL Search only.** No other view, no global search, no shared state.
2. **Reuse `app-anime-card` and `app-anime-detail-panel` as-is** — no forks, no wrapper that
   changes their internal geometry. Their native slot here is 320 × 400.
3. **Unlimited input** — no 20/25 cap in the UI; throttling is the queue's job.
4. **Three separate counter vocabularies** — titles (input), queries (progress), cards (filters).
   Never label a card count as "titles".
5. **Cross-query dedupe by `malId`** — the same anime cannot be selected or added twice.
6. **In-list cards are not selectable** but must still open the panel.
7. **Checkbox click never opens the panel** (`stopPropagation`).
8. **Selection survives filter changes**; empty clusters are hidden, not rendered as empty frames.
9. **Batch add is paced server-side** (350 ms/id) and reports per-id success; the client must
   tolerate partial failure without rolling back successes.
10. **Cards flip to in-list live**, per chunk, not at the end of the batch.
11. **FR copy must read native** — this app is French-first (`Recherche multiple`, `requêtes`,
    `masqués`), never machine-translated calques.
12. **No SQL migrations** — schema comes from `EnsureCreatedAsync()` only.

---

## 11. How to verify a rewrite

```bash
# build (PATH needs Homebrew node)
export PATH=/home/linuxbrew/.linuxbrew/bin:$PATH
cd ui/meta-anime-ui && npm run build        # expect "Application bundle generation complete"

# backend
cd api && dotnet test MetaAnime.sln          # 248 baseline, must not regress

# pure-logic harness (ng test has no headless runner in this repo)
node_modules/.bin/esbuild /tmp/parse.ts --bundle --platform=node --format=cjs \
  --outfile=/tmp/parse.cjs --log-level=error && node /tmp/parse.cjs
```

Manual checks worth scripting once an API is running (`:5090` is the user's apphost; use `:5091`
for a second instance):

| Viewport | Assert |
|---|---|
| 1440 × 900 | 5 single-result clusters share one row; no cluster wider than its cards + 20 px |
| 1440 × 900 | in-list card: `opacity ≈ .5`, `saturate ≈ .4`, emerald badge, no checkbox |
| 1440 × 900 | selected card has a 2 px accent ring and its pill counts move after each chunk |
| 390 × 844 | canvas is one column, card fills width, no horizontal scroll, bar CTA full width |
| any | clicking a card opens the panel; clicking its checkbox does not |
| any | `All + Not in list + Already in list` pill counts sum to the All total |
| any | 44-line paste → counter reads `44 titre(s)`, progress reads `X / 44 requêtes` |

---

## 12. Suggested shape of a rewrite

- Keep the component split (`*.ts` state machine / `*.html` / `*.scss`) but extract the queue into a
  plain class (`MultiSearchQueue`) with an injectable clock/HTTP so it can be unit-tested without
  Angular.
- Model per-line results as a `Map<malId, SeasonalAnimeItem>` per line plus a global
  `Map<malId, {item, selected}>`, so selection and filters are O(1).
- Compute `counts`/`visibleGroups` from that map, not by flattening arrays on every change.
- Virtualize the canvas (or at least `@defer` off-screen clusters) once a batch exceeds ~150 cards.
- Replace the `display:none` hiding of the single-search with a real `@if` **after** lifting
  `#filterBodyTpl` into a component-level `ng-template` — that removes the class-name coupling.
- Keep the endpoint contract (`POST /api/v1/mal/bulk-add`, 25-cap, 350 ms pacing, per-id result);
  add a `Retry-After`-aware 429 path and an `X-Total-Count`-style progress header if the server is
  touched.
- Add unit tests for: parsing, queue concurrency/pacing/pause/cancel, 429 back-off, filter maths,
  `applyAdded` idempotence, and the "short query" path.
