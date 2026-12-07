# 03 — MAL integration

MyAnimeList as a source (sync), as a destination (list writes) and as a discovery surface.

## Scope & file map

| Path | Role |
|---|---|
| `api/MetaAnime.Presentation/Controllers/MalController.cs:193` | `GET /api/v1/mal/anime-search` (details) |
| `api/MetaAnime.Presentation/Controllers/MalController.cs:101` | `POST /api/v1/mal/bulk-add` (multi-add, 25-cap, 350 ms pacing) |
| `api/MetaAnime.Presentation/Controllers/MalController.cs:157` | `GET /mal/scrobble-preview`, `POST /mal/scrobble-apply` (Plex → MAL progress) |
| `api/MetaAnime.Application/Utilities/MalScrobbleCalculator.cs:1` | Pure Plex-vs-MAL diff (candidates, cap, status suggestion) |
| `api/MetaAnime.Presentation/Controllers/MalController.cs:58` | `PUT /api/v1/mal/list/{animeId}` single status write |
| `api/MetaAnime.Presentation/Controllers/MalAuthController.cs:1` | OAuth start/callback/refresh |
| `api/MetaAnime.Infrastructure.MyAnimeList/Services/MalAnimeSourceService.cs:1` | Source pull (list + metadata) |
| `api/MetaAnime.Infrastructure.MyAnimeList/Services/MalOAuthService.cs:1` | OAuth code exchange |
| `api/MetaAnime.Infrastructure.MyAnimeList/Services/MalTokenService.cs:1` | Token storage/refresh |
| `api/MetaAnime.Infrastructure.MyAnimeList/MalAuthenticationException.cs:6` | Auth boundary exception |
| `api/MetaAnime.Application/BackgroundJobs/MalTokenRefreshJob.cs:1` | Background token refresh |
| `api/MetaAnime.Application/Services/AnimeMediatorService.cs:1253` | `GetSeasonalSuggestionsAsync` (MAL list awareness) |
| `api/MetaAnime.Application/Services/AnimeMediatorService.cs:1813` | `UpdateMalListStatusAsync` |
| `ui/meta-anime-ui/src/app/services/anime.service.ts:259` | `searchMalAnimeWithDetails` |
| `ui/meta-anime-ui/src/app/services/anime.service.ts:268` | `bulkAddMalList` |
| `ui/meta-anime-ui/src/app/mal-search/mal-search.component.ts:1` | Single-query search page + mode switch |
| `ui/meta-anime-ui/src/app/mal-quick-update/` | Quick status modal |
| `ui/meta-anime-ui/src/app/mal-callback/` | OAuth landing page |
| `api/MetaAnime.UnitTests/Controllers/MalControllerBulkAddTests.cs:1` | Bulk-add contract tests |

## Data flow

```
MAL OAuth ──MalAuthController──→ MalOAuthService ──→ MalTokenService (tokens)
MAL list ──MalAnimeSourceService──→ CacheEntry(MAL) ──→ sync/match ──→ Anime rows

User action ──PUT /mal/list/{id}──→ UpdateMalListStatusAsync ──→ MAL API
Multi-add    ──POST /mal/bulk-add──→ per-id writes, paced 350 ms, {succeeded[],failed[]}
Scrobble     ──GET /mal/scrobble-preview──→ MAL cache + EpisodeWatched rows → candidates
             ──POST /mal/scrobble-apply──→ ApplyMalScrobblesAsync → paced UpdateMalListStatusAsync
```

## Contracts & signals

- Valid statuses: `watching · completed · on_hold · dropped · plan_to_watch`.
- `anime-search` requires `q` ≥ 3 chars after trim → `MalSearchQueryTooShort` (400).
- `bulk-add` caps at 25 ids, dedupes case-insensitively, returns 200 even on partial failure.
- Scrobble preview candidates carry `suggestedEpisodes` (Plex count capped at `num_episodes`) and
  `suggestedStatus` (`completed` once the cap reaches the total, else `watching`); apply caps at 25,
  paces ≥ 350 ms per id and returns `{succeeded[], failed[{malId,error}]}` with HTTP 200.
- Nothing is ever written silently: the preview is read-only and apply only writes the selection.
- MAL search results use `SeasonalAnimeItem` (`ui/meta-anime-ui/src/app/models/anime.models.ts:276`);
  the card needs `AnimeDetailsResponse`, mapped by `mal-search/seasonal-item-details.ts`.
- Franchise constellation: `GET /api/v1/mal/franchise/{malId}` — graph of relations, opened from the
  detail panel, not a page.

## Edge cases & do-not-touch

- A MAL id is **not** a local id. The drawer opens with the local `animeId`; `malId` is the fallback
  lookup and the external deep link. Mixing them yields a blank panel ("empty details???").
- MAL rejects short/hostile queries: pre-filter `< 3` chars client-side instead of surfacing red errors.
- Never log tokens or refresh payloads; `MalAuthenticationException` maps to 401 with a code, never a stack.
- Rate limits: anything that writes must stay ≥ 350 ms apart per id (server-enforced in bulk-add).
