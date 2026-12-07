namespace MetaAnime.Application.Contracts;

/// <summary>One row of <c>GET /api/v1/mal/scrobble-preview</c>.</summary>
/// <param name="MalId">MAL id the update would be written to.</param>
/// <param name="AnimeId">Local anime id, when the MAL entry is already in the library (drawer link).</param>
/// <param name="MalWatched">Episode count currently stored on MyAnimeList.</param>
/// <param name="PlexWatched">Distinct episodes Plex has a watch event for.</param>
/// <param name="SuggestedEpisodes">Value to write — Plex progress capped at the show's episode total.</param>
/// <param name="SuggestedStatus"><c>completed</c> once the cap reaches the episode total, else <c>watching</c>.</param>
public sealed record MalScrobbleCandidateResponse(
    int MalId,
    Guid? AnimeId,
    string Title,
    string? CoverImageUrl,
    int MalWatched,
    int PlexWatched,
    int SuggestedEpisodes,
    string SuggestedStatus);

/// <summary>Body of <c>GET /api/v1/mal/scrobble-preview</c>.</summary>
public sealed record MalScrobblePreviewResponse(
    IReadOnlyList<MalScrobbleCandidateResponse> Items);

/// <summary>One selected update in <c>POST /api/v1/mal/scrobble-apply</c>.</summary>
public sealed record MalScrobbleApplyItem(int MalId, int EpisodesWatched, string Status);

/// <summary>Body of <c>POST /api/v1/mal/scrobble-apply</c>.</summary>
public sealed record MalScrobbleApplyRequest(IReadOnlyList<MalScrobbleApplyItem> Items);

/// <summary>Per-id outcome of an apply batch.</summary>
public sealed record MalScrobbleApplyResponse(
    IReadOnlyList<int> Succeeded,
    IReadOnlyList<MalScrobbleFailure> Failed);

/// <summary>Why one id of the batch was not written.</summary>
public sealed record MalScrobbleFailure(int MalId, string Error);
