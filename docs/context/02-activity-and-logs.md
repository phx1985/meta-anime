# 02 — Activity feed & server logs

The `/activity` hub: what the sync/providers actually did (timeline + analytics) and the API's own log
stream, with a plain-text export.

## Scope & file map

| Path | Role |
|---|---|
| `api/MetaAnime.Presentation/Controllers/ActivityController.cs:1` | `GET /api/v1/activity/{feed,summary,config,trend}`, `POST /refresh` |
| `api/MetaAnime.Application/Services/ActivityLogService.cs:346` | Feed assembly, per-card provider links |
| `api/MetaAnime.Application/Services/ActivityLogService.cs:524` | `BuildProviderLinks` (id → title → search fallback) |
| `api/MetaAnime.Application/Services/PlexWatchHistoryPoller.cs:42` | `PollAsync` — real "episode watched" producer |
| `api/MetaAnime.Application/BackgroundJobs/DownloadStatsCacheJob.cs` | Backfill / stats cache producer |
| `api/MetaAnime.Presentation/Controllers/LogsController.cs:28` | `GET /api/v1/logs/export` (plain text bundle) |
| `api/MetaAnime.Core/Logging/InMemoryLogStore.cs:1` | Bounded ring buffer (2000), newest-first snapshot |
| `api/MetaAnime.Core/Logging/LogExportFormatter.cs:1` | Export text/header/filename |
| `api/MetaAnime.Core/Logging/LogSuppression.cs:1` | Keeps EF/linq2db/Npgsql noise out of the feed |
| `ui/meta-anime-ui/src/app/activity-feed/activity-feed.component.ts:1` | Hub: `HubView = 'timeline' \| 'logs'`, trend chart, tiles |
| `ui/meta-anime-ui/src/app/activity-feed/server-logs/server-logs.component.ts:1` | Log panel: level chips, search, copy, Export (.txt), clear |
| `ui/meta-anime-ui/src/app/services/logs.service.ts:1` | `getLogs`, `exportLogs` (reads `Content-Disposition`) |

## Data flow

```
providers/jobs ──ActivityLogService.LogAsync──→ ActivityLog rows
                                    │
Plex history ──PlexWatchHistoryPoller.PollAsync (7-day lookback, anime-only by MAL id)
                                    ▼
        GET /activity/feed|summary|trend  ──→ activity-feed.component (2-column hub)
        SignalR activitySyncStarted/Done ──→ live refresh (no polling dropdown)

ILogger ──InMemoryLoggerProvider──→ InMemoryLogStore ──GET /api/v1/logs──→ server-logs panel
                                            └──GET /api/v1/logs/export──→ .txt download
```

## Contracts & signals

- Feed rows are **anime-only by MAL id** (Kometa mapping), not by Sonarr tag or Plex section membership.
- Provider links never point at a bare host or a search page when an id exists: Sonarr series, Plex
  `app.plex.tv` machine route, MAL anime page — each resolved server-side.
- Trend endpoint buckets the activity log itself (not Sonarr history), so lines agree with the tiles.
- Export format: header (export time, level, search, `N of 2000 buffered`) then
  `[yyyy-MM-dd HH:mm:ss] [ERR] [Category] message` + indented exception, `---` separator.
- The in-UI feed drops `Microsoft.EntityFrameworkCore*`, `LinqToDB*`, `Npgsql*` below Error
  (`LogSuppression`), independently of `appsettings.json`.

## Edge cases & do-not-touch

- Plex `/status/sessions/history/all` is server-wide: rows without an anime MAL id **must** be filtered
  out before display ("Miraculous" appearing in the feed was this bug).
- `CacheEntry.RawData` parsing is per-row `try/catch` — one malformed blob must not empty the index.
- The event timestamp is the provider's (`OccurredAt`, `viewedAt`), never `DateTime.UtcNow`, except syncs.
- Server logs belong to `/activity?view=logs`; the "View log →" notification action deep-links there.
- Range picker (`period` + `tzOffset`) is global to the page: feed, tiles, chart and chip counts must
  all honour it, and every tile states its range.
