# AGENTS.md — MetaAnime

Two-tier context: this file is always loaded; `docs/context/` holds the per-feature truth.
Read the matching file before editing a feature.

## Hard rules (never violate)

- **Never commit, push or stage.** Leave every change uncommitted for human review.
- **Never disturb the live dev environment** (`:4200`, the running API, the live DB).
- Live checks use a sandbox: Podman Postgres 17 on `:5432`, API on `http://127.0.0.1:5097`,
  UI on `:4210` with a scratch proxy. The committed `ui/meta-anime-ui/proxy.conf.json` targets
  `http://meta-anime-api:8080` (container host) — create `proxy.scratch.json` for the sandbox
  instead of editing it.
- **Never use `pkill -f`** (it kills the agent shell). Clean up by PID: `pgrep -f <pattern>` then
  `kill <pid>`; remove the scratch DB container; delete `proxy.scratch.json`.
- **Never create EF Core migrations.** The schema is produced by `EnsureCreatedAsync()` at boot
  (`api/MetaAnime.Presentation/Utilities/Extensions/ServicesExtensions.cs:233`); there is no
  `Migrations/` folder in the repo.
- **Never add NuGet or npm packages** without explicit approval.
- **Never guess** paths, fields, DTOs or test results — grep/read first, report real output.
- Credentials and connection strings are never echoed into chat or docs.

## Stack & architecture

**Backend (.NET 10 / C# 14)** — Clean Architecture over 11 projects (`api/MetaAnime.sln`):
`Domain` → `Core` (interfaces, `Result<T>`, `Constants`) → `Application` (services, Hangfire jobs)
→ `Infrastructure*` (EF Core + provider SDKs) → `Presentation` (controllers, SignalR, DI).
- Primary constructors; `Result<T>` railway; **no `throw` in the service layer**.
- Errors come from `Constants.Errors` (one dedicated constant per operation).
- Controllers route through `AnimeMediatorService` / `IMediator` — never repositories directly.
- Pure helpers stay pure (no repositories, no `IMemoryCache` inside the algorithm).
- Logging: EF Core / linq2db / Npgsql are Warning-level in `appsettings.json` **and** gated out of
  the in-UI log feed (`api/MetaAnime.Core/Logging/LogSuppression.cs`).

**Frontend (Angular 21)** — standalone components only, signals (`signal()`, `input()`, `output()`,
`computed()`), `OnPush`, `@if`/`@for` (never `*ngIf`, `*ngFor`, `@Input`, `@Output`).
- SCSS custom properties; no raw hex where a token exists.
- `@ngx-translate`: always update **both** `en.json` and `fr.json`; French must read native.
- Support light + dark theme, `prefers-reduced-motion: reduce`, and the `<= 991.98px` mobile dock.
- Never bind `Space` as a global shortcut.

## Commands

```bash
# API tests (from repo root) — expect "failed: 0"
dotnet test api/MetaAnime.sln

# one test class
dotnet test api/MetaAnime.sln --filter "FullyQualifiedName~MalControllerBulkAddTests"

# UI build — expect "Application bundle generation complete"
export PATH=/home/linuxbrew/.linuxbrew/bin:$PATH   # Homebrew node
npm --prefix ui/meta-anime-ui run build

# pure TS specs (vitest, no TestBed)
cd ui/meta-anime-ui && npx vitest run src/app/mal-search/
```

## Context index

| File | Scope |
|---|---|
| `docs/context/00-invariants.md` | Layout, layers, patterns, i18n, theme, DB policy, sandbox protocol |
| `docs/context/01-sync-and-matching.md` | `AnimeSyncJob`, provider refresh, matching, merge/concurrency |
| `docs/context/02-activity-and-logs.md` | Activity feed, producers, server log ring buffer, `.txt` export |
| `docs/context/03-mal-integration.md` | MAL auth, list writes, search, franchise constellation, quick update |
| `docs/context/04-sonarr-and-library.md` | Sonarr queue/add, library analysis, codec enrichment |
| `docs/context/05-plex.md` | Plex auth, source service, watch-history polling, deep links |
| `docs/context/06-kometa-and-crosslinks.md` | Kometa mapping tables, anime identity, manual cross-links |
| `docs/context/07-seasonal-and-suggestions.md` | Seasonal listings, suggestion calculator, MAL status pills |
| `docs/context/08-anilist-and-cast.md` | AniList pacing/negative cache, cast, Seiyuu Nexus graph |
| `docs/context/09-shell-navigation-and-theming.md` | App shell, desktop nav, mobile dock, theme, guards, interceptors |
| `docs/context/10-settings-and-config.md` | Settings, PropertyBag, setup wizard, provider health, config backup |
| `docs/context/11-multi-search.md` | MAL multi-search / multi-add (parse → queue → clusters → batch add) |

## Commit attribution

Repo rule: AI-produced commits carry
`Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`.
(This agent does not commit — see Hard rules.)
