using MetaAnime.Core.Logging;
using Xunit;

namespace MetaAnime.UnitTests.Services;

public class LogExportFormatterTests
{
    private static LogEntry Entry(
        string level, string category, string message, string? exception = null, int minutesAgo = 0) =>
        new(DateTimeOffset.UtcNow.AddMinutes(-minutesAgo), level, category, message, exception);

    [Fact]
    public void Build_IncludesTimestampLevelCategoryMessageAndException()
    {
        var at = new DateTimeOffset(2026, 11, 30, 21, 15, 31, TimeSpan.Zero);
        var text = LogExportFormatter.Build(
            [Entry("Error", "AnimeSyncJob", "Failed to match anime: boom", "System.Exception: boom\n   at Foo()")],
            level: "Error",
            search: "boom",
            exportedAt: at,
            capacity: 2000);

        Assert.Contains("MetaAnime — server log export", text);
        Assert.Contains("Exported:", text);
        Assert.Contains("Level:     Error", text);
        Assert.Contains("Search:    boom", text);
        Assert.Contains("1 of 2000", text);
        Assert.Contains("[ERR] [AnimeSyncJob] Failed to match anime: boom", text);
        Assert.Contains("    System.Exception: boom", text);
        Assert.Contains("    at Foo()", text);
        Assert.Contains("------------------------------------------------------------", text);
    }

    [Fact]
    public void Build_UsesShortLevelCodes()
    {
        Assert.Equal("INF", LogExportFormatter.ShortLevel("Information"));
        Assert.Equal("WRN", LogExportFormatter.ShortLevel("Warning"));
        Assert.Equal("ERR", LogExportFormatter.ShortLevel("Error"));
        Assert.Equal("CRT", LogExportFormatter.ShortLevel("Critical"));
        Assert.Equal("DBG", LogExportFormatter.ShortLevel("Debug"));
    }

    [Fact]
    public void Build_HandlesEmptySnapshotsWithoutTrailingGarbage()
    {
        var text = LogExportFormatter.Build([], null, null, DateTimeOffset.UtcNow, 2000);

        Assert.Contains("Level:     all", text);
        Assert.Contains("Search:    (none)", text);
        Assert.Contains("(no log entries matched the current filters)", text);
    }

    [Fact]
    public void FileName_MatchesTheRequiredPattern()
    {
        var name = LogExportFormatter.FileName(new DateTimeOffset(2026, 11, 30, 21, 15, 31, TimeSpan.Zero));
        Assert.Equal("meta-anime-logs-20261130-211531.txt", name);
    }
}

public class LogSuppressionTests
{
    [Theory]
    [InlineData("Microsoft.EntityFrameworkCore.Database.Command", "Information")]
    [InlineData("Microsoft.EntityFrameworkCore.Query", "Debug")]
    [InlineData("LinqToDB.Data", "Information")]
    [InlineData("Npgsql.Command", "Warning")]
    public void IsSuppressed_HidesDataAccessNoise(string category, string level)
    {
        Assert.True(LogSuppression.IsSuppressed(category, level));
    }

    [Theory]
    [InlineData("Microsoft.EntityFrameworkCore.Database.Command", "Error")]
    [InlineData("Npgsql", "Critical")]
    [InlineData("MetaAnime.Application.Services.AnimeMatchingService", "Information")]
    [InlineData("MetaAnime.Application.BackgroundJobs.AnimeSyncJob", "Warning")]
    public void IsSuppressed_KeepsApplicationLogsAndRealFailures(string category, string level)
    {
        Assert.False(LogSuppression.IsSuppressed(category, level));
    }
}

public class InMemoryLogStoreTests
{
    [Fact]
    public void Snapshot_ReturnsNewestFirstAndRespectsFilters()
    {
        var store = new InMemoryLogStore();
        store.Add(new LogEntry(DateTimeOffset.UtcNow.AddSeconds(-3), "Information", "A", "first", null));
        store.Add(new LogEntry(DateTimeOffset.UtcNow.AddSeconds(-2), "Warning", "B", "second", null));
        store.Add(new LogEntry(DateTimeOffset.UtcNow.AddSeconds(-1), "Error", "C", "third", null));

        Assert.Equal("third", store.Snapshot(10)[0].Message);

        var warnings = store.Snapshot(10, "Warning");
        Assert.Single(warnings);
        Assert.Equal("second", warnings[0].Message);

        Assert.Equal("third", store.Snapshot(10, "all", "third")[0].Message);
    }
}
