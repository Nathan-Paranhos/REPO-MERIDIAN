using System.Security.Cryptography;
using System.Text;

namespace RepoMeridian;

internal sealed record IdeaInput(string? Title, string? Hypothesis, string? Keep, string? Test, string[]? EvidenceIds);
internal sealed record Idea(string Title, string Hypothesis, string Keep, string Test, string[] EvidenceIds, DateTimeOffset CreatedAt);
internal sealed record ProposalInput(string? Title, string? EvidenceId, string? IdeaId);
internal sealed record ProposalCommand(string? Action, long Revision, string? Content, string? DiffHash);
internal sealed record Proposal(string Title, string EvidenceId, string Path, string BlobSha, string? IdeaId, string Stage,
    string? Original = null, string? Content = null, string? DiffHash = null, DraftPublication? Publication = null);

internal sealed class ReviewWorkspace(WorkspaceStore records, SourceReader source)
{
    public Task<Stored<Idea>[]> Ideas(Snapshot snapshot, CancellationToken ct) => records.List<Idea>("idea", snapshot.Id, ct);

    public Task<Stored<Idea>> SaveIdea(Snapshot snapshot, IdeaInput input, CancellationToken ct) =>
        records.Save("idea", snapshot.Id, ImportStore.NewId(), 0, new Idea(
            Text(input.Title, "Informe o título da ideia.", 120),
            Text(input.Hypothesis, "Descreva a hipótese ou o problema.", 3000),
            Text(input.Keep, "Descreva a opção de manter.", 1500, optional: true),
            Text(input.Test, "Informe um teste ou verificação.", 1500, optional: true),
            References(snapshot, input.EvidenceIds, 8), DateTimeOffset.UtcNow), ct);

    public async Task<Stored<Proposal>[]> Proposals(Snapshot snapshot, CancellationToken ct) =>
        (await records.List<Proposal>("proposal", snapshot.Id, ct))
            .Select(item => item with { Value = item.Value with { Original = null, Content = null } }).ToArray();

    public async Task<Stored<Proposal>> Get(Snapshot snapshot, string id, CancellationToken ct) =>
        await records.Get<Proposal>("proposal", snapshot.Id, id, ct) ??
        throw new WorkspaceProblem("proposal_missing", "Proposta inexistente neste snapshot.", 404);

    public async Task<Stored<Proposal>> Create(Snapshot snapshot, ProposalInput input, CancellationToken ct)
    {
        var idea = input.IdeaId is null ? null : (await records.Get<Idea>("idea", snapshot.Id, input.IdeaId, ct)
            ?? throw new WorkspaceProblem("idea_missing", "Ideia inexistente neste snapshot.", 404)).Value;
        var id = idea is null ? ImportStore.NewId() : input.IdeaId!;
        if (idea is not null && await records.Get<Proposal>("proposal", snapshot.Id, id, ct) is { } prior)
            return prior;
        var evidence = Evidence(snapshot, input.EvidenceId);
        var title = Text(input.Title ?? idea?.Title ?? $"Editar {Path.GetFileName(evidence.Path)}", "Informe o título da proposta.", 120);
        return await records.Save("proposal", snapshot.Id, id, 0,
            new Proposal(title, evidence.Id, evidence.Path, evidence.BlobSha, input.IdeaId, "proposed"), ct);
    }

    public async Task<Stored<Proposal>> Change(Snapshot snapshot, string id, ProposalCommand input, CancellationToken ct)
    {
        var current = await Get(snapshot, id, ct);
        if (current.Revision != input.Revision)
            throw new WorkspaceProblem("revision_conflict", "A edição mudou em outra sessão. Abra a proposta novamente.", 409);
        var proposal = current.Value;
        var next = (input.Action, proposal.Stage) switch
        {
            ("prepare", "proposed") => await Prepare(snapshot, proposal, ct),
            ("save", "editing") => proposal with { Content = UpdatedText(input.Content, proposal.Original!) },
            ("review", "editing") => Review(snapshot, proposal, input.Content),
            ("approve-export", "review") when input.DiffHash == proposal.DiffHash => proposal with { Stage = "export-approved" },
            ("reopen", "review" or "export-approved") => proposal with { Stage = "editing", DiffHash = null },
            _ => throw new WorkspaceProblem("invalid_transition", "A etapa ou o hash da proposta mudou. Confira a revisão antes de prosseguir.", 409)
        };
        return await records.Save("proposal", snapshot.Id, id, current.Revision, next, ct);
    }

    public static string Diff(Proposal proposal) =>
        proposal.Original is null || proposal.Content is null ? "" :
            UnifiedPatch.Create(proposal.Path, proposal.Original, proposal.Content);

    public static string Text(string? input, string reason, int limit, bool optional = false)
    {
        var text = input?.Trim() ?? "";
        if (!optional && text.Length == 0) throw new WorkspaceProblem("missing_text", reason);
        if (text.Length > limit) throw new WorkspaceProblem("text_limit", $"O limite deste campo é de {limit} caracteres.");
        return text;
    }

