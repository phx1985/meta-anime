using System.Text;

namespace MetaAnime.Core.Logging;

/// <summary>
/// Renders captured log lines as the plain-text diagnostic bundle the Logs page downloads.
///
/// Kept in Core (no ASP.NET dependency) so the format is unit-testable and the controller only
/// has to turn the string into a file.
/// </summary>
public static class LogExportFormatter
{
    /// <summary>Severity shown in the exported line, e.g. <c>ERR</c>.</summary>
    public static string ShortLevel(string level) => level switch
    {
        "Trace" => "TRC",
        "Debug" => "DBG",
        "Information" => "INF",
        "Warning" => "WRN",
        "Error" => "ERR",
        "Critical" => "CRT",
        _ => level.Length >= 3 ? level[..3].ToUpperInvariant() : level.ToUpperInvariant(),
    };

    /// <summary>
    /// Builds the export text: a header stating the export time and the active filters, then one
    /// block per entry (timestamp, short level, category, message, indented exception).
    /// </summary>
    /// <param name="entries">Newest-first snapshot, as returned by the store.</param>
    /// <param name="level">Level filter applied to the snapshot ("all" when unfiltered).</param>
    /// <param name="search">Free-text filter applied to the snapshot, if any.</param>
    /// <param name="exportedAt">Timestamp written into the header.</param>
    /// <param name="capacity">Ring-buffer capacity, shown so a full buffer is obvious.</param>
    public static string Build(
        IReadOnlyList<LogEntry> entries,
        string? level,
        string? search,
        DateTimeOffset exportedAt,
        int capacity)
    {
        var sb = new StringBuilder();
        var separator = new string('-', 60);

        sb.AppendLine("MetaAnime — server log export");
        sb.Append("Exported:  ").AppendLine(exportedAt.ToString("yyyy-MM-dd HH:mm:ss zzz"));
        sb.Append("Level:     ").AppendLine(Normalize(level));
        sb.Append("Search:    ").AppendLine(string.IsNullOrWhiteSpace(search) ? "(none)" : search.Trim());
        sb.Append("Entries:   ").Append(entries.Count).Append(" of ").Append(capacity)
          .AppendLine(" buffered (newest first)");
        sb.AppendLine(separator);
        sb.AppendLine();

        if (entries.Count == 0)
        {
            sb.AppendLine("(no log entries matched the current filters)");
            return sb.ToString();
        }

        foreach (var entry in entries)
        {
            sb.Append('[')
              .Append(entry.Timestamp.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss"))
              .Append("] [")
              .Append(ShortLevel(entry.Level))
              .Append("] [")
              .Append(entry.Category)
              .Append("] ")
              .AppendLine(entry.Message);

            if (!string.IsNullOrWhiteSpace(entry.Exception))
            {
                foreach (var line in entry.Exception.Replace("\r\n", "\n").Split('\n'))
                    sb.Append("    ").AppendLine(line);
            }

            sb.AppendLine(separator);
        }

        return sb.ToString();
    }

    /// <summary>Filename as required by the Logs page download button.</summary>
    public static string FileName(DateTimeOffset at) => $"meta-anime-logs-{at:yyyyMMdd-HHmmss}.txt";

    private static string Normalize(string? level) =>
        string.IsNullOrWhiteSpace(level) || level.Equals("all", StringComparison.OrdinalIgnoreCase)
            ? "all"
            : level;
}
