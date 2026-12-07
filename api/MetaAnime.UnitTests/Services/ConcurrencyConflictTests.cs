using FluentAssertions;
using MetaAnime.Application;
using MetaAnime.Application.BackgroundJobs;
using MetaAnime.Application.Services;
using MetaAnime.Application.Interfaces;
using MetaAnime.Application.Utilities;
using MetaAnime.Core.Interfaces.Repositories;
using MetaAnime.Core.Interfaces.Services;
using MetaAnime.Core.Interfaces.Shared.Results;
using MetaAnime.Core.Models;
using AnimeEntity = MetaAnime.Domain.Entities.Anime;
using AnimeMappingEntity = MetaAnime.Domain.Entities.AnimeMapping;
using PropertyBagEntity = MetaAnime.Domain.Entities.PropertyBag;
using MetaAnime.Domain.Enums;
using MetaAnime.Infrastructure.MyAnimeList.Models;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;

namespace MetaAnime.UnitTests.Services;

/// <summary>
/// Pins the "concurrency conflict is a recoverable, coded failure" contract: the service layer
/// tags the Result with <see cref="Constants.Errors.ConcurrencyConflict"/>, and the sync job
/// branches on that code (never on message text) while still reaching <c>EndSync</c>.
/// </summary>
public class ConcurrencyConflictTests
{
    // ── Service layer: exception → error code ─────────────────────────────────

    [Fact]
    public async Task MappingService_MergeAsync_TagsConcurrencyFailuresWithDedicatedCode()
    {
        var repository = new Mock<IAnimeMappingRepository>();
        repository
            .Setup(r => r.MergeAsync(It.IsAny<IEnumerable<AnimeMappingEntity>>()))
            .ThrowsAsync(new DbUpdateConcurrencyException());

        var service = new AnimeMappingService(repository.Object);

        var result = await service.MergeAsync([]);

        result.IsFailure.Should().BeTrue();
        result.Error.Code.Should().Be(Constants.Errors.ConcurrencyConflict);
        result.Error.Message.Should().Contain("expected to affect 1 row(s)");
    }

    [Fact]
    public async Task MappingService_MergeAsync_KeepsItsOwnCodeForOrdinaryFailures()
    {
        var repository = new Mock<IAnimeMappingRepository>();
        repository
            .Setup(r => r.MergeAsync(It.IsAny<IEnumerable<AnimeMappingEntity>>()))
            .ThrowsAsync(new InvalidOperationException("connection reset"));

        var service = new AnimeMappingService(repository.Object);

        var result = await service.MergeAsync([]);

        result.IsFailure.Should().BeTrue();
        result.Error.Code.Should().Be(Constants.Errors.MergeAsync);
    }

    [Fact]
    public async Task RefreshData_TagsConcurrencyFailuresWithDedicatedCode()
    {
        var animeRepository = new Mock<IAnimeRepository>();
        animeRepository
            .Setup(r => r.MergeBySourceAsync(It.IsAny<AnimeSource>(), It.IsAny<IEnumerable<AnimeEntity>>()))
            .ThrowsAsync(new DbUpdateConcurrencyException());

        var propertyBag = new Mock<IPropertyBagRepository>();
        propertyBag.Setup(p => p.GetByKeyAsync(It.IsAny<string>())).ReturnsAsync((PropertyBagEntity?)null);

        var scopeFactory = new Mock<IServiceScopeFactory>();
        var mal = new Mock<IMalAnimeSourceService<MalAnime>>();
        mal.Setup(m => m.GetAllAsync())
            .ReturnsAsync(Result.Success<IList<MalAnime>>([]));

        var provider = new Mock<IServiceProvider>();
        provider
            .Setup(p => p.GetService(typeof(IMalAnimeSourceService<MalAnime>)))
            .Returns(mal.Object);
        var scope = new Mock<IServiceScope>();
        scope.Setup(s => s.ServiceProvider).Returns(provider.Object);
        scopeFactory.Setup(f => f.CreateScope()).Returns(scope.Object);

        var service = new AnimeService(
            animeRepository.Object,
            Mock.Of<ICacheEntryService>(),
            propertyBag.Object,
            scopeFactory.Object,
            NullLogger<AnimeService>.Instance);

        var result = await service.RefreshData();

        result.IsFailure.Should().BeTrue();
        result.Error.Code.Should().Be(Constants.Errors.ConcurrencyConflict);
    }

    // ── Job layer: coded failure → warning, not error; run still ends ─────────

