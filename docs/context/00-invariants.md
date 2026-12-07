# 00 — Invariants (shared ground truth)

Every feature file assumes this. Do not repeat it there.

## Layout (verified)

| Path | What lives there |
|---|---|
| `api/MetaAnime.sln` | 11 projects: Domain, Core, Application, Infrastructure (+ Kometa/MyAnimeList/Plex/Sonarr), Presentation, UnitTests, IntegrationTests |
| `api/MetaAnime.Domain/Entities/` | EF entities (`Anime`, `CacheEntry`, `AnimeMapping`, `ActivityLog`, …) |
| `api/MetaAnime.Core/` | Interfaces, `Result<T>`, `Constants`, `SettingsKeys`, `Logging/` |
| `api/MetaAnime.Application/Services/` | 21 services (matching, mediator, providers, activity, library, AniList) |
| `api/MetaAnime.Application/BackgroundJobs/` | Hangfire: `AnimeSyncJob`, `DownloadStatsCacheJob`, `MalTokenRefreshJob`, `SonarrCodecEnrichmentJob`, `ProviderHealthMonitor` |
| `api/MetaAnime.Presentation/Controllers/` | 16 controllers (`Anime`, `Mal`, `MalAuth`, `PlexAuth`, `Sonarr`, `Seasonal`, `Activity`, `Logs`, `Settings`, `LibraryAnalysis`, `BotKun`, `Auth`, `FileSystem`, `PropertyBag`, `Status`, `SystemHealth`) |
| `api/MetaAnime.Presentation/Hubs/` | `SyncHub`, `SyncProgressNotifier` (SignalR) |
| `ui/meta-anime-ui/src/app/` | 40 feature dirs + `services/` (29), `models/`, `shared/`, `guards/`, `interceptors/` |
| `ui/meta-anime-ui/src/assets/i18n/` | `en.json`, `fr.json` — the only dictionaries |

## Clean Architecture rules

- `Domain` has no dependency; `Core` depends on Domain only; `Application` on Core/Domain;
  `Infrastructure*` on Core/Domain; `Presentation` on everything.
- Controllers talk to `AnimeMediatorService` (`api/MetaAnime.Application/Services/AnimeMediatorService.cs:1`)
  or `IMediator` handlers — **never** a repository directly.
- Services return `Result` / `Result<T>`; failures carry a dedicated `Constants.Errors.*` code.
  `throw` is reserved for infrastructure boundaries; a job catches and converts.
- Pure algorithms (matching scores, suggestion ranking, trend buckets, log formatting) live in
  `Utilities/` or `Core/Logging/` and take no repository/cache dependency, so they stay unit-testable.

## Database policy (corrects older docs)

- **The schema is created by `EnsureCreatedAsync()`, not migrations**
  (`api/MetaAnime.Presentation/Utilities/Extensions/ServicesExtensions.cs:233`).
- There is **no** `api/MetaAnime.Infrastructure/Migrations/` directory. Any instruction that says
  "fold the change into `20260218040302_InitialCreate.cs`" is stale — that file does not exist.
- Because the app drops/recreates on a fresh start, schema edits mean editing the entity + DbContext
  configuration and restarting with an empty database.
- Dev DB is ephemeral per apphost run (the user rejected volume persistence).

## Frontend conventions

- Angular 21, standalone, signals + `OnPush`, `@if`/`@for` only.
- Cards/details reuse `app-anime-card` and `app-anime-detail-panel`; never fork their layout.
- `app-anime-card` is a **horizontal 320 × 400** card (175 px cover, 130 px ≤768 px) — not a 2:3 poster.
- i18n: `assets/i18n/{en,fr}.json`. Always write both, structurally (`json.load` → mutate → dump with
  `indent=2, ensure_ascii=False`), then verify by regexing the keys the template uses.
- Theme: `services/theme.service.ts` (dark default, light supported, `followOsTheme`).
- Motion: honour `prefers-reduced-motion: reduce`. Breakpoint for the mobile dock: `<= 991.98px`.

## Verification protocol

```bash
export PATH=/home/linuxbrew/.linuxbrew/bin:$PATH          # Homebrew node
dotnet test api/MetaAnime.sln                              # 274 passing at last run
npm --prefix ui/meta-anime-ui run build                    # "Application bundle generation complete"
cd ui/meta-anime-ui && npx vitest run src/app/mal-search/   # pure TS specs
```

- `ng test` (`npm test`) is wired to the vitest builder and is green: 9 spec files / 93 tests.
  `ng test --watch=false` is the whole suite; `npx vitest run` alone has no config in this repo
  (no `vitest.config.*`), so it only resolves specs that import their globals from `vitest` and
  cannot compile Angular component specs — use the builder for the full run.
- Backend tests: `api/MetaAnime.UnitTests` covers services/controllers with Moq; `MetaAnime.IntegrationTests`
  exists but is not part of the default run in this environment.

## Sandbox & cleanup

- Sandbox ports: Postgres `:5432`, API `127.0.0.1:5097`, UI `:4210`. The live apphost owns `:5090`
  (`api/MetaAnime.Presentation/Properties/launchSettings.json:10`) and `:4200` — never touch them.
- `ui/meta-anime-ui/proxy.conf.json` targets `http://meta-anime-api:8080`; copy it to
  `proxy.scratch.json` with `http://127.0.0.1:5097` for sandbox runs, and delete it afterwards.
- Kill by PID only (`pgrep -f …` then `kill <pid>`). `pkill -f` takes the agent shell with it.
