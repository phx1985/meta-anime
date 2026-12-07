using Mediator;
using MetaAnime.Application.Contracts;
using MetaAnime.Application.Interfaces;
using MetaAnime.Controllers;
using MetaAnime.Core.Interfaces.Services;
using MetaAnime.Core.Interfaces.Shared.Results;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using PresentationConstants = MetaAnime.Presentation.Constants;
using Xunit;

namespace MetaAnime.UnitTests.Controllers;

/// <summary>
/// Covers <c>GET /mal/scrobble-preview</c> and <c>POST /mal/scrobble-apply</c>: the batch cap,
/// the 200-on-partial-failure contract, and the fact that an apply goes through the paced mediator
/// method rather than a per-id loop in the controller.
/// </summary>
public class MalControllerScrobbleTests
{
    private static MalController Create(Mock<IAnimeMediatorService> anime) =>
        new(
            Mock.Of<IMediator>(),
            anime.Object,
            Mock.Of<IMalTokenService>(),
            NullLogger<MalController>.Instance)
        {
            ControllerContext = new ControllerContext { HttpContext = new DefaultHttpContext() },
        };

    [Fact]
    public async Task ScrobblePreview_ReturnsCandidates()
    {
        var anime = new Mock<IAnimeMediatorService>();
        var preview = new MalScrobblePreviewResponse(
        [
            new MalScrobbleCandidateResponse(21, Guid.NewGuid(), "Show", "https://cdn/21.jpg", 3, 7, 7, "watching"),
        ]);
        anime.Setup(s => s.GetMalScrobblePreviewAsync()).ReturnsAsync(Result.Success(preview));

        var response = await Create(anime).GetScrobblePreview();

        var ok = Assert.IsType<OkObjectResult>(response.Result);
        Assert.Same(preview, ok.Value);
    }

    [Fact]
    public async Task ScrobblePreview_ServiceFailure_IsNotOk()
    {
        var anime = new Mock<IAnimeMediatorService>();
        anime
            .Setup(s => s.GetMalScrobblePreviewAsync())
            .ReturnsAsync(Result.Failure<MalScrobblePreviewResponse>(
                new("Error.GetMalScrobblePreview", "cache unavailable")));

        var response = await Create(anime).GetScrobblePreview();

        var problem = Assert.IsType<ObjectResult>(response.Result);
        Assert.Equal(StatusCodes.Status500InternalServerError, problem.StatusCode);
    }

    [Fact]
    public async Task ScrobbleApply_MoreThan25Items_Returns400WithoutWriting()
    {
        var anime = new Mock<IAnimeMediatorService>();
        var items = Enumerable.Range(1, 26)
            .Select(id => new MalScrobbleApplyItem(id, 5, "watching"))
            .ToList();

        var response = await Create(anime).ApplyScrobbles(new MalScrobbleApplyRequest(items));

        var bad = Assert.IsType<BadRequestObjectResult>(response.Result);
        Assert.Equal(PresentationConstants.Messages.MalScrobbleBatchInvalid, bad.Value);
        anime.Verify(
            s => s.ApplyMalScrobblesAsync(It.IsAny<IReadOnlyList<MalScrobbleApplyItem>>(), It.IsAny<CancellationToken>()),
            Times.Never);
    }

    [Fact]
    public async Task ScrobbleApply_EmptyBatch_Returns400()
    {
        var anime = new Mock<IAnimeMediatorService>();

        var response = await Create(anime).ApplyScrobbles(new MalScrobbleApplyRequest([]));

        Assert.IsType<BadRequestObjectResult>(response.Result);
    }

    [Fact]
    public async Task ScrobbleApply_PartialFailure_StaysOkAndReportsBothLists()
    {
        var anime = new Mock<IAnimeMediatorService>();
        var applied = new MalScrobbleApplyResponse([21], [new MalScrobbleFailure(22, "Error.ApplyMalScrobbles")]);
        anime
            .Setup(s => s.ApplyMalScrobblesAsync(It.IsAny<IReadOnlyList<MalScrobbleApplyItem>>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(Result.Success(applied));

        var response = await Create(anime).ApplyScrobbles(new MalScrobbleApplyRequest(
        [
            new MalScrobbleApplyItem(21, 7, "watching"),
            new MalScrobbleApplyItem(22, 12, "completed"),
        ]));

        var ok = Assert.IsType<OkObjectResult>(response.Result);
        var body = Assert.IsType<MalScrobbleApplyResponse>(ok.Value);
        Assert.Equal([21], body.Succeeded);
        Assert.Single(body.Failed);
        Assert.Equal(22, body.Failed[0].MalId);
    }

    [Fact]
    public async Task ScrobbleApply_DelegatesTheWholeBatchInOneCall()
    {
        var anime = new Mock<IAnimeMediatorService>();
        anime
            .Setup(s => s.ApplyMalScrobblesAsync(It.IsAny<IReadOnlyList<MalScrobbleApplyItem>>(), It.IsAny<CancellationToken>()))
            .ReturnsAsync(Result.Success(new MalScrobbleApplyResponse([21, 22], [])));

        await Create(anime).ApplyScrobbles(new MalScrobbleApplyRequest(
        [
            new MalScrobbleApplyItem(21, 7, "watching"),
            new MalScrobbleApplyItem(22, 12, "completed"),
        ]));

        // Pacing lives in the mediator; the controller must not loop per id itself.
        anime.Verify(
            s => s.ApplyMalScrobblesAsync(
                It.Is<IReadOnlyList<MalScrobbleApplyItem>>(batch => batch.Count == 2),
                It.IsAny<CancellationToken>()),
            Times.Once);
        anime.Verify(
            s => s.UpdateMalListStatusAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string?>()),
            Times.Never);
    }
}
