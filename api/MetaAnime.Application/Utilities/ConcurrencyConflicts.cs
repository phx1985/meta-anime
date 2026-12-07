using MetaAnime.Core.Interfaces.Shared.Results;

namespace MetaAnime.Application.Utilities;

/// <summary>
/// Single source of truth for "did another writer win this row?".
///
/// The Application layer has no EF Core reference by design, so the conflict is recognised by the
/// exception's type name (<c>DbUpdateConcurrencyException</c>) rather than by <c>catch</c> type.
/// Services that flatten an exception into a <see cref="Result"/> use
/// <see cref="CodeFor"/> so callers can branch on <see cref="Constants.Errors.ConcurrencyConflict"/>
/// instead of matching message text.
/// </summary>
public static class ConcurrencyConflicts
{
    private const string ExceptionTypeName = "DbUpdateConcurrencyException";

    /// <summary>True when <paramref name="exception"/> — or anything it wraps — is a concurrency conflict.</summary>
    public static bool IsConcurrencyConflict(Exception? exception)
    {
        for (var current = exception; current is not null; current = current.InnerException)
        {
            if (current.GetType().Name == ExceptionTypeName) return true;
        }

        return false;
    }

    /// <summary>
    /// Error code for a caught exception: <see cref="Constants.Errors.ConcurrencyConflict"/> when the
    /// failure was a lost write race, otherwise the caller's operation-specific code.
    /// </summary>
    public static string CodeFor(Exception exception, string fallbackCode) =>
        IsConcurrencyConflict(exception) ? Constants.Errors.ConcurrencyConflict : fallbackCode;
}
