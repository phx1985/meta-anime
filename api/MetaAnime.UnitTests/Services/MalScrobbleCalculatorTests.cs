using FluentAssertions;
using MetaAnime.Application.Utilities;
using Xunit;

namespace MetaAnime.UnitTests.Services;

/// <summary>
/// Pins the Plex→MAL diff rules: only a genuine backlog is surfaced, the suggestion is capped at
/// the show's episode total, and nothing malformed can throw its way into the preview.
/// </summary>
public class MalScrobbleCalculatorTests
{
    private static MalScrobbleCalculator.MalListEntry Entry(
        int malId, int watched, int total, string? status = "watching", string title = "Show") =>
        new(malId, title, $"https://cdn/{malId}.jpg", watched, status, total);

    [Fact]
    public void Compute_EmitsCandidateWhenPlexIsAhead()
    {
        var malList = new[] { Entry(21, watched: 3, total: 24) };
        var plex = new Dictionary<int, int> { [21] = 7 };
        var animeIds = new Dictionary<int, Guid> { [21] = Guid.NewGuid() };

        var candidates = MalScrobbleCalculator.Compute(malList, plex, animeIds);

        candidates.Should().ContainSingle();
        var candidate = candidates[0];
        candidate.MalId.Should().Be(21);
        candidate.AnimeId.Should().Be(animeIds[21]);
        candidate.MalWatched.Should().Be(3);
        candidate.PlexWatched.Should().Be(7);
        candidate.SuggestedEpisodes.Should().Be(7);
        candidate.SuggestedStatus.Should().Be(MalScrobbleCalculator.StatusWatching);
    }

    [Theory]
    [InlineData(5, 5)]  // equal — nothing to write
    [InlineData(4, 5)]  // MAL already ahead (manual update)
    public void Compute_ExcludesEqualOrBehindProgress(int plexWatched, int malWatched)
    {
        var malList = new[] { Entry(31, malWatched, total: 12) };
        var plex = new Dictionary<int, int> { [31] = plexWatched };

        MalScrobbleCalculator.Compute(malList, plex).Should().BeEmpty();
    }

    [Fact]
    public void Compute_ExcludesPlexItemsThatAreNotOnTheMalList()
    {
        // The Plex side resolved a MAL id, but that entry is not part of the user's list snapshot —
        // an unmapped / foreign id must never become a row.
        var malList = new[] { Entry(41, watched: 1, total: 12) };
        var plex = new Dictionary<int, int> { [41] = 2, [999] = 8 };

        var candidates = MalScrobbleCalculator.Compute(malList, plex);

        candidates.Should().ContainSingle();
        candidates.Should().OnlyContain(c => c.MalId == 41);
    }

    [Fact]
    public void Compute_SuggestsCompletedAndCapsAtTheFinalEpisode()
    {
        // Plex saw more plays than the show has episodes (rewatches) — write the total, not 30.
        var malList = new[] { Entry(51, watched: 9, total: 12) };
        var plex = new Dictionary<int, int> { [51] = 30 };

        var candidate = MalScrobbleCalculator.Compute(malList, plex).Single();

        candidate.SuggestedEpisodes.Should().Be(12);
        candidate.SuggestedStatus.Should().Be(MalScrobbleCalculator.StatusCompleted);
    }

    [Fact]
    public void Compute_DoesNotCapWhenTheEpisodeTotalIsUnknown()
    {
        var malList = new[] { Entry(61, watched: 2, total: 0) };
        var plex = new Dictionary<int, int> { [61] = 9 };

        var candidate = MalScrobbleCalculator.Compute(malList, plex).Single();

        candidate.SuggestedEpisodes.Should().Be(9);
        candidate.SuggestedStatus.Should().Be(MalScrobbleCalculator.StatusWatching);
    }

    [Fact]
    public void Compute_OrdersTheBiggestBacklogFirst()
    {
        var malList = new[] { Entry(71, 0, 12, title: "Small"), Entry(72, 0, 50, title: "Big") };
        var plex = new Dictionary<int, int> { [71] = 2, [72] = 20 };

        var candidates = MalScrobbleCalculator.Compute(malList, plex);

        candidates.Select(c => c.Title).Should().ContainInOrder("Big", "Small");
    }

    [Fact]
    public void Compute_IgnoresCandidatesThatOnlyExistBeforeTheCap()
    {
        // Plex is ahead of MAL (20 > 12) but the anime is 12 episodes and MAL already holds 12:
        // capping collapses the diff, so there is nothing to write.
        var malList = new[] { Entry(81, watched: 12, total: 12) };
        var plex = new Dictionary<int, int> { [81] = 20 };

        MalScrobbleCalculator.Compute(malList, plex).Should().BeEmpty();
    }

    // ── Plex event aggregation ────────────────────────────────────────────────

    [Fact]
    public void CountPlexWatched_CountsDistinctEpisodesNotPlays()
    {
        var events = new[]
        {
            new MalScrobbleCalculator.PlexWatchEvent(21, """{"season":1,"episode":1}""", "plex-hist-a"),
            new MalScrobbleCalculator.PlexWatchEvent(21, """{"season":1,"episode":1}""", "plex-hist-b"), // rewatch
            new MalScrobbleCalculator.PlexWatchEvent(21, """{"season":1,"episode":2}""", "plex-hist-c"),
        };

        var counts = MalScrobbleCalculator.CountPlexWatched(events);

        counts[21].Should().Be(2);
    }

    [Fact]
    public void CountPlexWatched_DropsRowsWithoutAMalId()
    {
        var events = new[]
        {
            new MalScrobbleCalculator.PlexWatchEvent(null, """{"season":1,"episode":1}""", "plex-hist-a"),
            new MalScrobbleCalculator.PlexWatchEvent(0, """{"season":1,"episode":1}""", "plex-hist-b"),
            new MalScrobbleCalculator.PlexWatchEvent(21, """{"season":2,"episode":4}""", "plex-hist-c"),
        };

        var counts = MalScrobbleCalculator.CountPlexWatched(events);

        counts.Should().ContainSingle().Which.Key.Should().Be(21);
    }

    [Fact]
    public void CountPlexWatched_SurvivesMalformedMetadata()
    {
        var events = new[]
        {
            new MalScrobbleCalculator.PlexWatchEvent(21, "{not json", "plex-hist-a"),
            new MalScrobbleCalculator.PlexWatchEvent(21, null, "plex-hist-b"),
            new MalScrobbleCalculator.PlexWatchEvent(21, """{"season":"?","episode":null}""", "plex-hist-c"),
            new MalScrobbleCalculator.PlexWatchEvent(21, """{"season":1,"episode":3}""", null),
        };

        // Nothing may throw here: a malformed blob is a row, not an outage.
        var counts = MalScrobbleCalculator.CountPlexWatched(events);

        // The three unreadable rows keep distinct provider keys; the last one falls back to its index.
        counts[21].Should().Be(4);
    }

    [Fact]
    public void CountPlexWatched_EmptyInputYieldsNoCounts()
    {
        MalScrobbleCalculator.CountPlexWatched([]).Should().BeEmpty();
    }
}