    [Fact]
    public async Task SyncJob_ConcurrencyCodedFailure_LogsWarningAndNeverFailsTheRun()
    {
        var matching = new Mock<IAnimeMatchingService>();
        matching
            .Setup(m => m.MatchAsync(It.IsAny<bool>(), It.IsAny<ISyncProgressNotifier?>()))
            .ReturnsAsync(Result.Failure<MatchReport>(
                new Error(Constants.Errors.ConcurrencyConflict, "expected to affect 1 row(s)")));

        var logger = new RecordingLogger<AnimeSyncJob>();
        var notifier = new Mock<ISyncProgressNotifier>();
        var tracker = new InMemorySyncStateTracker();
        var job = BuildJob(matching.Object, notifier.Object, tracker, logger);

        await job.SyncAnimeMetadata();

        logger.Entries.Should().ContainSingle(e => e.Level == LogLevel.Warning);
        logger.Entries.Should().NotContain(e => e.Level == LogLevel.Error);
        // Containment: no failure broadcast, and the finally block still released the lock.
        notifier.Verify(n => n.NotifySyncFailedAsync(It.IsAny<string>()), Times.Never);
        tracker.IsFullSyncRunning.Should().BeFalse();
    }

    [Fact]
    public async Task SyncJob_OrdinaryFailure_StillLogsError()
    {
        var matching = new Mock<IAnimeMatchingService>();
        matching
            .Setup(m => m.MatchAsync(It.IsAny<bool>(), It.IsAny<ISyncProgressNotifier?>()))
            .ReturnsAsync(Result.Failure<MatchReport>(
                new Error(Constants.Errors.MergeAsync, "expected to affect 1 row(s)")));

        var logger = new RecordingLogger<AnimeSyncJob>();
        var job = BuildJob(
            matching.Object,
            Mock.Of<ISyncProgressNotifier>(),
            new InMemorySyncStateTracker(),
            logger);

        await job.SyncAnimeMetadata();

        // The message still mentions a row-count mismatch — only the code decides the severity.
        logger.Entries.Should().ContainSingle(e => e.Level == LogLevel.Error);
        logger.Entries.Should().NotContain(e => e.Level == LogLevel.Warning);
    }

    [Fact]
    public void Classifier_RecognisesWrappedConcurrencyExceptions()
    {
        var direct = new DbUpdateConcurrencyException();
        var wrapped = new InvalidOperationException("outer", new DbUpdateConcurrencyException());

        ConcurrencyConflicts.IsConcurrencyConflict(direct).Should().BeTrue();
        ConcurrencyConflicts.IsConcurrencyConflict(wrapped).Should().BeTrue();
        ConcurrencyConflicts.IsConcurrencyConflict(new InvalidOperationException()).Should().BeFalse();
        ConcurrencyConflicts.CodeFor(wrapped, Constants.Errors.RefreshData)
            .Should().Be(Constants.Errors.ConcurrencyConflict);
        ConcurrencyConflicts.CodeFor(new InvalidOperationException(), Constants.Errors.RefreshData)
            .Should().Be(Constants.Errors.RefreshData);
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private static AnimeSyncJob BuildJob(
        IAnimeMatchingService matching,
        ISyncProgressNotifier notifier,
        InMemorySyncStateTracker tracker,
        ILogger<AnimeSyncJob> logger) =>
        new(
            matching,
            Mock.Of<IAnimeMediatorService>(),
            Mock.Of<ICacheEntryRepository>(),
            notifier,
            tracker,
            new ActivityLogService(
                Mock.Of<IActivityLogRepository>(),
                Mock.Of<IPropertyBagRepository>(),
                Mock.Of<ICacheEntryRepository>(),
                Mock.Of<IAnimeMappingRepository>(),
                Mock.Of<ISonarrHistoryEventRepository>(),
                NullLogger<ActivityLogService>.Instance),
            Mock.Of<Hangfire.IBackgroundJobClient>(),
            logger);

    /// <summary>
    /// Named exactly like EF's exception: the Application layer has no EF reference by design, so
    /// the classifier matches on the type name and this stand-in exercises that path.
    /// </summary>
    private sealed class DbUpdateConcurrencyException : Exception
    {
        public DbUpdateConcurrencyException()
            : base("The database operation was expected to affect 1 row(s), but actually affected 0 row(s).")
        {
        }

        public DbUpdateConcurrencyException(string message, Exception inner)
            : base(message, inner)
        {
        }
    }

    private sealed record LogEntry(LogLevel Level, string Message);

    private sealed class RecordingLogger<T> : ILogger<T>
    {
        public List<LogEntry> Entries { get; } = [];

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter) =>
            Entries.Add(new LogEntry(logLevel, formatter(state, exception)));
    }
}