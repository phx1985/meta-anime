using MetaAnime.Application.Interfaces;
using MetaAnime.Controllers;
using MetaAnime.Core.Interfaces.Shared.Results;
using MetaAnime.Core.Interfaces.Services;
using Mediator;
using PresentationConstants = MetaAnime.Presentation.Constants;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Logging.Abstractions;
using Moq;
using Xunit;

namespace MetaAnime.UnitTests.Controllers;

/// <summary>
/// Covers <c>POST /api/v1/mal/bulk-add</c>: validation, dedupe, per-id partial failure and the
/// authorize attribute. The endpoint writes the user's real MAL list, so the contract matters.
/// </summary>
public class MalControllerBulkAddTests
{
    private static (MalController Controller, Mock<IAnimeMediatorService> Anime) Create(
        Func<string, Result>? perId = null)
    {
        var anime = new Mock<IAnimeMediatorService>();
        anime
            .Setup(service => service.UpdateMalListStatusAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string?>()))
            .ReturnsAsync((string id, string _, int _, int _, string? _) => perId?.Invoke(id) ?? Result.Success());

        var controller = new MalController(
            Mock.Of<IMediator>(),
            anime.Object,
            Mock.Of<IMalTokenService>(),
            NullLogger<MalController>.Instance);

        return (controller, anime);
    }

    [Fact]
    public async Task BulkAdd_ValidItems_ReturnsSucceededIds()
    {
        var (controller, anime) = Create();

        var response = await controller.BulkAdd(new MalBulkAddRequest(["1", "2"], "watching"));

        var ok = Assert.IsType<OkObjectResult>(response.Result);
        var body = Assert.IsType<MalBulkAddResponse>(ok.Value);
        Assert.Equal(["1", "2"], body.Succeeded);
        Assert.Empty(body.Failed);
        anime.Verify(
            service => service.UpdateMalListStatusAsync("1", "watching", 0, 0, null), Times.Once);
    }

    [Fact]
    public async Task BulkAdd_MoreThan25Items_Returns400()
    {
        var (controller, anime) = Create();
        var ids = Enumerable.Range(0, 26).Select(i => i.ToString()).ToList();

        var response = await controller.BulkAdd(new MalBulkAddRequest(ids, "watching"));

        var bad = Assert.IsType<BadRequestObjectResult>(response.Result);
        Assert.Equal(PresentationConstants.Messages.MalBulkAddInvalid, bad.Value);
        anime.Verify(
            service => service.UpdateMalListStatusAsync(
                It.IsAny<string>(), It.IsAny<string>(), It.IsAny<int>(), It.IsAny<int>(), It.IsAny<string?>()),
            Times.Never);
    }

    [Fact]
    public async Task BulkAdd_EmptyAndWhitespaceItems_Returns400()
    {
        var (controller, _) = Create();

        var response = await controller.BulkAdd(new MalBulkAddRequest(["", "   "], "watching"));

        var bad = Assert.IsType<BadRequestObjectResult>(response.Result);
        Assert.Equal(PresentationConstants.Messages.MalBulkAddInvalid, bad.Value);
    }

    [Fact]
    public async Task BulkAdd_InvalidStatus_Returns400()
    {
        var (controller, _) = Create();

        var response = await controller.BulkAdd(new MalBulkAddRequest(["1"], "nonsense"));

        var bad = Assert.IsType<BadRequestObjectResult>(response.Result);
        Assert.Equal(PresentationConstants.Messages.MalStatusInvalid, bad.Value);
    }

    [Fact]
    public async Task BulkAdd_DuplicateIdsDeduplicatedCaseInsensitively()
    {
        var (controller, anime) = Create();

        var response = await controller.BulkAdd(new MalBulkAddRequest([" 1 ", "1", "01", "2"], "watching"));

        var ok = Assert.IsType<OkObjectResult>(response.Result);
        var body = Assert.IsType<MalBulkAddResponse>(ok.Value);
        Assert.Equal(["1", "01", "2"], body.Succeeded);
        anime.Verify(
            service => service.UpdateMalListStatusAsync("1", It.IsAny<string>(), 0, 0, null), Times.Once);
    }

    [Fact]
    public async Task BulkAdd_PartialFailure_KeepsSuccessesAndReportsFailures()
    {
        var (controller, _) = Create(id =>
            id == "2" ? Result.Failure(new Error("Mal.Write", "boom")) : Result.Success());

        var response = await controller.BulkAdd(new MalBulkAddRequest(["1", "2"], "completed"));

        var ok = Assert.IsType<OkObjectResult>(response.Result);
        var body = Assert.IsType<MalBulkAddResponse>(ok.Value);
        Assert.Equal(["1"], body.Succeeded);
        Assert.Equal(["2"], body.Failed);
    }

    [Fact]
    public void BulkAdd_IsAuthorized()
    {
        var method = typeof(MalController).GetMethod(nameof(MalController.BulkAdd));

        Assert.NotNull(method);
        Assert.NotEmpty(method!.GetCustomAttributes(typeof(AuthorizeAttribute), inherit: true));
    }
}
