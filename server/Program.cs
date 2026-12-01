using System.Net;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.DataProtection;
using RepoMeridian;

var builder = WebApplication.CreateBuilder(args);
var proxySecret = HostedProxy.Configure(builder.Configuration);
var webRoot = Path.GetFullPath(Path.Combine(builder.Environment.ContentRootPath, "..", "dist"));
if (Directory.Exists(webRoot)) builder.Environment.WebRootFileProvider = new Microsoft.Extensions.FileProviders.PhysicalFileProvider(webRoot);
builder.WebHost.UseUrls(builder.Configuration["urls"] ?? "http://127.0.0.1:5098");
builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 1024 * 1024);
builder.Services.AddSingleton<ImportStore>();
builder.Services.AddHttpContextAccessor();
builder.Services.AddSingleton<AccountStore>();
builder.Services.AddRateLimiter(options =>
{
    options.OnRejected = async (context, ct) => await AccountApi.Error("access_limited",
        "Muitas tentativas. Aguarde um minuto e tente novamente.", 429).ExecuteAsync(context.HttpContext);
    options.AddPolicy("account-access", context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "local", _ => new FixedWindowRateLimiterOptions
        {
            PermitLimit = 15, Window = TimeSpan.FromMinutes(1), QueueLimit = 0
        }));
});
builder.Services.AddSingleton<WorkspaceStore>();
builder.Services.AddScoped<ReviewWorkspace>();
builder.Services.AddScoped<AiWorkspace>();
builder.Services.AddSingleton<InternalAi>();
builder.Services.AddSingleton<GitHubApp>();
builder.Services.AddScoped<DraftPublisher>();
builder.Services.AddHttpClient("github-app", client => client.Timeout = TimeSpan.FromSeconds(30))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.All, ConnectTimeout = TimeSpan.FromSeconds(8)
    })
    .RedactLoggedHeaders(_ => true);
builder.Services.AddHttpClient("internal-assistant", client => client.Timeout = TimeSpan.FromSeconds(60))
    .ConfigurePrimaryHttpMessageHandler(services => services.GetRequiredService<InternalAi>().Handler())
    .RedactLoggedHeaders(_ => true);
var keyDirectory = Path.GetFullPath(builder.Configuration["Meridian:KeyDirectory"] ??
    Path.Combine(builder.Environment.ContentRootPath, "..", ".local", "keys"));
if (!OperatingSystem.IsWindows() && !Directory.Exists(keyDirectory))
    Directory.CreateDirectory(keyDirectory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
var protection = builder.Services.AddDataProtection().SetApplicationName("RepoMeridian")
    .PersistKeysToFileSystem(new DirectoryInfo(keyDirectory));
if (OperatingSystem.IsWindows()) protection.ProtectKeysWithDpapi();
builder.Services.AddHttpClient("assistant", client => client.Timeout = TimeSpan.FromSeconds(60))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
    {
        AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.All, ConnectTimeout = TimeSpan.FromSeconds(10)
    })
    .RedactLoggedHeaders(_ => true);
builder.Services.AddHttpClient<SourceReader>(client =>
{
    client.DefaultRequestHeaders.UserAgent.ParseAdd("RepoMeridian/0.1");
    client.Timeout = TimeSpan.FromSeconds(20);
}).ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler
{
    AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.All, ConnectTimeout = TimeSpan.FromSeconds(8)
});
builder.Services.AddHostedService<ImportWorker>();

var app = builder.Build();
await app.Services.GetRequiredService<ImportStore>().Initialize(CancellationToken.None);
await app.Services.GetRequiredService<AccountStore>().Initialize(CancellationToken.None);
app.Use(async (context, next) =>
{
    context.Response.Headers["X-Content-Type-Options"] = "nosniff";
    context.Response.Headers["Referrer-Policy"] = "no-referrer";
    if (context.Request.Path.StartsWithSegments("/api")) context.Response.Headers.CacheControl = "no-store";
    await next();
});
if (Directory.Exists(webRoot))
{
    var files = app.Environment.WebRootFileProvider;
    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = files });
    app.UseStaticFiles(new StaticFileOptions { FileProvider = files });
}
if (proxySecret is not null) app.UseHostedProxy(proxySecret);
app.UseRouting();
app.UseWorkspaceAccess();
app.UseRateLimiter();
app.MapAccounts();

app.MapGet("/healthz", async (ImportStore store, CancellationToken ct) =>
{
    await using var connection = await store.Open(ct);
    return Results.Ok(new { status = "ready" });
});

app.MapPost("/api/imports", async (HttpContext context, ImportRequest data, ImportStore store, CancellationToken ct) =>
{
    try
    {
        var job = await store.Enqueue(ImportInput.Validate(data), ct);
        return Results.Accepted($"/api/imports/{job.Id}", Job(job));
    }
    catch (ImportProblem problem)
    {
        return Results.Json(new { code = problem.Code, error = problem.Message },
            statusCode: problem.Code == "import_in_progress" ? 409 : 400);
    }
});
app.MapGet("/api/imports/{id}", async (string id, ImportStore store, CancellationToken ct) =>
    await store.GetJob(id, ct) is { } job ? Results.Ok(Job(job)) : Missing("import_missing", "Importação não encontrada."));
app.MapGet("/api/snapshots/latest", async (ImportStore store, CancellationToken ct) =>
    await store.Latest(ct) is { } snapshot ? Results.Json(Canvas(snapshot)) : Results.Text("null", "application/json"));
app.MapGet("/api/snapshots/{id}", async (string id, ImportStore store, CancellationToken ct) =>
    await store.GetSnapshot(id, ct) is { } snapshot ? Results.Ok(Canvas(snapshot)) : Missing("snapshot_missing", "Snapshot não encontrado."));
app.MapGet("/api/snapshots/{id}/evidence/{key}", async (string id, string key, ImportStore store, CancellationToken ct) =>
    await store.GetSnapshot(id, ct) is { } snapshot && snapshot.Evidence.TryGetValue(key, out var evidence)
        ? Results.Ok(evidence)
        : Missing("evidence_missing", "Evidência inexistente neste snapshot."));
app.MapWorkspace();
app.Run();

static object Job(ImportJob job) => new
{
    job.Id, job.Status, job.Stage, job.Sha, job.Done, job.Total, job.SnapshotId, job.ErrorCode, job.Error,
    job.Target.Repository, job.Target.Branch, job.Target.Mode
};

static object Canvas(Snapshot snapshot) => new
{
    snapshot.Id, snapshot.Mode, snapshot.Repository, snapshot.Branch, snapshot.Url, snapshot.Sha, snapshot.ImportedAt,
    snapshot.Flow, snapshot.Topology, snapshot.Divergences, snapshot.Inventory, snapshot.Coverage,
    Evidence = snapshot.Evidence.ToDictionary(pair => pair.Key, pair => new
    {
        pair.Value.Path, pair.Value.StartLine, pair.Value.EndLine, pair.Value.State, pair.Value.Permalink
    })
};

static IResult Missing(string code, string error) => Results.NotFound(new { code, error });
