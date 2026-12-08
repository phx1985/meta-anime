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

            // Detached or still Deleted after the reload ⇒ the row is gone. It must be detached
            // in both cases: a pending DELETE that matched 0 rows can never succeed on a retry,
            // so leaving it tracked makes the retry SaveChanges fail with the same conflict
            // ("conflicted a second time") and the run ends in a conflict that never converges.
            // Child rows (ids we do not re-insert) are detached the same way — nothing is left
            // of them to repair, and re-inserting belongs to the parent.
            if (entry.State is EntityState.Detached or EntityState.Deleted)
            {
                entry.State = EntityState.Detached;
                if (id != Guid.Empty) missing.Add(id);
            }
        }

        return missing;
    }
}
