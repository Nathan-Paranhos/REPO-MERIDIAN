using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace RepoMeridian;

internal sealed class SourceReader(HttpClient http, IWebHostEnvironment environment)
{
    private const int FileLimit = 100;
    private const int FileBytes = 96 * 1024;
    private const int RevisionBytes = 3 * 1024 * 1024;
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);
    private sealed record Entry(string Path, string Type, string Mode, string Sha, int Size);

    public async Task<string> ReadForEdit(Snapshot snapshot, EvidenceFile evidence, CancellationToken ct)
    {
        byte[] bytes;
        if (!SafePath(evidence.Path) || evidence.Sha != snapshot.Sha)
            throw new WorkspaceProblem("source_unavailable", "Esta fonte não pertence ao snapshot.", 422);
        if (snapshot.Mode == "demo")
        {
            var root = DemoRoot();
            var file = Path.GetFullPath(Path.Combine(root, evidence.Path));
            if (!file.StartsWith(Path.GetFullPath(root) + Path.DirectorySeparatorChar, StringComparison.Ordinal) ||
                !File.Exists(file) || new FileInfo(file).Length > FileBytes)
                throw new WorkspaceProblem("source_unavailable", "A fonte local deste snapshot ficou indisponível.", 422);
            bytes = StrictUtf8.GetBytes((await File.ReadAllTextAsync(file, StrictUtf8, ct)).Replace("\r\n", "\n"));
        }
        else
        {
            var endpoint = $"https://raw.githubusercontent.com/{snapshot.Repository}/{snapshot.Sha}/{EncodePath(evidence.Path)}";
            using var response = await http.GetAsync(endpoint, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!response.IsSuccessStatusCode)
                throw new WorkspaceProblem("source_unavailable", "O GitHub não entregou o arquivo neste commit.", 502);
            bytes = await ReadBounded(response.Content, FileBytes, ct);
        }
        if (HashObject("blob", bytes) != evidence.BlobSha)
            throw new WorkspaceProblem("source_changed", "O conteúdo recebido não corresponde ao blob fixado no snapshot.", 422);
        return StrictUtf8.GetString(bytes);
    }

    public async Task<SourceRevision> Read(ImportTarget target, Func<ImportProgress, Task> progress, CancellationToken ct)
    {
        if (target.Mode == "demo") return await Demo(target, progress, ct);

        var root = $"https://api.github.com/repos/{target.Repository}";
        using var repository = await GitHubJson(root, "O repositório não está disponível para leitura pública.", "repository_unavailable", ct);
        if (!repository.RootElement.TryGetProperty("private", out var visibility) || visibility.ValueKind != JsonValueKind.False)
            throw new ImportProblem("repository_unavailable", "O repositório não está disponível para leitura pública.");
        var canonical = repository.RootElement.GetProperty("full_name").GetString()!;
        var approved = ImportInput.Validate(new ImportRequest($"https://github.com/{canonical}", target.Branch, "github"));
        root = $"https://api.github.com/repos/{approved.Repository}";

        using var branch = await GitHubJson($"{root}/branches/{Uri.EscapeDataString(target.Branch)}",
            "A branch informada não existe no repositório.", "branch_missing", ct);
        var branchData = branch.RootElement;
        if (branchData.GetProperty("name").GetString() != target.Branch)
            throw new ImportProblem("branch_missing", "A branch informada não existe no repositório.");
        var commit = branchData.GetProperty("commit");
        var sha = ReadSha(commit.GetProperty("sha"));
        var treeSha = ReadSha(commit.GetProperty("commit").GetProperty("tree").GetProperty("sha"));
        await progress(new("inventory", sha));

        using var tree = await GitHubJson($"{root}/git/trees/{treeSha}?recursive=1",
            "Não foi possível ler a árvore do commit.", "git_tree_unavailable", ct);
        var entries = tree.RootElement.GetProperty("tree").EnumerateArray()
            .Where(item => item.GetProperty("type").GetString() != "tree")
            .Select(item => new Entry(
                item.GetProperty("path").GetString()!, item.GetProperty("type").GetString()!,
                item.GetProperty("mode").GetString()!, ReadSha(item.GetProperty("sha")),
                item.TryGetProperty("size", out var size) ? size.GetInt32() : 0)).ToArray();
        return await SelectAndRead(approved, sha, entries, tree.RootElement.GetProperty("truncated").GetBoolean(), async (entry, token) =>
        {
            var url = $"https://raw.githubusercontent.com/{approved.Repository}/{sha}/{EncodePath(entry.Path)}";
            using var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, token);
            if (!response.IsSuccessStatusCode)
                throw new ImportProblem("download_failed", $"Falha ao baixar um arquivo do commit (HTTP {(int)response.StatusCode}).");
            var blob = await ReadBounded(response.Content, FileBytes, token);
            if (blob.Length != entry.Size || HashObject("blob", blob) != entry.Sha)
                throw new ImportProblem("content_mismatch", "O conteúdo baixado não confere com a árvore do commit.");
            return blob;
        }, progress, ct);
    }

    private async Task<SourceRevision> Demo(ImportTarget target, Func<ImportProgress, Task> progress, CancellationToken ct)
    {
        if (target.Branch != "main")
            throw new ImportProblem("branch_missing", "A demonstração local tem apenas a branch main.");
        var root = DemoRoot();
        var files = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        foreach (var file in Directory.EnumerateFiles(root, "*", SearchOption.AllDirectories))
        {
            var path = Path.GetRelativePath(root, file).Replace('\\', '/');
            // The demo commit is reproducible across Git checkout line endings.
            files[path] = StrictUtf8.GetBytes((await File.ReadAllTextAsync(file, StrictUtf8, ct)).Replace("\r\n", "\n"));
        }
        var entries = files.Select(pair => new Entry(pair.Key, "blob", "100644", HashObject("blob", pair.Value), pair.Value.Length)).ToArray();
        var tree = DemoTree(entries, "");
        var person = "RepoMeridian <demo@repomeridian.local> 1764547200 +0000";
        var sha = HashObject("commit", StrictUtf8.GetBytes($"tree {tree}\nauthor {person}\ncommitter {person}\n\nOrders Demo\n"));
        await progress(new("inventory", sha));
        return await SelectAndRead(target, sha, entries, false, (entry, _) => Task.FromResult(files[entry.Path]), progress, ct);
    }

    private string DemoRoot()
    {
        var root = Path.Combine(environment.ContentRootPath, "..", "fixtures", "orders");
        return Directory.Exists(root) ? root : Path.Combine(AppContext.BaseDirectory, "fixtures", "orders");
    }

    private static string DemoTree(Entry[] entries, string prefix)
    {
        using var tree = new MemoryStream();
        var groups = entries.Where(entry => entry.Path.StartsWith(prefix, StringComparison.Ordinal))
            .GroupBy(entry => entry.Path[prefix.Length..].Split('/')[0], StringComparer.Ordinal)
            .Select(group => (Name: group.Key, Directory: group.First().Path.Length != prefix.Length + group.Key.Length, First: group.First()))
            .OrderBy(group => group.Directory ? group.Name + "/" : group.Name, StringComparer.Ordinal);
        foreach (var group in groups)
        {
            var hash = group.Directory ? DemoTree(entries, $"{prefix}{group.Name}/") : group.First.Sha;
            tree.Write(StrictUtf8.GetBytes($"{(group.Directory ? "40000" : "100644")} {group.Name}\0"));
            tree.Write(Convert.FromHexString(hash));
        }
        return HashObject("tree", tree.ToArray());
    }

    private static async Task<SourceRevision> SelectAndRead(ImportTarget target, string sha, Entry[] entries,
        bool truncated, Func<Entry, CancellationToken, Task<byte[]>> read, Func<ImportProgress, Task> progress, CancellationToken ct)
    {
        var excluded = new Dictionary<string, (int Count, List<string> Paths)>();
        void Exclude(string reason, string path)
        {
            if (!excluded.TryGetValue(reason, out var group)) group = (0, []);
            if (group.Paths.Count < 8) group.Paths.Add(path);
            excluded[reason] = (group.Count + 1, group.Paths);
        }

        var selected = new List<(Entry Entry, string Language)>();
        var bytes = 0;
        foreach (var entry in entries.OrderBy(entry => Priority(entry.Path)).ThenBy(entry => entry.Path, StringComparer.Ordinal))
        {
            var language = Language(entry.Path);
            if (entry.Type != "blob" || entry.Mode is not ("100644" or "100755") || !SafePath(entry.Path))
                Exclude("Entrada especial ou caminho fora do formato aceito", entry.Path);
            else if (entry.Path.Split('/').Any(part => part is "node_modules" or "vendor" or "dist" or "coverage" or ".next"))
                Exclude("Dependências instaladas ou artefatos de build", entry.Path);
            else if (language is null)
                Exclude("Formato fora do recorte", entry.Path);
            else if (entry.Size > FileBytes)
                Exclude("Arquivo acima de 96 KiB", entry.Path);
            else if (selected.Count >= FileLimit || bytes + entry.Size > RevisionBytes)
                Exclude("Limite de 100 arquivos ou 3 MiB por revisão", entry.Path);
            else
            {
                selected.Add((entry, language));
                bytes += entry.Size;
            }
        }
        await progress(new("download", sha, 0, selected.Count));

        var files = new List<SourceFile>();
        var done = 0;
        foreach (var batch in selected.Chunk(6))
        {
            var blobs = await Task.WhenAll(batch.Select(candidate => read(candidate.Entry, ct)));
            for (var i = 0; i < batch.Length; i++)
            {
                var (entry, language) = batch[i];
                try
                {
                    var text = StrictUtf8.GetString(blobs[i]).TrimStart('\uFEFF').Replace("\r\n", "\n");
                    if (text.Contains('\0')) throw new DecoderFallbackException();
                    if (text.Length == 0) Exclude("Arquivo sem conteúdo textual", entry.Path);
                    else files.Add(new(entry.Path, text, entry.Sha, language));
                }
                catch (DecoderFallbackException)
                {
                    Exclude("Conteúdo binário ou codificação diferente de UTF-8", entry.Path);
                }
            }
            done += batch.Length;
            await progress(new("download", sha, done, selected.Count));
        }
        await progress(new("analysis", sha, done, selected.Count));
        return new(target.Repository, target.Url, sha, files.ToArray(),
            new(entries.Length, truncated, excluded.Select(pair => new CoverageGroup(pair.Key, pair.Value.Count, pair.Value.Paths.ToArray())).ToArray()));
    }

    private async Task<JsonDocument> GitHubJson(string url, string missing, string code, CancellationToken ct)
    {
        using var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, ct);
        if (response.StatusCode == HttpStatusCode.NotFound) throw new ImportProblem(code, missing);
        if (response.StatusCode == HttpStatusCode.Conflict)
            throw new ImportProblem("empty_repository", "O repositório ainda não tem um commit para importar.");
        if (response.StatusCode is HttpStatusCode.Forbidden or HttpStatusCode.TooManyRequests)
            throw new ImportProblem("github_limit", "O GitHub limitou as leituras públicas. Tente novamente mais tarde.");
        if (!response.IsSuccessStatusCode)
            throw new ImportProblem("github_error", $"O GitHub não respondeu à leitura (HTTP {(int)response.StatusCode}).");
        return JsonDocument.Parse(await ReadBounded(response.Content, 24 * 1024 * 1024, ct));
    }

    internal static async Task<byte[]> ReadBounded(HttpContent content, int limit, CancellationToken ct)
    {
        if (content.Headers.ContentLength > limit)
            throw new ImportProblem("oversized_response", "A resposta ultrapassou o limite de tamanho da importação.");
        await using var stream = await content.ReadAsStreamAsync(ct);
        using var output = new MemoryStream();
        var buffer = new byte[8192];
        int count;
        while ((count = await stream.ReadAsync(buffer, ct)) != 0)
        {
            if (output.Length + count > limit)
                throw new ImportProblem("oversized_response", "A resposta ultrapassou o limite de tamanho da importação.");
            output.Write(buffer, 0, count);
        }
        return output.ToArray();
    }

    private static int Priority(string path) => Path.GetFileName(path).Equals("README.md", StringComparison.OrdinalIgnoreCase)
        ? 0 : Language(path) switch { "typescript" or "csharp" => 1, "markdown" => 2, "text" => 3, _ => 4 };

    private static string? Language(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".ts" or ".tsx" => "typescript",
        ".cs" => "csharp",
        ".md" or ".mdx" or ".markdown" => "markdown",
        ".json" when Path.GetFileName(path) is "package.json" or "tsconfig.json" => "text",
        ".txt" or ".js" or ".jsx" or ".py" or ".sql" or ".yaml" or ".yml" or ".toml" or ".csproj" or ".props" or ".sln" => "text",
        _ => null
    };

    private static bool SafePath(string path) => path.Length <= 1024 && !path.Contains('\\') &&
        path.Split('/').All(part => part.Length > 0 && part is not "." and not ".." && !part.Any(char.IsControl));

    private static string ReadSha(JsonElement element)
    {
        var sha = element.GetString();
        return sha is { Length: 40 } && sha.All(Uri.IsHexDigit) ? sha.ToLowerInvariant() : throw new InvalidDataException("SHA inválido.");
    }

    public static string EncodePath(string path) => string.Join('/', path.Split('/').Select(Uri.EscapeDataString));

    private static string HashObject(string kind, byte[] content)
    {
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA1);
        hash.AppendData(Encoding.ASCII.GetBytes($"{kind} {content.Length}\0"));
        hash.AppendData(content);
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }
}
