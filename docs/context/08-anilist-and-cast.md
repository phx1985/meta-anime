# 08 — AniList, cast & Seiyuu Nexus

AniList supplies cast/voice-actor data; the "Seiyuu Nexus" graph strings franchises together through
shared performers.

## Scope & file map

| Path | Role |
|---|---|
| `api/MetaAnime.Application/Services/AniList/AniListHttpPipeline.cs:1` | HTTP pipeline (retry, headers) |
| `api/MetaAnime.Application/Services/AniList/AniListQueries.cs:1` | GraphQL query documents |
| `api/MetaAnime.Application/Services/AniList/AniListPacingGate.cs:1` | Client-side pacing (rate limits) |
| `api/MetaAnime.Application/Services/AniList/AniListCastNegativeCache.cs:1` | Negative cache — "no cast" answers |
| `api/MetaAnime.Application/Services/AniList/AniListOriginService.cs:1` | `countryOfOrigin` handling |
| `api/MetaAnime.Application/Services/AniListCastService.cs:1` | Cast for an anime |
| `api/MetaAnime.Application/Services/AniListPersonService.cs:1` | Person/voice-actor profile |
| `api/MetaAnime.Application/Services/SeiyuuNexusGraphBuilder.cs:1` | Graph assembly (BFS, node cap) |
| `api/MetaAnime.Infrastructure/Repositories/AnimeCastRepository.cs:1` | Cast persistence |
| `api/MetaAnime.Infrastructure/Repositories/VoiceActorRepository.cs:1` | Voice-actor persistence |
| `ui/meta-anime-ui/src/app/seiyuu-nexus/` | Graph overlay |
| `ui/meta-anime-ui/src/app/anime-detail-panel/` | Cast tab / entry point |

## Data flow

```
anime ──AniListCastService.GetCast──→ AniList GraphQL (paced, negative cache)
            │                              │
            ├──→ AnimeCast rows            └──→ VoiceActor rows
            ▼
SeiyuuNexusGraphBuilder ──BFS (node cap, cycle-safe)──→ graph DTO ──→ seiyuu-nexus overlay
```

## Contracts & signals

- Every AniList call goes through `AniListPacingGate`; bypassing it trips the provider rate limit.
- A "no cast available" answer is cached negatively — do not re-query per render.
- `countryOfOrigin` is AniList's own field and does **not** map 1:1 to MAL's `countryOfOrigin`/demographics.
- Cast/person endpoints are read-through: DB first, provider on miss, then persist.

## Edge cases & do-not-touch

- Graph traversal is capped (hard node limit) and cycle-safe; removing the cap hangs the API.
- A missing voice actor photo is a UI state, not an error.
- AniList ids are not MAL ids and not AniDB ids — never use one where another is expected, and never
  write an AniList id into `Anime.SourceId`.
- Negative cache entries must expire; a permanent negative entry hides cast forever for a fixed title.
