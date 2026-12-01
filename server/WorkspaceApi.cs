using System.Text;
using System.Text.Json;

namespace RepoMeridian;

internal static class WorkspaceApi
{
    public static void MapWorkspace(this WebApplication app)
    {
        var workspace = app.MapGroup("/api/workspace");
        workspace.AddEndpointFilter(async (context, next) =>
        {
            var request = context.HttpContext.Request;
            if (!HttpMethods.IsGet(request.Method) && request.Headers["X-RepoMeridian"] != "1")
                return Problem("client_required", "Use a interface local do RepoMeridian.", 403);
            try { return await next(context); }
            catch (WorkspaceProblem failure) { return Problem(failure.Code, failure.Message, failure.Status); }
            catch (ImportProblem failure) { return Problem(failure.Code, failure.Message, 502); }
            catch (GitHubFailure failure) { return Problem("github_app_request",
                $"O GitHub recusou a consulta (HTTP {failure.Status}). Confira a instalação e as permissões do GitHub App.", 502); }
            catch (JsonException) { return Problem("external_response", "O serviço externo retornou um resultado inválido.", 502); }
            catch (HttpRequestException) { return Problem("source_network", "Não foi possível abrir a fonte fixada no commit.", 502); }
            catch (OperationCanceledException) when (!context.HttpContext.RequestAborted.IsCancellationRequested)
            {
                return Problem("source_timeout", "O serviço externo excedeu o tempo de resposta.", 504);
            }
        });
        workspace.MapGet("/ai", async (string? snapshot, ImportStore imports, AiWorkspace ai, CancellationToken ct) =>
            await ai.Show(snapshot is null ? null : await GetSnapshot(snapshot, imports, ct), ct));
        workspace.MapPut("/ai", async (string? snapshot, AiProfileInput input, ImportStore imports, AiWorkspace ai, CancellationToken ct) =>
            await ai.Save(snapshot is null ? null : await GetSnapshot(snapshot, imports, ct), input, ct));

        var project = workspace.MapGroup("/snapshots/{snapshotId}");
        project.MapGet("/github", async (string snapshotId, ImportStore imports, GitHubApp github, CancellationToken ct) =>
            github.Describe(await GetSnapshot(snapshotId, imports, ct)));
        project.MapPost("/assist", async (string snapshotId, AssistInput input, ImportStore imports, AiWorkspace ai, CancellationToken ct) =>
            await ai.Ask(await GetSnapshot(snapshotId, imports, ct), input, ct));
        project.MapGet("/ideas", async (string snapshotId, ImportStore imports, ReviewWorkspace projects, CancellationToken ct) =>
            await projects.Ideas(await GetSnapshot(snapshotId, imports, ct), ct));
        project.MapPost("/ideas", async (string snapshotId, IdeaInput input, ImportStore imports, ReviewWorkspace projects, CancellationToken ct) =>
            await projects.SaveIdea(await GetSnapshot(snapshotId, imports, ct), input, ct));
        project.MapGet("/proposals", async (string snapshotId, ImportStore imports, ReviewWorkspace projects, CancellationToken ct) =>
            await projects.Proposals(await GetSnapshot(snapshotId, imports, ct), ct));
        project.MapPost("/proposals", async (string snapshotId, ProposalInput input, ImportStore imports, ReviewWorkspace projects, CancellationToken ct) =>
            Present(await projects.Create(await GetSnapshot(snapshotId, imports, ct), input, ct)));
        project.MapGet("/proposals/{id}", async (string snapshotId, string id, ImportStore imports, ReviewWorkspace projects, CancellationToken ct) =>
            Present(await projects.Get(await GetSnapshot(snapshotId, imports, ct), id, ct)));
        project.MapPut("/proposals/{id}", async (string snapshotId, string id, ProposalCommand input, ImportStore imports,
            ReviewWorkspace projects, DraftPublisher publisher, CancellationToken ct) =>
        {
            var snapshot = await GetSnapshot(snapshotId, imports, ct);
            if (input.Action == "prepare") await publisher.CheckPreparation(snapshot, id, input.Revision, ct);
            return Present(await projects.Change(snapshot, id, input, ct));
        });
        project.MapPost("/proposals/{id}/publication/plan", async (string snapshotId, string id, ImportStore imports,
            DraftPublisher publisher, CancellationToken ct) =>
            await publisher.Plan(await GetSnapshot(snapshotId, imports, ct), id, ct));
        project.MapPost("/proposals/{id}/publication", async (string snapshotId, string id, PublishInput input, ImportStore imports,
            DraftPublisher publisher, CancellationToken ct) =>
            Present(await publisher.Publish(await GetSnapshot(snapshotId, imports, ct), id, input, ct)));
        project.MapGet("/proposals/{id}/patch", async (string snapshotId, string id, string? hash, ImportStore imports,
            ReviewWorkspace projects, CancellationToken ct) =>
        {
            var snapshot = await GetSnapshot(snapshotId, imports, ct);
            var proposal = await projects.Get(snapshot, id, ct);
            if (proposal.Value.Stage != "export-approved" && proposal.Value.Publication?.ExportApproved != true ||
                 hash is null || hash != proposal.Value.DiffHash)
                return Problem("export_not_approved", "A exportação deste diff precisa ser autorizada.", 403);
            return Results.File(Encoding.UTF8.GetBytes(ReviewWorkspace.Diff(proposal.Value)), "text/x-diff; charset=utf-8",
                $"repomeridian-{snapshot.Sha[..9]}-{proposal.Id[..8]}.patch");
        });
    }

    private static async Task<Snapshot> GetSnapshot(string id, ImportStore imports, CancellationToken ct) =>
        await imports.GetSnapshot(id, ct) ?? throw new WorkspaceProblem("snapshot_missing", "Snapshot não encontrado.", 404);

    private static object Present(Stored<Proposal> proposal) => new
    {
        proposal.Id, proposal.Revision, proposal.Value, Diff = ReviewWorkspace.Diff(proposal.Value)
    };

    private static IResult Problem(string code, string error, int status) => Results.Json(new { code, error }, statusCode: status);
}
