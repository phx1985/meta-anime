# 07 — Seasonal & suggestions

The "what airs now / what should I pick up" surface: MAL seasonal listings plus a suggestion calculator
that is aware of the user's list.

## Scope & file map

| Path | Role |
|---|---|
| `api/MetaAnime.Presentation/Controllers/SeasonalController.cs:45` | `GET /api/v1/seasonal/suggestions` |
| `api/MetaAnime.Application/Services/AnimeMediatorService.cs:1253` | `GetSeasonalSuggestionsAsync` (limit, list awareness) |
| `api/MetaAnime.Application/Utilities/SeasonalSuggestionCalculator.cs:1` | Pure ranking (`SuggestionOptions(Limit:)`) |
| `api/MetaAnime.Infrastructure.MyAnimeList/Services/MalAnimeSourceService.cs:1` | Seasonal fetch from MAL |
| `ui/meta-anime-ui/src/app/seasonal/seasonal.component.ts:1` | Page: season picker, grid, suggestion strip |
| `ui/meta-anime-ui/src/app/models/anime.models.ts:276` | `SeasonalAnimeItem` (card contract) |

## Data flow

```
season picker ──GET /seasonal?year=&season=──→ MAL seasonal list ──→ SeasonalAnimeItem[]
                                                  │
                    MAL user list (inMal/score) ──┤
                                                  ▼
                     SeasonalSuggestionCalculator.Compute(items, options)
                                  → ranked shortlist (limit)
```

## Contracts & signals

- `SeasonalAnimeItem` is the shared card DTO: `malId: string`, `title`, `coverImageUrl?`, `malScore`
  (number, not optional), `startDate?`, `mediaType?`, `numEpisodes?`, `inMal/inPlex/inSonarr`,
  `malUrl?/plexUrl?/sonarrUrl?`.
- Suggestions are computed server-side; the UI never re-ranks.
- MAL status writes from this page reuse `PUT /api/v1/mal/list/{animeId}`.

## Edge cases & do-not-touch

- **≤ 640 px is one column of horizontal cards**, not a two-column deck; the layout collapsing to
  `minmax(0,1fr)` with the poster fixed (~94 px) is the accepted fix for "unusable on mobile".
- `malScore` is non-nullable in the DTO — a missing score arrives as `0`, so the UI must hide the badge
  rather than render "0.0".
- The page shares `app-anime-card`; a suggestion strip that invents its own card is a regression.
- The page depends on the MAL token: an expired token surfaces as an auth error, not an empty grid.
