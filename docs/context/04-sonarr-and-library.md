# 04 — Sonarr & library analysis

Sonarr is both a source (series library) and a destination (add series, trigger searches); library
analysis is the "what do I actually have" report.

## Scope & file map

| Path | Role |
|---|---|
| `api/MetaAnime.Presentation/Controllers/SonarrController.cs:1` | Queue, profiles, root folders, add-series, manual search |
| `api/MetaAnime.Presentation/Controllers/LibraryAnalysisController.cs:1` | Analysis endpoints (series list, enrichment, 499 on cancel) |
| `api/MetaAnime.Application/Services/LibraryAnalysisService.cs:36` | `CreateRestClient(host)` — Sonarr HTTP client factory |
| `api/MetaAnime.Application/Services/LibraryAnalysisService.cs:305` | `GetSonarrSettingsAsync` (PropertyBag → host/key) |
| `api/MetaAnime.Infrastructure.Sonarr/Services/SonarrAnimeSourceService.cs:1` | Library dump → `CacheEntry(Sonarr)` |
| `api/MetaAnime.Application/BackgroundJobs/SonarrCodecEnrichmentJob.cs:1` | Deferred codec/quality enrichment |
| `ui/meta-anime-ui/src/app/library-analysis/` | Analysis page, table, charts, detail panel |
| `ui/meta-anime-ui/src/app/add-series-wizard/` | Add-series flow (Sonarr + MAL options) |
| `ui/meta-anime-ui/src/app/services/sonarr.service.ts:1` | All Sonarr HTTP |
| `ui/meta-anime-ui/src/app/services/library-analysis.service.ts:1` | Batched enrichment (`concatMap`, 100/batch) |

## Data flow

```
Sonarr API ──SonarrAnimeSourceService──→ CacheEntry(Sonarr) ──→ sync/match ──→ Anime
Library page ──GET /library-analysis/series──→ aggregated rows
             ──enrich batches of 100──→ per-series metadata (cancellable → 499)
Add wizard   ──GET /sonarr/profiles|rootfolders──→ POST /sonarr/add
```

## Contracts & signals

- Sonarr settings live in the PropertyBag (`host`, `apiKey`, root folder, profile, monitor); missing
  settings means "not configured", never an exception.
- Enrichment is **batched** (100 per call) and cancellable; a client-side cancel must produce one
  `LogDebug`, not hundreds of `fail:` lines.
- Codec enrichment runs as a follow-up Hangfire job (`SonarrCodecEnrichmentJob`), never inside the sync
  critical path.
- The library page is Sonarr-only in navigation (`providerState.sonarrEnabled()`).

## Edge cases & do-not-touch

- Polly logging: the Sonarr client uses its own pipeline. `fail: Polly[3]` on a final retry is normal
  Error-level logging, not a bug.
- A cancelled request must not be logged as an error: `LibraryAnalysisService` catches
  `OperationCanceledException` with a cancelled token separately and the controller answers 499.
- Anime rows written by Sonarr merges are keyed on `(AnimeSource.Sonarr, SourceId)` — never re-key.
- Deep links go to `{sonarr}/series/{slug}` when a TvdbId/SonarrSeriesId exists, otherwise a
  punctuation-insensitive title search on `/add/search` — never a bare host.
