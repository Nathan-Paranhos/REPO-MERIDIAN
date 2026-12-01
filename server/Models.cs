using System.Text.Json;
using System.Text.Json.Serialization;

namespace RepoMeridian;

internal static class Json
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        MaxDepth = 128
    };

    public static string Write<T>(T value) => JsonSerializer.Serialize(value, Options);
    public static T Read<T>(string value) => JsonSerializer.Deserialize<T>(value, Options)
        ?? throw new InvalidDataException("Resposta vazia.");
}

internal sealed record ImportRequest(string? Url, string? Branch, string? Mode);
internal sealed record ImportTarget(string Mode, string Repository, string Branch, string? Url);
internal sealed record ImportJob(string Id, ImportTarget Target, string Status, string Stage, string? Sha,
    int? Done, int? Total, string? SnapshotId, string? ErrorCode, string? Error, string? LeaseToken, int Attempt,
    string WorkspaceId = AccountStore.Legacy);
internal sealed record ImportProgress(string Stage, string? Sha = null, int? Done = null, int? Total = null);
internal sealed record SourceFile(string Path, string Text, string Hash, string Language);
internal sealed record SourceRevision(string Repository, string? Url, string Sha, SourceFile[] Files, Inventory Inventory);
internal sealed record Inventory(int Entries, bool Truncated, CoverageGroup[] Excluded);
internal sealed record CoverageGroup(string Reason, int Count, string[] Paths);
internal sealed record AnalysisCoverage(int TypeScript, int Markdown, int Text, string[] Partial, string[] Limits, int CSharp = 0);
internal sealed record EvidenceRange(string Id, string Path, int StartLine, int EndLine, string State);
internal sealed record EvidenceFile(string Id, string Path, int StartLine, int EndLine, string State,
    string Sha, string BlobSha, string? Permalink, string[] Lines);
internal sealed record MapNode(string Id, string Label, string Kind, string State, string Description,
    string[] EvidenceIds, string ModuleId);
internal sealed record MapEdge(string Id, string Source, string Target, string Label, string State,
    string Description, string[] EvidenceIds);
internal sealed record MapView(MapNode[] Nodes, MapEdge[] Edges);
internal sealed record Divergence(string Id, string Title, string Description, string[] EvidenceIds);
internal sealed record Analysis(MapView Flow, MapView Topology, Divergence[] Divergences, EvidenceRange[] Evidence,
    AnalysisCoverage Coverage);
internal sealed record Snapshot(string Id, string Mode, string Repository, string Branch, string? Url, string Sha,
    DateTimeOffset ImportedAt, MapView Flow, MapView Topology, Divergence[] Divergences,
    Inventory Inventory, AnalysisCoverage Coverage, Dictionary<string, EvidenceFile> Evidence);
internal sealed class ImportProblem(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}
