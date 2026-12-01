using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.Configuration;
using RepoMeridian;

internal static class PublicationChecks
{
    public static async Task Run()
    {
        var temp = Directory.CreateTempSubdirectory("repomeridian-publication-");
        try
        {
            using var privateKey = RSA.Create(2048);
            var keyPath = Path.Join(temp.FullName, "app.pem");
            await File.WriteAllTextAsync(keyPath, privateKey.ExportRSAPrivateKeyPem());
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = temp.FullName });
            builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Meridian:Database"] = Path.Join(temp.FullName, "plans.db"),
                ["Meridian:GitHubApp:ClientId"] = "local-test-app",
                ["Meridian:GitHubApp:PrivateKeyPath"] = keyPath,
                ["Meridian:GitHubApp:Repositories"] = "sample/project"
            });
            var backend = new ImportStore(builder.Configuration, builder.Environment);
            await backend.Initialize(default);
            var store = new WorkspaceStore(backend);
            using var demonstration = new FakeGitHub(privateKey);
            var app = new GitHubApp(builder.Configuration, demonstration);
            using var sourceClient = new HttpClient(demonstration, disposeHandler: false);
            var review = new ReviewWorkspace(store, new SourceReader(sourceClient, builder.Environment));
            var publisher = new DraftPublisher(store, review, app, builder.Environment);
            const string snapshotId = "test-snapshot";
            const string proposalId = "e013d9114f7919c86b71b7f174bebce7";
            var evidence = new EvidenceFile("source", "notes.md", 1, 1, "documented", demonstration.BaseSha,
                demonstration.OriginalBlob, "https://github.com/sample/project/blob/base/notes.md#L1", ["original"]);
            var snapshot = new Snapshot(snapshotId, "github", "sample/project", "main", "https://github.com/sample/project",
                demonstration.BaseSha, DateTimeOffset.UtcNow, new([], []), new([], []), [], new(1, false, []),
                new(0, 1, 0, [], []), new() { ["source"] = evidence });
            const string hash = "aa31d9114f7919c86b71b7f174bebce7518e91e50fca4617cb299234784bc4fa";
            var proposal = new Proposal("Melhorar documentação", "source", "notes.md", demonstration.OriginalBlob,
                null, "export-approved", "original\n", "editado\n", hash);
            await store.Save("proposal", snapshotId, proposalId, 0, proposal, default);
            await store.Save("proposal", snapshotId, "code-proposal", 0, proposal with { Path = "sample.cs" }, default);
            await Expect("missing_text", () => publisher.Publish(snapshot, "code-proposal", new(1, hash, "Syntax", true), default));
            var plan = await publisher.Plan(snapshot, proposalId, default);
            Require(demonstration.Writes == 0 && demonstration.WriteTokens == 0, "Preflight requested read permissions only");
            var approve = new PublishInput(plan.Revision, hash, plan.Validation, true, Reason: "Revisar a explicação do fluxo.");
            await Expect("publication_consent", () => publisher.Publish(snapshot, proposalId, approve with { Authorized = false }, default));
            await Expect("publication_changed", () => publisher.Publish(snapshot, proposalId, approve with { DiffHash = "other" }, default));
            demonstration.Advanced = true;
            await Expect("publication_base_changed", () => publisher.Publish(snapshot, proposalId, approve, default));
            demonstration.Advanced = false;
            demonstration.Overlap = true;
            await store.Save("proposal", snapshotId, "before-edit", 0, proposal with { Stage = "proposed" }, default);
            await Expect("publication_overlap", () => publisher.CheckPreparation(snapshot, "before-edit", 1, default));
            await Expect("publication_overlap", () => publisher.Publish(snapshot, proposalId, approve, default));
            demonstration.Overlap = false;
            Require(demonstration.Writes == 0 && demonstration.WriteTokens == 0, "Base drift and overlap blocked before write token");

            await Expect("publication_failed", () => publisher.Publish(snapshot, proposalId, approve, default));
            var failed = await review.Get(snapshot, proposalId, default);
            Require(failed.Value.Stage == "publish-failed" && failed.Value.Publication?.ExportApproved == true, "Durable failure keeps approved local export");
            var found = await publisher.Plan(snapshot, proposalId, default);
            Require(found.ExistingUrl == "https://github.com/sample/project/pull/17", "Lost response reconciled by typed branch and revision");
            var published = await publisher.Publish(snapshot, proposalId,
                approve with { Revision = found.Revision }, default);
            var repeated = await publisher.Publish(snapshot, proposalId, approve, default);
            Require(published.Value.Stage == "published" && repeated.Value.Publication?.PullRequestUrl == found.ExistingUrl, "Idempotent final receipt");
            Require(demonstration.Writes == 5 && demonstration.PullRequestsCreated == 1 && demonstration.WriteTokens == 1,
                "One blob, tree, commit, branch and draft PR write");
            Console.WriteLine("GitHub App checks passed. Scoped tokens, base/overlap checks, draft creation and lost-response reconciliation.");
        }
        finally
        {
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            temp.Delete(recursive: true);
        }
    }

    private static void Require(bool condition, string description)
    {
        if (!condition) throw new InvalidOperationException(description);
    }

    private static async Task Expect(string code, Func<Task> action)
    {
        try { await action(); }
        catch (WorkspaceProblem failure) when (failure.Code == code) { return; }
        throw new InvalidOperationException("Expected " + code);
    }

    private sealed class FakeGitHub(RSA signer) : HttpMessageHandler, IHttpClientFactory
    {
        public string BaseSha { get; } = new('a', 40);
        private readonly string head = new('f', 40);
        private readonly string oldTree = new('b', 40);
        private readonly string newTree = new('c', 40);
        private string? branch;
        public string OriginalBlob { get; } = DraftPublisher.Blob("original\n");
        private readonly string newBlob = DraftPublisher.Blob("editado\n");
        public bool Advanced { get; set; }
        public bool Overlap { get; set; }
        public int Writes { get; private set; }
        public int WriteTokens { get; private set; }
        public int PullRequestsCreated { get; private set; }

        public HttpClient CreateClient(string name) => new(this, disposeHandler: false);

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            var uri = request.RequestUri!;
            var path = uri.AbsolutePath.Replace("/repos/sample/project", "");
            var token = request.Headers.Authorization?.Parameter ?? "";
            if (path is "/installation" or "/app/installations/7/access_tokens")
                VerifyJwt(token);
            if (path == "/installation") return Reply(new { id = 7 });
            if (path == "/app/installations/7/access_tokens")
            {
                var data = await request.Content!.ReadFromJsonAsync<JsonElement>(cancellationToken);
                var permissions = data.GetProperty("permissions");
                var contents = permissions.GetProperty("contents").GetString();
                Require(data.GetProperty("repositories")[0].GetString() == "project" &&
                    data.GetProperty("repositories").GetArrayLength() == 1 &&
                    contents == permissions.GetProperty("pull_requests").GetString(), "Repository-restricted token");
                if (contents == "write") WriteTokens++;
                return Reply(new { token = contents });
            }
            if (request.Method == HttpMethod.Post)
            {
                Require(token == "write", "Writes require an installation write token");
                Writes++;
                var data = await request.Content!.ReadFromJsonAsync<JsonElement>(cancellationToken);
                switch (path)
                {
                    case "/git/blobs":
                        Require(data.GetProperty("content").GetString() == Convert.ToBase64String("editado\n"u8), "Approved blob data");
                        return Reply(new { sha = newBlob });
                    case "/git/trees":
                        Require(data.GetProperty("base_tree").GetString() == oldTree && data.GetProperty("tree")[0].GetProperty("mode").GetString() == "100755", "Original tree and mode");
                        return Reply(new { sha = newTree });
                    case "/git/commits":
                        Require(data.GetProperty("parents")[0].GetString() == BaseSha, "Approved base commit parent");
                        return Reply(new { sha = head });
                    case "/git/refs":
                        branch = data.GetProperty("ref").GetString()!["refs/heads/".Length..];
                        Require(branch.StartsWith("repomeridian/", StringComparison.Ordinal), "Namespaced work branch");
                        return Reply(new { @ref = branch });
                    case "/pulls":
                        Require(data.GetProperty("draft").GetBoolean() && data.GetProperty("head").GetString() == branch &&
                            data.GetProperty("base").GetString() == "main" &&
                            data.GetProperty("body").GetString()!.Contains("Motivo: Revisar a explicação", StringComparison.Ordinal),
                            "Draft PR on selected branches includes approved reason");
                        PullRequestsCreated++;
                        throw new HttpRequestException("Response deliberately lost");
                }
            }
            Require(token is "read" or "write", "Read calls use an installation token");
            if (path.StartsWith("/git/ref/heads/", StringComparison.Ordinal))
                return branch is null ? new(HttpStatusCode.NotFound) : Reply(new { @object = new { sha = head } });
            if (path == "/branches/main")
                return Reply(new { commit = new { sha = Advanced ? head : BaseSha, commit = new { tree = new { sha = oldTree } } } });
            if (path == "/git/trees/" + oldTree || path == "/git/trees/" + newTree)
                return Reply(new { truncated = false, tree = new[] { new { path = "notes.md", type = "blob", mode = "100755",
                    sha = path.EndsWith(oldTree, StringComparison.Ordinal) ? OriginalBlob : newBlob } } });
            if (path == "/git/commits/" + BaseSha) return Reply(new { tree = new { sha = oldTree } });
            if (path == "/git/commits/" + head)
                return Reply(new { parents = new[] { new { sha = BaseSha } }, tree = new { sha = newTree } });
            if (path == $"/compare/{BaseSha}...{head}")
                return Reply(new { files = new[] { new { filename = "notes.md", status = "modified", sha = newBlob } } });
            if (path == "/pulls/42/files") return Reply(new[] { new { filename = "notes.md" } });
            if (path == "/pulls" && uri.Query.Contains("state=open", StringComparison.Ordinal))
                return Overlap ? Reply(new[] { new { number = 42, head = new { @ref = "unrelated" } } }) : Reply(Array.Empty<object>());
            if (path == "/pulls" && uri.Query.Contains("state=all", StringComparison.Ordinal))
                return PullRequestsCreated == 0 ? Reply(Array.Empty<object>()) : Reply(new[] { new { number = 17,
                    head = new { @ref = branch, sha = head, repo = new { full_name = "sample/project" } } } });
            throw new InvalidOperationException("Unexpected request: " + request.Method + " " + uri.PathAndQuery);
        }

        private void VerifyJwt(string jwt)
        {
            var parts = jwt.Split('.');
            Require(parts.Length == 3 && signer.VerifyData(System.Text.Encoding.UTF8.GetBytes(parts[0] + "." + parts[1]),
                FromBase64(parts[2]), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1), "GitHub App signed JWT");
            using var claims = JsonDocument.Parse(FromBase64(parts[1]));
            Require(claims.RootElement.GetProperty("iss").GetString() == "local-test-app", "Client ID in JWT");
        }

        private static byte[] FromBase64(string input) =>
            Convert.FromBase64String(input.Replace('-', '+').Replace('_', '/').PadRight((input.Length + 3) / 4 * 4, '='));

        private static HttpResponseMessage Reply<T>(T value) => new(HttpStatusCode.OK) { Content = JsonContent.Create(value) };
    }
}