    public static string[] References(Snapshot snapshot, string[]? ids, int max)
    {
        ids ??= [];
        if (ids.Length > max) throw new WorkspaceProblem("evidence_limit", $"Selecione até {max} evidências.");
        foreach (var id in ids) Evidence(snapshot, id);
        return ids.Distinct().ToArray();
    }

    private static EvidenceFile Evidence(Snapshot snapshot, string? id) =>
        id is not null && snapshot.Evidence.TryGetValue(id, out var evidence) ? evidence :
            throw new WorkspaceProblem("evidence_missing", "Selecione uma evidência deste snapshot.", 404);

    private async Task<Proposal> Prepare(Snapshot snapshot, Proposal proposed, CancellationToken ct)
    {
        var original = await source.ReadForEdit(snapshot, Evidence(snapshot, proposed.EvidenceId), ct);
        return proposed with { Stage = "editing", Original = original, Content = original };
    }

    private static Proposal Review(Snapshot snapshot, Proposal proposal, string? selected)
    {
        var next = proposal with { Content = UpdatedText(selected, proposal.Original!) };
        var diff = Diff(next);
        if (diff.Length == 0) throw new WorkspaceProblem("empty_diff", "Altere o arquivo antes de enviar para revisão.");
        var hash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(snapshot.Sha + "\0" + diff)));
        return next with { Stage = "review", DiffHash = hash };
    }

    private static string UpdatedText(string? content, string original)
    {
        if (content is null || content.Contains('\0') || Encoding.UTF8.GetByteCount(content) > 96 * 1024)
            throw new WorkspaceProblem("invalid_content", "A edição deve ser texto UTF-8 com até 96 KiB.");
        var normalized = content.Replace("\r\n", "\n").Replace("\r", "\n");
        if (normalized == original.Replace("\r\n", "\n").Replace("\r", "\n")) return original;
        var result = original.Contains("\r\n") && !original.Replace("\r\n", "").Contains('\n')
            ? normalized.Replace("\n", "\r\n") : normalized;
        if (Encoding.UTF8.GetByteCount(result) > 96 * 1024)
            throw new WorkspaceProblem("invalid_content", "A edição com as quebras de linha da fonte ultrapassa 96 KiB.");
        return result;
    }
}

internal static class UnifiedPatch
{
    private sealed record Line(string Text, bool Newline);

    public static string Create(string path, string original, string updated)
    {
        if (original == updated) return "";
        var before = Lines(original);
        var after = Lines(updated);
        var prefix = 0;
        while (prefix < Math.Min(before.Length, after.Length) && before[prefix] == after[prefix]) prefix++;
        var suffix = 0;
        while (suffix < Math.Min(before.Length, after.Length) - prefix && before[^(suffix + 1)] == after[^(suffix + 1)]) suffix++;
        var start = Math.Max(0, prefix - 3);
        var context = Math.Min(suffix, 3);
        var oldCount = before.Length - suffix + context - start;
        var newCount = after.Length - suffix + context - start;
        var patch = new StringBuilder()
            .Append("--- ").Append(PathLabel("a/" + path)).Append('\n')
            .Append("+++ ").Append(PathLabel("b/" + path)).Append('\n')
            .Append($"@@ -{start + (oldCount == 0 ? 0 : 1)},{oldCount} +{start + (newCount == 0 ? 0 : 1)},{newCount} @@\n");
        Block(' ', before[start..prefix]);
        Block('-', before[prefix..(before.Length - suffix)]);
        Block('+', after[prefix..(after.Length - suffix)]);
        Block(' ', before[(before.Length - suffix)..(before.Length - suffix + context)]);
        return patch.ToString();

        void Block(char symbol, Line[] lines)
        {
            foreach (var line in lines)
            {
                patch.Append(symbol).Append(line.Text).Append('\n');
                if (!line.Newline) patch.Append("\\ No newline at end of file\n");
            }
        }
    }

    private static Line[] Lines(string text)
    {
        if (text.Length == 0) return [];
        var lines = text.Split('\n');
        return text.EndsWith('\n')
            ? lines[..^1].Select(value => new Line(value, true)).ToArray()
            : lines.Select((value, index) => new Line(value, index < lines.Length - 1)).ToArray();
    }

    private static string PathLabel(string path)
    {
        if (path.All(character => character is > ' ' and < '\u007f' and not '"' and not '\\')) return path;
        var result = new StringBuilder("\"");
        foreach (var value in Encoding.UTF8.GetBytes(path))
        {
            if (value is (byte)'"' or (byte)'\\') result.Append('\\').Append((char)value);
            else if (value is >= 32 and < 127) result.Append((char)value);
            else result.Append('\\').Append(Convert.ToString(value, 8).PadLeft(3, '0'));
        }
        return result.Append('"').ToString();
    }
}
