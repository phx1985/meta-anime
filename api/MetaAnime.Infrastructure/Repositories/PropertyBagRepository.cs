using MetaAnime.Core.Interfaces.Repositories;
using MetaAnime.Domain.Entities;
using Microsoft.EntityFrameworkCore;

namespace MetaAnime.Infrastructure.Repositories;

public sealed class PropertyBagRepository(MetaAnimeDbContext dbContext) : IPropertyBagRepository
{
    // EF DbContext is not thread-safe, and request handlers fan out concurrent tasks that
    // all read settings through this repository (e.g. AnimeMediatorService.Fetch*Async runs
    // one task per mapping and per provider). Without serialization those reads overlap on
    // the shared scoped context and EF throws "A second operation was started on this
    // context instance". One async lock per scoped instance keeps every access strictly
    // sequential — same safety profile as awaiting the calls one by one.
    private readonly SemaphoreSlim _lock = new(1, 1);

    public async Task<PropertyBag?> GetByKeyAsync(string key)
    {
        await _lock.WaitAsync();
        try
        {
            return await dbContext.PropertyBag.AsNoTracking().FirstOrDefaultAsync(p => p.Key == key);
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task<IEnumerable<PropertyBag>> GetAllAsync()
    {
        await _lock.WaitAsync();
        try
        {
            return await dbContext.PropertyBag.AsNoTracking().ToListAsync();
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task UpsertAsync(string key, string value)
    {
        await _lock.WaitAsync();
        try
        {
            var now = DateTime.UtcNow;

            // One atomic statement instead of load-then-save. Two writers racing the same key
            // (a sync stamping LastSyncDate while a settings save or the activity job touches
            // the bag) used to produce DbUpdateConcurrencyException: "expected to affect 1
            // row(s), but actually affected 0 row(s)" when the row vanished between the SELECT
            // and the UPDATE, or a duplicate-key insert when it appeared. ON CONFLICT makes the
            // loser converge on the winner's row instead of throwing.
            await dbContext.Database.ExecuteSqlInterpolatedAsync($"""
                INSERT INTO "PropertyBag" ("Key", "Value", "CreationDate", "UpdateDate")
                VALUES ({key}, {value}, {now}, {now})
                ON CONFLICT ("Key") DO UPDATE
                SET "Value" = EXCLUDED."Value", "UpdateDate" = EXCLUDED."UpdateDate"
                """);

            // The statement bypasses the change tracker: any PropertyBag entity still tracked
            // here holds pre-upsert values, and leaving it Modified would let a later
            // SaveChanges in this scoped context replay the very conflict we just avoided.
            foreach (var entry in dbContext.ChangeTracker.Entries<PropertyBag>().ToList())
                entry.State = EntityState.Detached;
        }
        finally
        {
            _lock.Release();
        }
    }

    public async Task DeleteAsync(string key)
    {
        await _lock.WaitAsync();
        try
        {
            await dbContext.PropertyBag.Where(p => p.Key == key).ExecuteDeleteAsync();
        }
        finally
        {
            _lock.Release();
        }
    }
}
