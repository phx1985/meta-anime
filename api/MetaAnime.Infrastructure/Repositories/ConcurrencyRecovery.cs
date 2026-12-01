using Microsoft.EntityFrameworkCore;

namespace MetaAnime.Infrastructure.Repositories;

/// <summary>
/// Turns a batch <see cref="DbUpdateConcurrencyException"/> into a list of rows that no longer
/// exist, instead of letting one stale row abort a whole sync.
///
/// Two writers can touch the same anime/cache rows (a manual sync overlapping the scheduled one,
/// or a merge that deleted a row another job had already loaded). EF then reports "expected to
/// affect 1 row(s), but actually affected 0 row(s)". Reloading each conflicted entry tells us
/// which ones are genuinely gone (<see cref="EntityState.Detached"/> after the reload) so the
/// caller can re-insert those and keep the rest.
/// </summary>
internal static class ConcurrencyRecovery
{
    /// <summary>
    /// Reloads every entity involved in <paramref name="exception"/> and returns the ids of the
    /// rows that no longer exist. Survivors keep their database values (the pending changes are
    /// discarded by the reload) so the next sync cycle can re-apply them idempotently.
    /// </summary>
    public static async Task<List<Guid>> ReloadAndDetachAsync(
        DbUpdateConcurrencyException exception,
        CancellationToken cancellationToken = default)
    {
        var missing = new List<Guid>();

        foreach (var entry in exception.Entries)
        {
            var id = entry.Entity switch
            {
                Domain.Entities.Anime anime => anime.Id,
                Domain.Entities.CacheEntry cacheEntry => cacheEntry.Id,
                _ => Guid.Empty,
            };

            try
            {
                await entry.ReloadAsync(cancellationToken);
            }
            catch
            {
                // A row deleted between the failed save and this reload — treat it as missing.
                entry.State = EntityState.Detached;
            }

            // EF detaches the entity when the row it points at is gone.
            if (entry.State is EntityState.Detached && id != Guid.Empty) missing.Add(id);
            else if (entry.State is EntityState.Deleted && id != Guid.Empty) missing.Add(id);
        }

        return missing;
    }
}
