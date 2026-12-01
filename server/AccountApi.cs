namespace RepoMeridian;

internal static class AccountApi
{
    private static readonly object Key = new();
    private const string Cookie = "repomeridian_session";

    public static Account Current(HttpContext context) =>
        context.Items[Key] as Account ?? throw new InvalidOperationException("No authenticated workspace.");

    public static void UseWorkspaceAccess(this WebApplication app)
    {
        app.Use(async (context, next) =>
        {
            var request = context.Request;
            if (!request.Path.StartsWithSegments("/api"))
            {
                await next(context);
                return;
            }
            if (!HttpMethods.IsGet(request.Method) && !HttpMethods.IsHead(request.Method) &&
                (request.Headers["X-RepoMeridian"] != "1" || request.Headers["Sec-Fetch-Site"] == "cross-site"))
            {
                await Error("client_required", "Use a interface do RepoMeridian.", 403).ExecuteAsync(context);
                return;
            }
            if (!request.Path.StartsWithSegments("/api/auth"))
            {
                var accounts = context.RequestServices.GetRequiredService<AccountStore>();
                var account = await accounts.Resolve(request.Cookies[Cookie], context.RequestAborted);
                if (account is null)
                {
                    await Error("sign_in_required", "Entre na sua conta para acessar o workspace.", 401).ExecuteAsync(context);
                    return;
                }
                context.Items[Key] = account;
            }
            await next(context);
        });
    }

    public static void MapAccounts(this WebApplication app)
    {
        var routes = app.MapGroup("/api/auth");
        routes.MapGet("/session", async (HttpContext context, AccountStore store, CancellationToken ct) =>
        {
            var account = await store.Resolve(context.Request.Cookies[Cookie], ct);
            return Results.Json(new { user = Public(account), legacyAvailable = account is null && await store.LegacyAvailable(ct) });
        });
        routes.MapPost("/register", async (HttpContext context, AccessInput input, AccountStore store, CancellationToken ct) =>
            await Begin(context, () => store.Register(input, ct), store, ct)).RequireRateLimiting("account-access");
        routes.MapPost("/login", async (HttpContext context, AccessInput input, AccountStore store, CancellationToken ct) =>
            await Begin(context, () => store.Login(input, ct), store, ct)).RequireRateLimiting("account-access");
        routes.MapPost("/logout", async (HttpContext context, AccountStore store, CancellationToken ct) =>
        {
            await store.Revoke(context.Request.Cookies[Cookie], ct);
            context.Response.Cookies.Delete(Cookie, Options(context, persistent: false));
            return Results.Json(new { signedOut = true });
        });
    }

    private static async Task<IResult> Begin(HttpContext context, Func<Task<AccountSession>> authenticate, AccountStore store, CancellationToken ct)
    {
        try
        {
            var session = await authenticate();
            await store.Revoke(context.Request.Cookies[Cookie], ct);
            context.Response.Cookies.Append(Cookie, session.Token, Options(context, persistent: true));
            return Results.Json(new { user = Public(session.Account), legacyAvailable = false });
        }
        catch (WorkspaceProblem failure) { return Error(failure.Code, failure.Message, failure.Status); }
    }

    private static object? Public(Account? account) => account is null ? null :
        new { account.Id, account.Username, operatorAccess = account.WorkspaceId == AccountStore.Legacy };

    private static CookieOptions Options(HttpContext context, bool persistent) => new()
    {
        HttpOnly = true, Secure = context.Request.IsHttps, SameSite = SameSiteMode.Strict, Path = "/",
        MaxAge = persistent ? AccountStore.Lifetime : null, IsEssential = true
    };

    internal static IResult Error(string code, string error, int status) => Results.Json(new { code, error }, statusCode: status);
}
