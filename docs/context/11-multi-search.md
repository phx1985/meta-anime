# 11 — MAL multi-search & multi-add

Inside `/mal-search` only: paste one title per line (no cap), run them through a throttled queue, review
results as standard cards in per-query clusters, and batch-add the selection to MAL.

## Scope & file map

| Path | Role |
|---|---|
| `ui/meta-anime-ui/src/app/mal-search/multi-search-parse.ts:1` | Pure parsing: markers, dedupe, FNV ids, `tooShort`, `RESULTS_PER_QUERY = 6` |
| `ui/meta-anime-ui/src/app/mal-search/multi-search-queue.ts:1` | Pure queue: 2 workers, 400 ms pacing, pause/resume/cancel, 429 + `Retry-After` |
| `…/mal-multi-search/mal-multi-search.component.ts:1` | Signals, derived state, selection, batch add, session persistence |
| `…/mal-multi-search.component.html:1` | Workspace bar, head, progress, filters, issues bar, canvas, dock, review |
| `…/mal-multi-search.component.scss:1` | Clusters/cards/pills/dock/review + ≤640 px |
| `…/mal-search/seasonal-item-details.ts:1` | `toAnimeDetails` mapper (shared with single search) |
| `…/mal-search/mal-search.component.html:9` | Mode switch + `@if/@else`; `#filterBodyTpl` lifted to file end (`:491`) |
| `ui/meta-anime-ui/src/app/services/anime.service.ts:259` | `searchMalAnimeWithDetails` |
| `ui/meta-anime-ui/src/app/services/anime.service.ts:268` | `bulkAddMalList` |
| `api/MetaAnime.Presentation/Controllers/MalController.cs:101` | `POST /api/v1/mal/bulk-add` (25 cap, 350 ms/id) |
| `…/multi-search-parse.spec.ts:1`, `…/multi-search-queue.spec.ts:1` | 23 vitest cases |
| `api/MetaAnime.UnitTests/Controllers/MalControllerBulkAddTests.cs:1` | 7 controller cases |
| `docs/mal-multi-search-spec.md:1` | Full external spec + defect matrix |

## Data flow

```
rawInput ──parse──▶ queries[] {id, query, tooShort}
                      │
        MultiSearchQueue (2 workers, 400 ms, 429 back-off)
          search → GET /api/v1/mal/anime-search?limit=6
          onUpdate({id,status,results}) → Map<id, LineState>
                      ▼
   counts / visibleGroups / issues  ──▶ canvas (fit-content clusters, 320×400 cards)
                      ▼
   selection Map<malId, item> ──▶ dock (review popover) ──▶ POST /bulk-add chunks of 5
```

## Contracts & signals

- Card slot is pinned **320 × 400** (native `app-anime-card` geometry); owned cards are
  `opacity .48 / saturate .35`, badged `✓ Dans ma liste`, and not selectable.
- Counters are three vocabularies: titles (input) / queries searched (progress) / matched cards (filters).
- `LineStatus = pending | loading | success | empty | error | paused | too_short | cancelled`.
- Issues bar groups `empty · too_short · error · cancelled`; `retryAll` never retries `too_short`.
- Batch add: `ADD_CHUNK = 5`, per-id `{succeeded, failed}`, successes flip live, failures stay retryable
  via `failedItems` (full objects, filter-independent).
- Session persistence: `sessionStorage['malSearch.multi.v1'] = { rawInput, addStatus }` (results are not persisted).

## Edge cases & do-not-touch

- **Cancel must terminate every unfinished line** (`cancelled`) before aborting — otherwise spinners and
  the progress bar freeze. The queue owns that, not the component.
- The host page must not `@if`-wrap the single-search DOM without lifting `#filterBodyTpl` first; Angular
  template refs are lexical and the build fails with `Property 'filterBodyTpl' does not exist on …`.
- `HttpClient` has no `AbortSignal` option here — cancellation is `takeUntil(subject)`, bridged from the
  queue's controller in `searchWithAbort`.
- Do not add an input cap; throttling belongs to the queue. Do not add a second range/filter control.
- Leaving the mode with work in progress asks for confirmation (`requestModeSwitch` + `hasUnsavedWork`).
