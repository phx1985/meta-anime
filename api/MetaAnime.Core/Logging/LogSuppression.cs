namespace MetaAnime.Core.Logging;

/// <summary>
/// Second gate in front of <see cref="InMemoryLogStore"/>: even though <c>appsettings.json</c>
/// already raises EF Core / linq2db / Npgsql to Warning, the in-UI feed is what a human reads, so
/// their routine chatter stays out of it entirely. Anything at Error or above still gets through —
/// a real database failure is exactly what the feed is for.
///
/// Levels are compared by name so Core stays free of a logging-abstractions dependency.
/// </summary>
public static class LogSuppression
{
    private static readonly string[] SuppressedPrefixes =
    [
        "Microsoft.EntityFrameworkCore",
        "LinqToDB",
        "Npgsql",
    ];

    private static readonly HashSet<string> ErrorOrWorse =
        new(StringComparer.OrdinalIgnoreCase) { "Error", "Critical" };

    /// <summary>True when the category/level pair is framework SQL noise rather than app output.</summary>
    public static bool IsSuppressed(string category, string level)
    {
        if (ErrorOrWorse.Contains(level)) return false;

        foreach (var prefix in SuppressedPrefixes)
        {
            if (category.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return true;
        }

        return false;
    }
}
