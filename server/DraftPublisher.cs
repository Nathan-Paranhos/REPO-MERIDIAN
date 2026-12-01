using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace RepoMeridian;

internal sealed record DraftPublication(string Branch, DateTimeOffset AuthorizedAt, DateTimeOffset? LeaseUntil,
    bool ExportApproved, string? PullRequestUrl = null, string? LastError = null, string? TestReport = null, string? Reason = null);
internal sealed record PublishInput(long Revision, string? DiffHash, string? Validation, bool Authorized,
    string? TestReport = null, string? Reason = null);
internal sealed record DraftPlan(long Revision, string DiffHash, string Repository, string BaseBranch, string BaseSha,
    string Branch, string Path, string Title, string Validation, string? ExistingUrl, bool RequiresTestReport);
internal sealed record GitBase(string TreeSha, string Mode);

internal sealed class DraftPublisher(WorkspaceStore records, ReviewWorkspace review, GitHubApp github, IWebHostEnvironment environment)
{
    public async Task CheckPreparation(Snapshot snapshot, string id, long revision, CancellationToken ct)
    {
        if (!github.Describe(snapshot).Configured) return;
        var proposal = await review.Get(snapshot, id, ct);
        if (proposal.Revision != revision || proposal.Value.Stage != "proposed") return;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(75));
        var token = await github.Token(snapshot, false, timeout.Token);
        await CheckBase(snapshot, proposal.Value, token, timeout.Token);
        await CheckOverlap(snapshot, proposal.Value, null, token, timeout.Token);
    }

    public async Task<DraftPlan> Plan(Snapshot snapshot, string id, CancellationToken ct)
    {
        var current = await review.Get(snapshot, id, ct);
        CheckStage(current.Value, DateTimeOffset.UtcNow);
        var availability = github.Describe(snapshot);
        if (!availability.Configured) throw new WorkspaceProblem("github_app_unconfigured", availability.Reason!, 409);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(75));
        var validation = await Validate(current.Value, timeout.Token);
        var branch = Branch(snapshot, current);
        var token = await github.Token(snapshot, false, timeout.Token);
        var existing = await Reconcile(snapshot, current.Value, branch, token, timeout.Token);
        if (existing is null)
        {
            await CheckBase(snapshot, current.Value, token, timeout.Token);
            await CheckOverlap(snapshot, current.Value, branch, token, timeout.Token);
        }
        return new(current.Revision, current.Value.DiffHash!, snapshot.Repository, snapshot.Branch, snapshot.Sha,
            branch, current.Value.Path, current.Value.Title, validation, existing, RequiresTestReport(current.Value));
    }

    public async Task<Stored<Proposal>> Publish(Snapshot snapshot, string id, PublishInput input, CancellationToken ct)
    {
        if (!input.Authorized)
            throw new WorkspaceProblem("publication_consent", "Autorize explicitamente o envio deste diff ao GitHub.", 403);
        var current = await review.Get(snapshot, id, ct);
        if (current.Value.Stage == "published" && input.DiffHash == current.Value.DiffHash) return current;
        if (current.Revision != input.Revision || input.DiffHash != current.Value.DiffHash)
            throw new WorkspaceProblem("publication_changed", "O diff ou a revisão mudou. Prepare novamente a publicação.", 409);
        CheckStage(current.Value, DateTimeOffset.UtcNow);
        var testReport = ReviewWorkspace.Text(input.TestReport ?? current.Value.Publication?.TestReport,
            "Informe os testes de aplicação executados e seus resultados.", 1500, optional: !RequiresTestReport(current.Value));
        var reason = ReviewWorkspace.Text(input.Reason ?? current.Value.Publication?.Reason, "Informe o motivo do PR.", 1500);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(75));
        var validation = await Validate(current.Value, timeout.Token);
        if (input.Validation != validation)
            throw new WorkspaceProblem("publication_validation", "Prepare a publicação e confira a validação antes de autorizar.", 409);
        // Complete the read checks before acquiring write permissions and freezing the revision.
        var branch = Branch(snapshot, current);
        var read = await github.Token(snapshot, false, timeout.Token);
        var existing = await Reconcile(snapshot, current.Value, branch, read, timeout.Token);
        if (existing is null)
        {
            await CheckBase(snapshot, current.Value, read, timeout.Token);
            await CheckOverlap(snapshot, current.Value, branch, read, timeout.Token);
        }

        var now = DateTimeOffset.UtcNow;
        var publishing = current.Value with
        {
            Stage = "publishing",
            Publication = new(branch, now, now.AddMinutes(2),
                current.Value.Stage == "export-approved" || current.Value.Publication?.ExportApproved == true,
                TestReport: testReport, Reason: reason)
        };
        var locked = await records.Save("proposal", snapshot.Id, id, current.Revision, publishing, ct);

        try
        {
            var url = existing;
            if (url is null)
            {
                var write = await github.Token(snapshot, true, timeout.Token);
                url = await WriteDraft(snapshot, publishing, branch, write, validation, timeout.Token);
            }
            return await records.Save("proposal", snapshot.Id, id, locked.Revision,
                publishing with { Stage = "published", Publication = publishing.Publication! with { PullRequestUrl = url, LeaseUntil = null } },
                CancellationToken.None);
        }
        catch (Exception error) when (error is WorkspaceProblem or GitHubFailure or HttpRequestException or OperationCanceledException or
            JsonException or KeyNotFoundException or InvalidOperationException or ImportProblem)
        {
            var description = error switch
            {
                WorkspaceProblem scoped => scoped.Message,
                GitHubFailure githubError => $"O GitHub recusou a operação (HTTP {githubError.Status}).",
                _ => "A confirmação do GitHub ficou indisponível. Prepare novamente para verificar a branch e o PR."
            };
            await records.Save("proposal", snapshot.Id, id, locked.Revision, publishing with
            {
                Stage = "publish-failed",
                Publication = publishing.Publication! with { LastError = description, LeaseUntil = null }
            }, CancellationToken.None);
            throw new WorkspaceProblem("publication_failed", description, error is WorkspaceProblem known ? known.Status : 502);
        }
    }

    private static void CheckStage(Proposal proposal, DateTimeOffset now)
    {
        if (proposal.Stage == "publishing" && proposal.Publication?.LeaseUntil > now)
            throw new WorkspaceProblem("publication_in_progress", "A publicação deste diff já está em andamento.", 409);
        if (proposal.Stage is not ("review" or "export-approved" or "publish-failed" or "publishing") ||
            proposal.DiffHash is null || proposal.Content is null || proposal.Original is null)
            throw new WorkspaceProblem("publication_invalid_stage", "Revise o diff antes de preparar a publicação.", 409);
    }

    private async Task<string> Validate(Proposal proposal, CancellationToken ct)
    {
        const int maxChanges = 120;
        var diff = ReviewWorkspace.Diff(proposal);
        var lines = diff.Split('\n').Skip(3).Count(line => line.StartsWith('+') || line.StartsWith('-'));
        if (lines is 0 or > maxChanges)
            throw new WorkspaceProblem("publication_diff_limit", $"A publicação aceita uma alteração pequena de até {maxChanges} linhas de diff.", 422);
        if (proposal.Path.StartsWith('.') || proposal.Path.Split('/').Any(part =>
            part.Equals("infra", StringComparison.OrdinalIgnoreCase) || part.Equals("deploy", StringComparison.OrdinalIgnoreCase)))
            throw new WorkspaceProblem("publication_scope", "Este caminho fica fora do escopo de publicação.", 422);
        switch (Path.GetExtension(proposal.Path).ToLowerInvariant())
        {
            case ".md":
                return "Diff documental verificado";
            case ".cs":
                if (CSharpSyntaxTree.ParseText(proposal.Content!, cancellationToken: ct).GetDiagnostics(ct).Any(item => item.Severity == DiagnosticSeverity.Error))
                    throw new WorkspaceProblem("publication_syntax", "Corrija os erros de sintaxe C# antes de publicar.", 422);
                return "Sintaxe C# verificada";
            case ".ts":
            case ".tsx":
                var source = new SourceFile(proposal.Path, proposal.Content!.Replace("\r\n", "\n"), proposal.BlobSha, "typescript");
                var analysis = await ImportWorker.Analyze(environment, [source], ct);
                if (analysis.Coverage.Partial.Length != 0)
                    throw new WorkspaceProblem("publication_syntax", "Corrija os erros de sintaxe TypeScript antes de publicar.", 422);
                return "Sintaxe TS/TSX verificada";
            default:
                throw new WorkspaceProblem("publication_scope", "A publicação aceita arquivos Markdown, C#, TS e TSX.", 422);
        }
    }

    private async Task<string> WriteDraft(Snapshot snapshot, Proposal proposal, string branch, string token, string validation, CancellationToken ct)
    {
        var target = await CheckBase(snapshot, proposal, token, ct);
        await CheckOverlap(snapshot, proposal, branch, token, ct);
        var head = await Head(snapshot, branch, token, ct);
        if (head is null)
        {
            var expectedBlob = Blob(proposal.Content!);
            var blob = await Post(snapshot, "/git/blobs", new
            {
                content = Convert.ToBase64String(Encoding.UTF8.GetBytes(proposal.Content!)), encoding = "base64"
            }, token, ct);
            if (String(blob, "sha") != expectedBlob)
                throw new WorkspaceProblem("publication_blob", "O GitHub retornou um blob diferente do diff aprovado.", 502);
            var tree = await Post(snapshot, "/git/trees", new
            {
                base_tree = target.TreeSha, tree = new[] { new { path = proposal.Path, mode = target.Mode, type = "blob", sha = expectedBlob } }
            }, token, ct);
            var commit = await Post(snapshot, "/git/commits", new
            {
                message = proposal.Title, tree = String(tree, "sha"), parents = new[] { snapshot.Sha }
            }, token, ct);
            var commitSha = String(commit, "sha");
            await CheckBase(snapshot, proposal, token, ct);
            try
            {
                await Post(snapshot, "/git/refs", new { @ref = "refs/heads/" + branch, sha = commitSha }, token, ct);
                head = commitSha;
            }
            catch (GitHubFailure failure) when (failure.Status is 409 or 422)
            {
                head = await Head(snapshot, branch, token, ct);
                if (head is null) throw;
            }
        }
        await CheckHead(snapshot, proposal, head, token, ct);
        var existing = await Existing(snapshot, branch, head, token, ct);
        if (existing is not null) return existing;
        await CheckOverlap(snapshot, proposal, branch, token, ct);
        await CheckBase(snapshot, proposal, token, ct);
        try
        {
            var created = await Post(snapshot, "/pulls", new
            {
                title = proposal.Title, head = branch, @base = snapshot.Branch, draft = true,
                body = $"Proposta revisada no RepoMeridian.\n\nMotivo: {proposal.Publication!.Reason}\n\nArquivo: {proposal.Path}\nSHA-base: {snapshot.Sha}\n" +
                    $"Hash do diff: {proposal.DiffHash}\nValidação local: {validation}.\n" +
                    (string.IsNullOrWhiteSpace(proposal.Publication?.TestReport) ? "" :
                        $"Testes informados pelo mantenedor: {proposal.Publication.TestReport}\n") +
                    $"Evidência: {snapshot.Evidence[proposal.EvidenceId].Permalink}"
            }, token, ct);
            var link = Link(snapshot, created);
            if (!created.GetProperty("draft").GetBoolean() || String(created.GetProperty("head"), "sha") != head ||
                String(created.GetProperty("base"), "sha") != snapshot.Sha)
                throw new WorkspaceProblem("publication_remote_changed", $"O GitHub registrou {link}, mas devolveu uma revisão ou estado diferente do autorizado. Confira o PR antes de prosseguir.", 409);
            return link;
        }
        catch (GitHubFailure failure) when (failure.Status is 409 or 422)
        {
            var prior = await Existing(snapshot, branch, head, token, ct);
            if (prior is null) throw;
            return prior;
        }
    }

    private async Task<GitBase> CheckBase(Snapshot snapshot, Proposal proposal, string token, CancellationToken ct)
    {
        var branch = await Get(snapshot, "/branches/" + Uri.EscapeDataString(snapshot.Branch), token, ct);
        var revision = branch.GetProperty("commit");
        if (String(revision, "sha") != snapshot.Sha)
            throw new WorkspaceProblem("publication_base_changed", "A branch de destino avançou. Importe o novo SHA e revise a mudança.", 409);
        var tree = String(revision.GetProperty("commit").GetProperty("tree"), "sha");
        var entry = await FileEntry(snapshot, tree, proposal.Path, token, ct);
        if (String(entry, "sha") != proposal.BlobSha || String(entry, "mode") is not ("100644" or "100755"))
            throw new WorkspaceProblem("publication_source_changed", "O arquivo não corresponde ao blob da revisão.", 409);
        return new(tree, String(entry, "mode"));
    }

    private async Task<JsonElement> FileEntry(Snapshot snapshot, string tree, string path, string token, CancellationToken ct)
    {
        var parts = path.Split('/');
        if (parts.Length > 12)
            throw new WorkspaceProblem("publication_scope", "O caminho é profundo demais para verificar a árvore remota.", 422);
        for (var i = 0; i < parts.Length; i++)
        {
            var entries = await Get(snapshot, "/git/trees/" + tree, token, ct);
            if (entries.GetProperty("truncated").GetBoolean())
                throw new WorkspaceProblem("publication_tree", "A árvore do GitHub está incompleta.", 409);
            var found = entries.GetProperty("tree").EnumerateArray().FirstOrDefault(item => String(item, "path") == parts[i]);
            if (found.ValueKind == JsonValueKind.Undefined || String(found, "type") != (i == parts.Length - 1 ? "blob" : "tree"))
                throw new WorkspaceProblem("publication_tree", "O arquivo não foi encontrado na árvore fixada.", 409);
            if (i == parts.Length - 1) return found;
            tree = String(found, "sha");
        }
        throw new WorkspaceProblem("publication_tree", "O arquivo não foi encontrado na árvore fixada.", 409);
    }

    private async Task CheckOverlap(Snapshot snapshot, Proposal proposal, string? ownBranch, string token, CancellationToken ct)
    {
        var open = await Get(snapshot, "/pulls?state=open&per_page=30&base=" + Uri.EscapeDataString(snapshot.Branch), token, ct);
        if (open.GetArrayLength() >= 30)
            throw new WorkspaceProblem("publication_overlap_unknown", "Há PRs demais para verificar sobreposição nesta branch.", 409);
        foreach (var item in open.EnumerateArray())
        {
            var head = item.GetProperty("head");
            if (String(head, "ref") == ownBranch && head.GetProperty("repo").ValueKind == JsonValueKind.Object &&
                String(head.GetProperty("repo"), "full_name").Equals(snapshot.Repository, StringComparison.OrdinalIgnoreCase)) continue;
            var number = item.GetProperty("number").GetInt32();
            for (var page = 1; page <= 4; page++)
            {
                var files = await Get(snapshot, $"/pulls/{number}/files?per_page=100&page={page}", token, ct);
                if (files.EnumerateArray().Any(file => String(file, "filename") == proposal.Path ||
                    file.TryGetProperty("previous_filename", out var previous) && previous.GetString() == proposal.Path))
                    throw new WorkspaceProblem("publication_overlap",
                        $"O PR #{number} já altera este arquivo. Confira https://github.com/{snapshot.Repository}/pull/{number}.", 409);
                if (files.GetArrayLength() < 100) break;
                if (page == 4) throw new WorkspaceProblem("publication_overlap_unknown", "Um PR aberto tem arquivos demais para verificar sobreposição.", 409);
            }
        }
    }

    private async Task<string?> Reconcile(Snapshot snapshot, Proposal proposal, string branch, string token, CancellationToken ct)
    {
        var head = await Head(snapshot, branch, token, ct);
        if (head is null) return null;
        await CheckHead(snapshot, proposal, head, token, ct);
        return await Existing(snapshot, branch, head, token, ct);
    }

    private async Task CheckHead(Snapshot snapshot, Proposal proposal, string head, string token, CancellationToken ct)
    {
        var commit = await Get(snapshot, "/git/commits/" + head, token, ct);
        var parents = commit.GetProperty("parents").EnumerateArray().Select(item => String(item, "sha")).ToArray();
        if (parents is not [var parent] || parent != snapshot.Sha)
            throw new WorkspaceProblem("publication_branch_conflict", "A branch reservada contém uma revisão diferente.", 409);
        var comparison = await Get(snapshot, "/compare/" + snapshot.Sha + "..." + head, token, ct);
        var files = comparison.GetProperty("files").EnumerateArray().ToArray();
        if (files is not [var file] || String(file, "filename") != proposal.Path ||
            String(file, "status") != "modified" || String(file, "sha") != Blob(proposal.Content!))
            throw new WorkspaceProblem("publication_branch_conflict", "A branch reservada contém um diff diferente.", 409);
        // The comparison identifies content, while the trees confirm the file mode was not changed.
        var original = await Get(snapshot, "/git/commits/" + snapshot.Sha, token, ct);
        var oldEntry = await FileEntry(snapshot, String(original.GetProperty("tree"), "sha"), proposal.Path, token, ct);
        var newEntry = await FileEntry(snapshot, String(commit.GetProperty("tree"), "sha"), proposal.Path, token, ct);
        if (String(oldEntry, "sha") != proposal.BlobSha || String(newEntry, "sha") != Blob(proposal.Content!) ||
            String(oldEntry, "mode") != String(newEntry, "mode"))
            throw new WorkspaceProblem("publication_branch_conflict", "A branch reservada alterou o modo ou o blob-base do arquivo.", 409);
    }

    private async Task<string?> Head(Snapshot snapshot, string branch, string token, CancellationToken ct)
    {
        var value = await github.Send(token, HttpMethod.Get, "/repos/" + snapshot.Repository + "/git/ref/heads/" + branch,
            null, ct, optional: true);
        return value is null ? null : String(value.Value.GetProperty("object"), "sha");
    }

    private async Task<string?> Existing(Snapshot snapshot, string branch, string head, string token, CancellationToken ct)
    {
        var owner = snapshot.Repository.Split('/')[0];
        var pullRequests = await Get(snapshot, "/pulls?state=all&per_page=30&base=" + Uri.EscapeDataString(snapshot.Branch) +
            "&head=" + Uri.EscapeDataString(owner + ":" + branch), token, ct);
        foreach (var pull in pullRequests.EnumerateArray())
        {
            var source = pull.GetProperty("head");
            if (String(source, "ref") == branch && String(source, "sha") == head &&
                source.GetProperty("repo").ValueKind == JsonValueKind.Object &&
                String(source.GetProperty("repo"), "full_name").Equals(snapshot.Repository, StringComparison.OrdinalIgnoreCase))
                return Link(snapshot, pull);
        }
        if (pullRequests.GetArrayLength() != 0)
            throw new WorkspaceProblem("publication_branch_conflict", "Há um PR anterior para esta branch com uma revisão diferente.", 409);
        return null;
    }

    private async Task<JsonElement> Get(Snapshot snapshot, string path, string token, CancellationToken ct) =>
        (await github.Send(token, HttpMethod.Get, "/repos/" + snapshot.Repository + path, null, ct))!.Value;

    private async Task<JsonElement> Post(Snapshot snapshot, string path, object data, string token, CancellationToken ct) =>
        (await github.Send(token, HttpMethod.Post, "/repos/" + snapshot.Repository + path, data, ct))!.Value;

    private static string String(JsonElement value, string property) =>
        value.GetProperty(property).GetString() ?? throw new JsonException("Resposta incompleta.");

    private static string Link(Snapshot snapshot, JsonElement pull) =>
        $"https://github.com/{snapshot.Repository}/pull/{pull.GetProperty("number").GetInt32()}";

    private static string Branch(Snapshot snapshot, Stored<Proposal> proposal) =>
        $"repomeridian/{snapshot.Sha[..9]}-{proposal.Id[..8]}-{proposal.Value.DiffHash![..10]}";

    private static bool RequiresTestReport(Proposal proposal) =>
        Path.GetExtension(proposal.Path).ToLowerInvariant() is ".cs" or ".ts" or ".tsx";

    internal static string Blob(string text)
    {
        var bytes = Encoding.UTF8.GetBytes(text);
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA1);
        hash.AppendData(Encoding.ASCII.GetBytes($"blob {bytes.Length}\0"));
        hash.AppendData(bytes);
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }
}
