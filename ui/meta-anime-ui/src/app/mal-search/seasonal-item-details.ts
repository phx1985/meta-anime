import { AnimeDetailsResponse, MalAnimeInfo, PlexAnimeInfo, SeasonalAnimeItem, SonarrAnimeInfo } from '../models/anime.models';

/**
 * Maps a `SeasonalAnimeItem` (the shape returned by MAL search / seasonal listings) onto the
 * `AnimeDetailsResponse` payload `app-anime-card` expects.
 *
 * Shared by the single MAL search and the multi-search deck so both render the exact same card.
 */
export function toAnimeDetails(item: SeasonalAnimeItem): AnimeDetailsResponse {
  const malAnime: MalAnimeInfo = {
    title: item.title,
    id: item.inMal ? item.malId : undefined,
    url: item.malUrl,
    viewState: item.malViewState,
    synopsis: item.synopsis,
    genres: item.genres,
    coverImageUrl: item.coverImageUrl,
    startDate: item.startDate,
    status: item.status,
    mediaType: item.mediaType,
    rating: { myScore: 0, malMean: item.malScore ?? 0 },
  };

  const sonarrAnimes: SonarrAnimeInfo[] = item.inSonarr
    ? [{ title: item.title, url: item.sonarrUrl, exists: true }]
    : [];

  const plexAnimes: PlexAnimeInfo[] = item.inPlex
    ? [{ title: item.title, url: item.plexUrl }]
    : [];

  return {
    aniDbId: item.aniDbId ?? item.malId,
    title: item.title,
    description: item.synopsis,
    malAnimes: [malAnime],
    sonarrAnimes: sonarrAnimes.length > 0 ? sonarrAnimes : undefined,
    plexAnimes: plexAnimes.length > 0 ? plexAnimes : undefined,
  };
}
