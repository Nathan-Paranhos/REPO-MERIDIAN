using System.Data;
using System.Data.Common;
using Microsoft.Data.Sqlite;
using Npgsql;

namespace RepoMeridian;

internal sealed class ImportStore(IConfiguration config, IWebHostEnvironment environment, IHttpContextAccessor? http = null)
{
    private readonly string? postgres = config.GetConnectionString("Meridian");
    private readonly string local = Path.GetFullPath(config["Meridian:Database"] ??
        Path.Combine(environment.ContentRootPath, "..", ".local", "meridian.db"));

    internal string CurrentWorkspace => http?.HttpContext is { } context
        ? AccountApi.Current(context).WorkspaceId : AccountStore.Legacy;

    internal async Task<DbConnection> Open(CancellationToken ct)
    {
        DbConnection connection = string.IsNullOrWhiteSpace(postgres)
            ? new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = local }.ConnectionString)
            : new NpgsqlConnection(postgres);
        try { await connection.OpenAsync(ct); return connection; }
        catch { await connection.DisposeAsync(); throw; }
    }

    public async Task Initialize(CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(postgres)) Directory.CreateDirectory(Path.GetDirectoryName(local)!);
        await using var conn = await Open(ct);
        await using var cmd = Command(conn, """
            CREATE TABLE IF NOT EXISTS import_jobs (
              id TEXT PRIMARY KEY, status TEXT NOT NULL, created BIGINT NOT NULL, body TEXT NOT NULL,
              lease_until BIGINT NOT NULL DEFAULT 0, lease_token TEXT, attempt INTEGER NOT NULL DEFAULT 0,
              workspace_id TEXT NOT NULL DEFAULT 'legacy'
            );
            CREATE TABLE IF NOT EXISTS snapshots (
              id TEXT PRIMARY KEY, created BIGINT NOT NULL, body TEXT NOT NULL, workspace_id TEXT NOT NULL DEFAULT 'legacy'
            );
            CREATE TABLE IF NOT EXISTS import_outbox (
              id TEXT PRIMARY KEY, kind TEXT NOT NULL, created BIGINT NOT NULL, body TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS workspace_records (
              kind TEXT NOT NULL, scope_id TEXT NOT NULL, id TEXT NOT NULL, revision BIGINT NOT NULL,
              updated BIGINT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (kind, scope_id, id)
            );
            CREATE TABLE IF NOT EXISTS accounts (
              id TEXT PRIMARY KEY, username TEXT NOT NULL, normalized_name TEXT NOT NULL UNIQUE,
              password_hash TEXT NOT NULL, workspace_id TEXT NOT NULL UNIQUE, created BIGINT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS account_sessions (
              token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
              expires BIGINT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS account_sessions_expires ON account_sessions(expires);
            """);
        await cmd.ExecuteNonQueryAsync(ct);
        await EnsureWorkspaceColumn(conn, "import_jobs", ct);
        await EnsureWorkspaceColumn(conn, "snapshots", ct);
        await using var indexes = Command(conn, """
            CREATE UNIQUE INDEX IF NOT EXISTS active_import_by_workspace ON import_jobs (workspace_id)
              WHERE status IN ('queued', 'running');
            DROP INDEX IF EXISTS one_active_import;
            CREATE INDEX IF NOT EXISTS snapshots_by_workspace ON snapshots(workspace_id, created);
            """);
        await indexes.ExecuteNonQueryAsync(ct);
    }

    private static async Task EnsureWorkspaceColumn(DbConnection conn, string table, CancellationToken ct)
    {
        await using var schema = Command(conn, $"SELECT workspace_id FROM {table} WHERE 1=0");
        try { await schema.ExecuteScalarAsync(ct); }
        catch (Exception error) when (error is SqliteException { SqliteErrorCode: 1 } or PostgresException { SqlState: "42703" })
        {
            await using var migration = Command(conn, $"ALTER TABLE {table} ADD COLUMN workspace_id TEXT NOT NULL DEFAULT 'legacy'");
            try { await migration.ExecuteNonQueryAsync(ct); }
            catch (PostgresException conflict) when (conflict.SqlState == "42701") { }
            catch (SqliteException conflict) when (conflict.SqliteErrorCode == 1 &&
                conflict.Message.Contains("duplicate column name", StringComparison.OrdinalIgnoreCase)) { }
        }
    }

    public async Task<ImportJob> Enqueue(ImportTarget target, CancellationToken ct)
    {
        var job = new ImportJob(NewId(), target, "queued", "queued", null, null, null, null, null, null, null, 0, CurrentWorkspace);
        await using var conn = await Open(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        try
        {
            await using var cmd = Command(conn, """
                INSERT INTO import_jobs (id, status, created, body, workspace_id) VALUES (@id, 'queued', @created, @body, @workspace)
                """, tx, ("id", job.Id), ("created", Now()), ("body", Json.Write(job)), ("workspace", job.WorkspaceId));
            await cmd.ExecuteNonQueryAsync(ct);
            await AddEvent(conn, tx, "import.requested", new { job.Id, job.Target.Mode, job.Target.Repository, job.Target.Branch }, ct);
            await tx.CommitAsync(ct);
        }
        catch (Exception ex) when (ex is SqliteException { SqliteErrorCode: 19 } or PostgresException { SqlState: "23505" })
        {
            throw new ImportProblem("import_in_progress", "Já existe uma importação em andamento.");
        }
        return job;
    }

    public async Task<ImportJob?> Claim(CancellationToken ct)
    {
        var now = Now();
        var token = NewId();
        await using var conn = await Open(ct);
        await using var cmd = Command(conn, """
            UPDATE import_jobs
            SET status = 'running', lease_until = @lease, lease_token = @token, attempt = attempt + 1
            WHERE id = (
                SELECT id FROM import_jobs WHERE (status = 'queued' OR (status = 'running' AND lease_until < @now))
                    AND (workspace_id <> 'legacy' OR EXISTS (SELECT 1 FROM accounts WHERE workspace_id = 'legacy'))
                ORDER BY created LIMIT 1
            ) AND (status = 'queued' OR (status = 'running' AND lease_until < @now))
            RETURNING body, attempt, workspace_id
            """, null, ("now", now), ("lease", now + 150_000), ("token", token));
        await using var reader = await cmd.ExecuteReaderAsync(ct);
        if (!await reader.ReadAsync(ct)) return null;
        return Json.Read<ImportJob>(reader.GetString(0)) with
        {
            Status = "running", Stage = "resolve", LeaseToken = token, Attempt = reader.GetInt32(1),
            Sha = null, Done = null, Total = null, WorkspaceId = reader.GetString(2)
        };
    }

    public Task<ImportJob?> GetJob(string id, CancellationToken ct) =>
        Read<ImportJob>("SELECT body FROM import_jobs WHERE workspace_id = @workspace AND id = @id", id, ct);

    public Task<Snapshot?> Latest(CancellationToken ct) =>
        Read<Snapshot>("SELECT body FROM snapshots WHERE workspace_id = @workspace ORDER BY created DESC, id DESC LIMIT 1", null, ct);

    public Task<Snapshot?> GetSnapshot(string id, CancellationToken ct) =>
        Read<Snapshot>("SELECT body FROM snapshots WHERE workspace_id = @workspace AND id = @id", id, ct);

    public async Task Update(ImportJob job, CancellationToken ct)
    {
        await using var conn = await Open(ct);
        await using var cmd = Command(conn, """
            UPDATE import_jobs SET body = @body WHERE id = @id AND status = 'running' AND lease_token = @token
            """, null, ("body", Json.Write(job with { LeaseToken = null })), ("id", job.Id), ("token", job.LeaseToken!));
        if (await cmd.ExecuteNonQueryAsync(ct) != 1) throw new InvalidOperationException("Lease expired.");
    }

    public async Task Finish(ImportJob job, Snapshot? snapshot, CancellationToken ct)
    {
        await using var conn = await Open(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        await using var update = Command(conn, """
            UPDATE import_jobs SET status = @status, body = @body, lease_until = 0, lease_token = NULL
            WHERE id = @id AND status = 'running' AND lease_token = @token
            """, tx, ("status", job.Status), ("body", Json.Write(job with { LeaseToken = null })), ("id", job.Id), ("token", job.LeaseToken!));
        if (await update.ExecuteNonQueryAsync(ct) != 1) return;
        if (snapshot is not null)
        {
            await using var insert = Command(conn, "INSERT INTO snapshots (id, created, body, workspace_id) VALUES (@id, @created, @body, @workspace)",
                tx, ("id", snapshot.Id), ("created", Now()), ("body", Json.Write(snapshot)), ("workspace", job.WorkspaceId));
            await insert.ExecuteNonQueryAsync(ct);
        }
        await AddEvent(conn, tx, $"import.{job.Status}", new { job.Id, job.SnapshotId, job.Sha, job.ErrorCode }, ct);
        await tx.CommitAsync(ct);
    }

    private async Task<T?> Read<T>(string sql, string? id, CancellationToken ct) where T : class
    {
        await using var conn = await Open(ct);
        await using var cmd = id is null ? Command(conn, sql, null, ("workspace", CurrentWorkspace)) :
            Command(conn, sql, null, ("workspace", CurrentWorkspace), ("id", id));
        return await cmd.ExecuteScalarAsync(ct) is string body ? Json.Read<T>(body) : null;
    }

    private static async Task AddEvent(DbConnection conn, DbTransaction tx, string kind, object body, CancellationToken ct)
    {
        await using var cmd = Command(conn, "INSERT INTO import_outbox (id, kind, created, body) VALUES (@id, @kind, @created, @body)",
            tx, ("id", NewId()), ("kind", kind), ("created", Now()), ("body", Json.Write(body)));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    internal static DbCommand Command(DbConnection conn, string sql, DbTransaction? tx = null, params (string Name, object Value)[] parameters)
    {
        var command = conn.CreateCommand();
        command.CommandText = sql;
        command.Transaction = tx;
        foreach (var (name, value) in parameters)
        {
            var parameter = command.CreateParameter();
            parameter.ParameterName = name;
            parameter.DbType = value is long ? DbType.Int64 : DbType.String;
            parameter.Value = value;
            command.Parameters.Add(parameter);
        }
        return command;
    }

    public static string NewId() => Guid.NewGuid().ToString("N");
    private static long Now() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
}
