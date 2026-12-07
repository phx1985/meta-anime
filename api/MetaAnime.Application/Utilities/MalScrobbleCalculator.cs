using System.Text.Json;

namespace MetaAnime.Application.Utilities;

/// <summary>
/// Pure diff between "what Plex says I watched" and "what MyAnimeList has recorded".
///
/// Plex is the only real episode signal in the app: <c>PlexWatchHistoryPoller</c> records one
/// <c>EpisodeWatched</c> activity row per scrobble, already resolved to a MAL id through Kometa.
/// This calculator turns those rows into per-anime distinct-episode counts, compares them with the
/// user's cached MAL <c>num_episodes_watched</c>, and emits only the entries that are genuinely
/// behind — the preview list the user reviews before anything is written to MAL.
///
/// No repositories, no clock, no I/O: everything is passed in, so the whole rule set is unit-testable.
/// </summary>
public static class MalScrobbleCalculator
{
    public const string StatusWatching = "watching";
    public const string StatusCompleted = "completed";

    /// <summary>One Plex history row, reduced to what episode identity needs.</summary>
    public sealed record PlexWatchEvent(int? MalId, string? MetadataJson, string? ExternalEventKey);

    /// <summary>One anime as the cached MAL list payload describes it.</summary>
    public sealed record MalListEntry(
        int MalId,
        string Title,
        string? CoverImageUrl,
        int WatchedEpisodes,
        string? Status,
        int TotalEpisodes);

    /// <summary>A pending update: Plex is ahead, MAL has not caught up yet.</summary>
    public sealed record ScrobbleCandidate(
        int MalId,
        Guid? AnimeId,
        string Title,
        string? CoverImageUrl,
        int MalWatched,
        int PlexWatched,
        int SuggestedEpisodes,
        string SuggestedStatus);

    /// <summary>
    /// Distinct watched episodes per MAL id. A rewatch (the same episode played twice) must not
    /// inflate progress, so rows are keyed by season/episode from the event metadata; rows without
    /// metadata fall back to their provider event key, then to their own index.
    /// </summary>
    public static IReadOnlyDictionary<int, int> CountPlexWatched(IEnumerable<PlexWatchEvent> events)
    {
        var byMalId = new Dictionary<int, HashSet<string>>();
        var index = 0;

        foreach (var watch in events)
        {
            index++;
            if (watch.MalId is not { } malId || malId <= 0) continue;

            if (!byMalId.TryGetValue(malId, out var episodes))
                byMalId[malId] = episodes = new HashSet<string>(StringComparer.Ordinal);

            episodes.Add(EpisodeKey(watch, index));
        }

        return byMalId.ToDictionary(pair => pair.Key, pair => pair.Value.Count);
    }

    /// <summary>
    /// Emits one candidate per anime where Plex progress is strictly ahead of MAL. Entries that
    /// are equal or behind are left out, and an unknown Plex id (no MAL snapshot) can never
    /// produce a row — that is the "unmapped item" exclusion.
    /// </summary>
    public static IReadOnlyList<ScrobbleCandidate> Compute(
        IEnumerable<MalListEntry> malList,
        IReadOnlyDictionary<int, int> plexWatched,
        IReadOnlyDictionary<int, Guid>? animeIdsByMalId = null)
    {
        var candidates = new List<ScrobbleCandidate>();

        foreach (var entry in malList)
        {
            if (entry.MalId <= 0) continue;
            if (!plexWatched.TryGetValue(entry.MalId, out var plexWatchedEpisodes)) continue;

            // An unknown episode total (0 on MAL) cannot cap anything; a known one caps at the show.
            var target = entry.TotalEpisodes > 0
                ? Math.Min(plexWatchedEpisodes, entry.TotalEpisodes)
                : plexWatchedEpisodes;

            if (target <= entry.WatchedEpisodes) continue;

            var suggestedStatus = entry.TotalEpisodes > 0 && target >= entry.TotalEpisodes
                ? StatusCompleted
                : StatusWatching;

            Guid? animeId = animeIdsByMalId is not null && animeIdsByMalId.TryGetValue(entry.MalId, out var id)
                ? id
                : null;

            candidates.Add(new ScrobbleCandidate(
                entry.MalId,
                animeId,
                entry.Title,
                entry.CoverImageUrl,
                entry.WatchedEpisodes,
                plexWatchedEpisodes,
                target,
                suggestedStatus));
        }

        // Biggest backlog first — that is what the user is most likely to want to apply.
        return candidates
            .OrderByDescending(c => c.SuggestedEpisodes - c.MalWatched)
            .ThenBy(c => c.Title, StringComparer.OrdinalIgnoreCase)
            .ToList();
    }

    /// <summary>
    /// Stable identity for one watched episode. Metadata is written by the Plex poller; anything
    /// unreadable degrades to the provider event key instead of throwing.
    /// </summary>
    private static string EpisodeKey(PlexWatchEvent watch, int index)
    {
        if (!string.IsNullOrWhiteSpace(watch.MetadataJson))
        {
            try
            {
                using var document = JsonDocument.Parse(watch.MetadataJson);
                var root = document.RootElement;
                if (root.ValueKind == JsonValueKind.Object
                    && TryReadInt(root, "season", "Season", out var season)
                    && TryReadInt(root, "episode", "Episode", out var episode))
                {
                    return $"s{season}e{episode}";
                }
            }
            catch (JsonException)
            {
                // Malformed blob — fall through to the provider key.
            }
        }

        return string.IsNullOrWhiteSpace(watch.ExternalEventKey)
            ? $"row-{index}"
            : watch.ExternalEventKey!;
    }

    private static bool TryReadInt(JsonElement root, string lower, string pascal, out int value)
    {
        value = 0;
        var element = root.TryGetProperty(lower, out var found) ? found
            : root.TryGetProperty(pascal, out found) ? found
            : default;

        return element.ValueKind == JsonValueKind.Number && element.TryGetInt32(out value);
    }
}
