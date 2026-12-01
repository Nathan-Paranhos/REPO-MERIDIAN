using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace RepoMeridian;

internal sealed class GitHubFailure(HttpStatusCode status) : Exception("GitHub recusou a solicitação.")
{
    public int Status { get; } = (int)status;
}

internal sealed record GitHubConnection(bool Configured, string Repository, string? Reason);

internal sealed class GitHubApp(IConfiguration config, IHttpClientFactory http, ImportStore? imports = null)
{
    private readonly string? app = config["Meridian:GitHubApp:ClientId"] ?? config["Meridian:GitHubApp:AppId"];
    private readonly string? privateKey = config["Meridian:GitHubApp:PrivateKeyPath"];
    private readonly HashSet<string> repositories = (config["Meridian:GitHubApp:Repositories"] ?? "")
        .Split(',', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
        .ToHashSet(StringComparer.OrdinalIgnoreCase);

    public GitHubConnection Describe(Snapshot snapshot)
    {
        if (snapshot.Mode != "github")
            return new(false, snapshot.Repository, "Abra um repositório do GitHub para preparar a publicação.");
        if (imports is not null && imports.CurrentWorkspace != AccountStore.Legacy)
            return new(false, snapshot.Repository, "O GitHub App do servidor está reservado à conta operadora.");
        if (string.IsNullOrWhiteSpace(app) || string.IsNullOrWhiteSpace(privateKey) ||
            !Path.IsPathFullyQualified(privateKey) || !File.Exists(privateKey))
            return new(false, snapshot.Repository, "Configure o ID e o caminho da chave PEM do GitHub App no servidor.");
        if (!repositories.Contains(snapshot.Repository))
            return new(false, snapshot.Repository, "Inclua este repositório na lista autorizada do GitHub App no servidor.");
        return new(true, snapshot.Repository, null);
    }

    public async Task<string> Token(Snapshot snapshot, bool write, CancellationToken ct)
    {
        var availability = Describe(snapshot);
        if (!availability.Configured) throw new WorkspaceProblem("github_app_unconfigured", availability.Reason!, 409);
        string jwt;
        try
        {
            if (new FileInfo(privateKey!).Length > 32 * 1024) throw new CryptographicException("PEM fora dos limites.");
            using var signer = RSA.Create();
            signer.ImportFromPem(await File.ReadAllTextAsync(privateKey!, ct));
            jwt = Sign(app!, signer, DateTimeOffset.UtcNow);
        }
        catch (Exception failure) when (failure is IOException or UnauthorizedAccessException or CryptographicException or ArgumentException)
        {
            throw new WorkspaceProblem("github_app_key", "A chave RSA do GitHub App não pôde ser carregada.", 409);
        }

        var installation = await Send(jwt, HttpMethod.Get, $"/repos/{snapshot.Repository}/installation", null, ct, optional: true);
        if (installation is null)
            throw new WorkspaceProblem("github_app_installation", "O GitHub App precisa estar instalado no repositório selecionado.", 409);
        var installationId = installation.Value.GetProperty("id").GetInt64();
        var permission = write ? "write" : "read";
        var token = await Send(jwt, HttpMethod.Post, $"/app/installations/{installationId}/access_tokens", new
        {
            repositories = new[] { snapshot.Repository.Split('/')[1] },
            permissions = new { contents = permission, pull_requests = permission }
        }, ct);
        return token!.Value.GetProperty("token").GetString() ??
            throw new WorkspaceProblem("github_app_token", "O GitHub não retornou um token de instalação.", 502);
    }

    public async Task<JsonElement?> Send(string token, HttpMethod method, string path, object? data, CancellationToken ct, bool optional = false)
    {
        using var request = new HttpRequestMessage(method, "https://api.github.com" + path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        request.Headers.Accept.ParseAdd("application/vnd.github+json");
        request.Headers.Add("X-GitHub-Api-Version", "2026-03-10");
        request.Headers.UserAgent.ParseAdd("RepoMeridian/0.2");
        if (data is not null) request.Content = JsonContent.Create(data);
        using var client = http.CreateClient("github-app");
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        if (optional && response.StatusCode == HttpStatusCode.NotFound) return null;
        if (!response.IsSuccessStatusCode) throw new GitHubFailure(response.StatusCode);
        using var document = JsonDocument.Parse(await SourceReader.ReadBounded(response.Content, 8 * 1024 * 1024, ct));
        return document.RootElement.Clone();
    }

    internal static string Sign(string id, RSA signer, DateTimeOffset now)
    {
        var input = Url64(Encoding.UTF8.GetBytes("""{"alg":"RS256","typ":"JWT"}""")) + "." +
            Url64(Encoding.UTF8.GetBytes(Json.Write(new { iss = id, iat = now.AddMinutes(-1).ToUnixTimeSeconds(),
                exp = now.AddMinutes(8).ToUnixTimeSeconds() })));
        return input + "." + Url64(signer.SignData(Encoding.UTF8.GetBytes(input), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1));
    }

    private static string Url64(byte[] data) => Convert.ToBase64String(data).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}
