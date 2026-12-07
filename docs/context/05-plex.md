# 05 — Plex

Plex supplies library membership and the only real "episode watched" signal in the app.

## Scope & file map

| Path | Role |
|---|---|
| `api/MetaAnime.Presentation/Controllers/PlexAuthController.cs:1` | Plex PIN auth flow (link a server) |
| `api/MetaAnime.Infrastructure.Plex/Services/PlexAuthService.cs:1` | PIN creation/polling, token exchange |
| `api/MetaAnime.Infrastructure.Plex/Services/PlexAnimeSourceService.cs:1` | Library dump → `CacheEntry(Plex)` |
| `api/MetaAnime.Infrastructure.Plex/Constants.cs:1` | Plex constants |
| `api/MetaAnime.Application/Services/PlexWatchHistoryPoller.cs:42` | `PollAsync` — history → `EpisodeWatched` activity |
| `ui/meta-anime-ui/src/app/services/plex-deep-link.service.ts:1` | Builds `app.plex.tv` links (machine id) |

## Data flow

```
Plex PIN ──PlexAuthController──→ PlexAuthService ──→ token stored in PropertyBag
Plex libraries ──PlexAnimeSourceService──→ CacheEntry(Plex) ──→ sync/match

GET /status/sessions/history/all   (server-wide!)
   → PlexWatchHistoryPoller.PollAsync
       filter: Plex:AnimeSections ∩ anime-by-MAL-id, 7-day lookback
       → ActivityLog(EpisodeWatched, OccurredAt = viewedAt)
       → SignalR activitySyncStarted/Done
```

## Contracts & signals

- Settings: `Plex:Host`, `Plex:Token`, `Plex:MachineIdentifier`, `Plex:AnimeSections`.
- Plex history is **server-wide**: every item from every library comes back. Filtering happens in
  `PlexWatchHistoryPoller` — by section first, then by anime MAL id (the tag is *not* the criterion).
- The poller uses `viewedAt` for the event timestamp and `plex-hist-{key}` as the dedupe key.
- Deep links: `https://app.plex.tv/desktop/#!/server/{machineIdentifier}/details?key=…`, resolved from
  the row's rating key. Never build a link from the configured LAN host — it leaks an internal IP.

## Edge cases & do-not-touch

- Rows without a resolvable anime identity are dropped, not displayed as "unknown".
- The 7-day `Lookback` is applied on provider timestamps; tests must anchor fixtures relative to `UtcNow`.
- Two Plex sources exist in the sync path (library + history); a failure in history must not fail the
  library merge.
- Plex membership alone never makes an anime "owned" in MAL terms — the badge and the write path are
  separate concepts.
- Those `EpisodeWatched` rows are also the input of the Plex → MAL scrobble preview
  (`MalScrobbleCalculator`: distinct `(season, episode)` per MAL id, latest 365 days). The preview
  never writes; a user-selected batch goes through `POST /api/v1/mal/scrobble-apply`.
