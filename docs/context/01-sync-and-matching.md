# 01 — Sync & matching

Turns the three provider caches (Sonarr, Plex, MAL) into canonical `Anime` rows plus `AnimeMapping`
(anime ↔ AniDB) rows. Everything else in the app reads the result.

## Scope & file map

| Path | Role |
|---|---|
| `api/MetaAnime.Application/BackgroundJobs/AnimeSyncJob.cs:27` | Orchestrator; guards, diffing, activity log, scheduling |
| `api/MetaAnime.Application/Services/AnimeService.cs:1` | `RefreshData` fan-out over providers (MAL + Plex + Sonarr concurrently) |
| `api/MetaAnime.Application/Services/AnimeMatchingService.cs:67` | `MatchAsync`: Kometa IDs → fuzzy title fallback → merge |
| `api/MetaAnime.Application/Services/AnimeMappingService.cs:1` | Result-wrapping of the mapping repository |
| `api/MetaAnime.Infrastructure/Repositories/AnimeRepository.cs:50` | `MergeBySourceAsync` (upsert by `SourceId`) |
| `api/MetaAnime.Infrastructure/Repositories/CacheEntryRepository.cs:76` | `MergeBySourceAsync` for raw provider blobs |
| `api/MetaAnime.Infrastructure/Repositories/AnimeMappingRepository.cs:68` | `GetPagedAniDbIdsAsync`, merge/delete mappings |
| `api/MetaAnime.Infrastructure/Repositories/ConcurrencyRecovery.cs:1` | Reload-and-detach for `DbUpdateConcurrencyException` |
| `api/MetaAnime.Presentation/Controllers/AnimeController.cs:1` | `POST /api/v1/animes/sync` (409 while running) |
| `api/MetaAnime.UnitTests/Services/SyncStateTrackerTests.cs` | Job state machine coverage |

## Data flow

```
Hangfire cron / POST /animes/sync
   → AnimeSyncJob.SyncAnimeMetadata  (IsFullSyncRunning guard + [DisableConcurrentExecution])
      → snapshot counts (before)
      → AnimeService.RefreshData      ── Sonarr ┐
                                      ── Plex   ├─→ CacheEntry upsert per source
                                      ── MAL    ┘
      → AnimeMatchingService.MatchAsync
           Kometa (platform,id) index → AnimeMapping rows
           unresolved → fuzzy title (≥0.9) + year(±1) → borrowed AniDbId
      → merge into Anime + AnimeMapping (per-row conflict recovery)
      → activity log entry + SignalR progress + DownloadStatsCacheJob (first run)
```

## Contracts & signals

- Providers write raw JSON blobs into `CacheEntry (AnimeSource, SourceId, RawData)`; `Anime` is the
  normalised projection (`AnimeSource`, `SourceId`, `Title`, `ExternalAnimeIdentifiers`).
- Identity is `(AnimeSource, SourceId)`; `AnimeMapping` links an `Anime.Id` to an `AniDbId` (N:M).
- Progress: `SyncStepKeys.Kometa | Refresh | Match`, pushed through `ISyncProgressNotifier` → `SyncHub`.
- Counts/diff for the activity feed: `providerCounts` before/after + capped `diffs`.
- Scheduling: `AnimeSyncJob.ScheduleAsync` maps the PropertyBag interval (`hourly|every6h|every12h|weekly|daily`)
  to a cron expression (`Constants.JobNames.AnimeMetadataSync`).

## Edge cases & do-not-touch

- **Two writers can delete the same row.** `MergeBySourceAsync` loads tracked entities, then
  `ExecuteDeleteAsync` tombstones the stale ones; a concurrent run can remove a row that is still
  tracked. `ConcurrencyRecovery.ReloadAndDetachAsync` reloads each conflicted entry and reports the
  vanished ids so the caller can re-insert; a second conflict is logged and skipped, never thrown.
  Entries left `Detached`/`Deleted` are detached too (a DELETE that matched zero rows can never
  succeed on retry), and both `MergeBySourceAsync` implementations detach their diffed graph when
  done — the scoped `DbContext` is shared by every provider in one run, so a stale tracked row used
  to fail the *next* provider's `SaveChanges` as well.
- **A concurrency conflict flattened into a `Result`** carries the dedicated code
  `Constants.Errors.ConcurrencyConflict` (`api/MetaAnime.Application/Utilities/ConcurrencyConflicts.cs`
  classifies by exception type name — `AnimeService.RefreshData`, `AnimeMappingService` writes).
  `AnimeSyncJob` branches on `Error.Code` → Warning, not Error; message text is never sniffed.
- Matching thresholds: `TitleOnlyThreshold = 0.8`, `StrongTitleThreshold = 0.9`, `YearTolerance = 1`.
  Only StrongTitle+Year pairs are auto-persisted; the rest surface as unmatched candidates.
- MAL-hostile titles are normalised before searching — do not "improve" the query string per call site.
- The job must always reach `stateTracker.EndSync(...)` (finally block); a leaked `_active` flag
  blocks every later sync.
