# 09 — Shell, navigation & theming

The app chrome every page renders inside: navbar, drawer, bottom dock, toasts, theme.

## Scope & file map

| Path | Role |
|---|---|
| `ui/meta-anime-ui/src/app/app.html:36` | Desktop nav link set (Home / Animes / Seasonal / MAL Search / Activity / Library) |
| `ui/meta-anime-ui/src/app/app.html:350` | Drawer links (incl. Activity, Settings, theme, logout) |
| `ui/meta-anime-ui/src/app/app.html:466` | Mobile bottom dock (`bottom-nav`), `<= 991.98px` |
| `ui/meta-anime-ui/src/app/app.scss:1678` | `.bottom-nav` — fixed pill, `space-evenly`, `64px` |
| `ui/meta-anime-ui/src/app/app.ts:1` | Shell logic: overlays, dock hide-on-scroll, sync indicator |
| `ui/meta-anime-ui/src/app/app.routes.ts:48` | Route table (all pages behind `authGuard`; `/` also `malConnectedGuard`) |
| `ui/meta-anime-ui/src/app/services/theme.service.ts:1` | Dark/light + OS follow |
| `ui/meta-anime-ui/src/app/guards/` | `authGuard`, `loginGuard`, `malConnectedGuard` |
| `ui/meta-anime-ui/src/app/interceptors/api-key.interceptor.ts:1` | Attaches the API key |
| `ui/meta-anime-ui/src/app/services/mobile-detection.service.ts:1` | Viewport/mobile signal |
| `ui/meta-anime-ui/src/app/services/notification.service.ts:1` | Toasts + deep-link actions |
| `ui/meta-anime-ui/src/app/models/` | Shared DTOs (`ui/meta-anime-ui/src/app/models/anime.models.ts:276` = `SeasonalAnimeItem`) |

## Data flow

```
app.ts (signals)
  ├── providerState.service  → what the nav/dock may show (Sonarr-only pages, Bot-kun slot)
  ├── syncSignalR.service    → sync indicator + toast actions
  ├── theme.service          → <html data-theme>
  └── router-outlet ──→ page component
```

## Contracts & signals

- Dock slots: Home, Animes, [Bot-kun hero if enabled], Seasonal, MAL Search, [Lucky Pick if Bot-kun off].
  **Activity is deliberately NOT in the dock** (it lives in the desktop nav + drawer).
- `.bottom-nav` uses `justify-content: space-evenly` with content-sized items, so slots re-space
  automatically — never hard-code a fifth/sixth width.
- Routes: `/`, `/animes`, `/seasonal`, `/mal-search`, `/settings`, `/library`, `/activity`,
  `/welcome`, `/login`, `/auth/mal/callback`, `**`.
- Toasts carry a translation key + optional action (`{ route, queryParams }`) — the "View log →" action
  targets `/activity?view=logs`.

## Edge cases & do-not-touch

- The shell reserves bottom padding for the floating dock (`.app-outlet`); removing it hides the last
  row of every list behind the dock.
- Overlays (`anyOverlayOpen()`) and scroll direction both hide the dock — don't add a third independent
  hide path.
- Theme is a `data-theme` attribute plus CSS variables; components must use tokens so light mode works.
- A page that needs a provider must gate its nav entry on `providerState`, not on a hard-coded list.
