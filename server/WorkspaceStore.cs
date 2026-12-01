using static RepoMeridian.ImportStore;

namespace RepoMeridian;

internal sealed record Stored<T>(string Id, long Revision, T Value);
internal sealed class WorkspaceProblem(string code, string message, int status = 400) : Exception(message)
{
    public string Code { get; } = code;
    public int Status { get; } = status;
}

internal sealed class WorkspaceStore(ImportStore database)
{
    public async Task<Stored<T>?> Get<T>(string kind, string scope, string id, CancellationToken ct)
    {
        await using var conn = await database.Open(ct);
        await using var command = Command(conn, """
            SELECT id, revision, body FROM workspace_records WHERE kind = @kind AND scope_id = @scope AND id = @id
            """, null, ("kind", kind), ("scope", scope), ("id", id));
        await using var row = await command.ExecuteReaderAsync(ct);
        return await row.ReadAsync(ct) ? new(row.GetString(0), row.GetInt64(1), Json.Read<T>(row.GetString(2))) : null;
    }

    public async Task<Stored<T>[]> List<T>(string kind, string scope, CancellationToken ct)
    {
        await using var conn = await database.Open(ct);
        await using var command = Command(conn, """
            SELECT id, revision, body FROM workspace_records
            WHERE kind = @kind AND scope_id = @scope ORDER BY updated DESC, id DESC LIMIT 100
            """, null, ("kind", kind), ("scope", scope));
        await using var rows = await command.ExecuteReaderAsync(ct);
        var records = new List<Stored<T>>();
        while (await rows.ReadAsync(ct))
            records.Add(new(rows.GetString(0), rows.GetInt64(1), Json.Read<T>(rows.GetString(2))));
        return records.ToArray();
    }

    public async Task<Stored<T>> Save<T>(string kind, string scope, string id, long revision, T value, CancellationToken ct)
    {
        await using var conn = await database.Open(ct);
        var sql = revision == 0 ? """
            INSERT INTO workspace_records (kind, scope_id, id, revision, updated, body)
            VALUES (@kind, @scope, @id, 1, @updated, @body) ON CONFLICT (kind, scope_id, id) DO NOTHING
            """ : """
            UPDATE workspace_records SET body = @body, updated = @updated, revision = revision + 1
            WHERE kind = @kind AND scope_id = @scope AND id = @id AND revision = @revision
            """;
        var fields = new List<(string, object)> {
            ("kind", kind), ("scope", scope), ("id", id), ("body", Json.Write(value)),
            ("updated", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds())
        };
        if (revision != 0) fields.Add(("revision", revision));
        await using var command = Command(conn, sql, null, fields.ToArray());
        if (await command.ExecuteNonQueryAsync(ct) != 1)
            throw new WorkspaceProblem("revision_conflict", "Este registro mudou em outra sessão. Abra novamente para carregar a versão atual.", 409);
        return new(id, revision + 1, value);
    }
}
