using System.Text;
using MetaAnime.Core.Logging;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace MetaAnime.Presentation.Controllers;

/// <summary>Recent in-process log lines, for the Settings → Sync "server logs" panel.</summary>
[ApiController]
[Route("api/v1/logs")]
[Authorize]
public sealed class LogsController(InMemoryLogStore store) : ControllerBase
{
    public sealed record LogsResponse(IReadOnlyList<LogEntry> Items, int Capacity);

    [HttpGet]
    public ActionResult<LogsResponse> Get(
        [FromQuery] int take = 200,
        [FromQuery] string? level = null,
        [FromQuery] string? search = null) =>
        Ok(new LogsResponse(store.Snapshot(take, level, search), InMemoryLogStore.Capacity));

    /// <summary>
    /// Downloads the currently filtered log lines as a plain-text bundle. Server-side on purpose:
    /// the panel only holds one page (300 lines), so a client-side blob would silently truncate
    /// the export.
    /// </summary>
    [HttpGet("export")]
    public IActionResult Export(
        [FromQuery] int take = 1000,
        [FromQuery] string? level = null,
        [FromQuery] string? search = null)
    {
        var entries = store.Snapshot(take, level, search);
        var now = DateTimeOffset.Now;
        var text = LogExportFormatter.Build(entries, level, search, now, InMemoryLogStore.Capacity);

        return File(
            Encoding.UTF8.GetBytes(text),
            "text/plain; charset=utf-8",
            LogExportFormatter.FileName(now));
    }

    [HttpDelete]
    public IActionResult Clear()
    {
        store.Clear();
        return NoContent();
    }
}
