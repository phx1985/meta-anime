# 06 — Kometa mapping & cross-links

The identity layer: Kometa's anime mapping table is what turns a TVDB/IMDB/TMDB/MAL id into an AniDB id,
and that AniDB id is what makes "this Plex show is this anime" true.

## Scope & file map

| Path | Role |
|---|---|
| `api/MetaAnime.Infrastructure.Kometa/Services/KometaAnimeJsonService.cs:1` | Fetch/parse the Kometa anime JSON |
| `api/MetaAnime.Application/Services/KometaAnimeMappingService.cs:1` | Cached mapping rows (`GetAllAsync`) |
| `api/MetaAnime.Application/Services/AnimeMatchingService.cs:1` | Builds the `(platform, platformId)` index, borrows AniDbIds |
| `api/MetaAnime.Application/Services/CrossLinkService.cs:1` | Manual anime ↔ AniDB links (user overrides) |
| `api/MetaAnime.Infrastructure/Repositories/KometaAnimeMappingRepository.cs:1` | Persistence of the mapping table |
| `api/MetaAnime.Domain/Entities/` | `KometaAnimeMapping`, `CrossLink`(manual) entities |

## Data flow

```
Kometa JSON ──KometaAnimeJsonService──→ KometaAnimeMapping rows (cached, refreshed on demand)
                                              │
       Anime.ExternalAnimeIdentifiers ────────┼──→ (Tvdb|Imdb|Tmdb|Mal, id) index
                                              ▼
                          AnimeMapping(AnimeId, AniDbId)  ← manual CrossLink overrides
```

## Contracts & signals

- Platforms are ordered by trust: **TVDB > IMDB > TMDB**; a miss on one falls through to the next,
  but only when the higher one produced no Kometa rows at all.
- MAL-sourced anime resolve directly via `(Mal, SourceId)`.
- `KometaAnimePlatform` distinguishes `TmdbShow` from movie ids — do not collapse them.
- Fuzzy matching only *borrows* an AniDbId from a row that already resolved through Kometa; it never
  invents one.

## Edge cases & do-not-touch

- The mapping table is the criterion for "is this an anime" in the activity feed and in Plex filtering
  (`AnimeMapping` present = anime). Tags, section membership and provider categories are **not**.
- Re-matching must be idempotent: `AnimeMappingRepository.MergeAsync` deletes pairs that disappeared and
  inserts the new ones; it must not renumber existing rows (FKs point at `Anime.Id`, not the mapping id).
- One malformed Kometa row must fail that row only — never the whole index build.
- Manual cross-links win over Kometa; deletion of a cross-link must fall back to the Kometa resolution,
  not to "unmatched".
