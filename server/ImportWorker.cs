using System.Diagnostics;
using System.Text;

namespace RepoMeridian;

internal sealed class ImportWorker(ImportStore store, SourceReader source, IWebHostEnvironment environment,
    ILogger<ImportWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                var job = await store.Claim(stoppingToken);
                if (job is null) await Task.Delay(350, stoppingToken);
                else await Run(job, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
            catch (Exception ex)
            {
                logger.LogError("Falha ao processar a fila ({Type}).", ex.GetType().Name);
                await Task.Delay(1500, stoppingToken);
            }
        }
    }

    private async Task Run(ImportJob job, CancellationToken stoppingToken)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(100));
        var ct = timeout.Token;
        await store.Update(job, ct);
        Snapshot? snapshot = null;
        try
        {
            if (job.Attempt > 2) throw new ImportProblem("interrupted", "A importação foi interrompida repetidamente. Tente novamente.");
            var revision = await source.Read(job.Target, async progress =>
            {
                job = job with { Stage = progress.Stage, Sha = progress.Sha, Done = progress.Done, Total = progress.Total };
                await store.Update(job, ct);
            }, ct);
            var result = await Analyze(environment, revision.Files.Where(file => file.Language != "csharp").ToArray(), ct);
            if (revision.Files.Any(file => file.Language == "csharp"))
                result = CSharpAnalyzer.Merge(revision.Files, result, ct);
            job = job with { Stage = "validate" };
            await store.Update(job, ct);
            snapshot = Validate(revision, job.Target, result);
            job = job with { Status = "completed", Stage = "completed", SnapshotId = snapshot.Id };
        }
        catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { return; }
        catch (Exception ex)
        {
            var (code, message) = ex switch
            {
                ImportProblem problem => (problem.Code, problem.Message),
                OperationCanceledException => ("timeout", "A importação excedeu o tempo disponível. Tente novamente."),
                HttpRequestException => ("network", "Não foi possível conectar ao GitHub. Tente novamente."),
                _ => ("import_failed", "A importação falhou durante a leitura ou análise. Tente novamente.")
            };
            logger.LogWarning("Importação {Job} falhou em {Stage} ({Code}/{Type}).", job.Id, job.Stage, code, ex.GetType().Name);
            job = job with { Status = "failed", ErrorCode = code, Error = message };
        }
        await store.Finish(job, snapshot, stoppingToken);
    }

    internal static async Task<Analysis> Analyze(IWebHostEnvironment environment, SourceFile[] files, CancellationToken ct)
    {
        var worker = Path.GetFullPath(Path.Combine(environment.ContentRootPath, "..", "analyzer", "worker.mjs"));
        if (!File.Exists(worker)) worker = Path.Combine(AppContext.BaseDirectory, "analyzer", "worker.mjs");
        var startInfo = new ProcessStartInfo("node")
        {
            UseShellExecute = false, RedirectStandardInput = true, RedirectStandardOutput = true,
            RedirectStandardError = true, CreateNoWindow = true,
            StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8
        };
        startInfo.ArgumentList.Add("--max-old-space-size=384");
        startInfo.ArgumentList.Add(worker);
        using var process = Process.Start(startInfo) ?? throw new InvalidOperationException("Worker indisponível.");
        using var registration = ct.Register(() => { try { if (!process.HasExited) process.Kill(); } catch (InvalidOperationException) { } });
        var output = process.StandardOutput.ReadToEndAsync(ct);
        var error = process.StandardError.ReadToEndAsync(ct);
        await process.StandardInput.WriteAsync(Json.Write(files).AsMemory(), ct);
        process.StandardInput.Close();
        await process.WaitForExitAsync(ct);
        await error;
        if (process.ExitCode != 0) throw new ImportProblem("analysis_failed", "O analisador estrutural não conseguiu ler este snapshot.");
        return Json.Read<Analysis>(await output);
    }

    private static Snapshot Validate(SourceRevision source, ImportTarget target, Analysis analysis)
    {
        string[] states = ["observed", "documented", "inferred", "unverified", "test"];
        var files = source.Files.ToDictionary(file => file.Path, file =>
            (file.Hash, Lines: (file.Text.EndsWith('\n') ? file.Text[..^1] : file.Text).Split('\n')));
        var evidence = new Dictionary<string, EvidenceFile>();
        foreach (var range in analysis.Evidence)
        {
            if (!files.TryGetValue(range.Path, out var file) || !states.Contains(range.State) ||
                range.StartLine < 1 || range.EndLine < range.StartLine || range.EndLine > file.Lines.Length ||
                range.EndLine - range.StartLine >= 40)
                throw new InvalidDataException("Intervalo de evidência inválido.");
            var permalink = source.Url is null ? null :
                $"{source.Url}/blob/{source.Sha}/{SourceReader.EncodePath(range.Path)}#L{range.StartLine}-L{range.EndLine}";
            evidence.Add(range.Id, new(range.Id, range.Path, range.StartLine, range.EndLine, range.State, source.Sha,
                file.Hash, permalink, file.Lines[(range.StartLine - 1)..range.EndLine]));
        }

        bool References(string[] ids) => ids.Length > 0 && ids.All(evidence.ContainsKey);
        var modules = analysis.Topology.Nodes.Select(node => node.Id).ToHashSet();
        foreach (var view in new[] { analysis.Topology, analysis.Flow })
        {
            var nodes = view.Nodes.ToDictionary(node => node.Id);
            if (nodes.Values.Any(node => !References(node.EvidenceIds) || !states.Contains(node.State) || !modules.Contains(node.ModuleId)) ||
                view.Edges.Select(edge => edge.Id).Distinct().Count() != view.Edges.Length ||
                view.Edges.Any(edge => !nodes.ContainsKey(edge.Source) || !nodes.ContainsKey(edge.Target) ||
                    !References(edge.EvidenceIds) || !states.Contains(edge.State)))
                throw new InvalidDataException("Grafo contém referência inválida.");
        }
        if (analysis.Divergences.Any(item => !References(item.EvidenceIds) ||
            !item.EvidenceIds.Any(id => evidence[id].State == "observed") ||
            !item.EvidenceIds.Any(id => evidence[id].State == "documented")))
            throw new InvalidDataException("Divergência sem as duas fontes.");

        return new(ImportStore.NewId(), target.Mode, source.Repository, target.Branch, source.Url, source.Sha, DateTimeOffset.UtcNow,
            analysis.Flow, analysis.Topology, analysis.Divergences, source.Inventory, analysis.Coverage, evidence);
    }
}
