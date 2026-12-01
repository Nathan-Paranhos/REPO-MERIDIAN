using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Identity;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Options;
using Npgsql;
using static RepoMeridian.ImportStore;

namespace RepoMeridian;

internal sealed record Account(string Id, string Username, string WorkspaceId);
internal sealed record AccessInput(string? Username, string? Password, string? LegacyCode = null);
internal sealed record AccountSession(Account Account, string Token);

internal sealed partial class AccountStore(ImportStore database, IConfiguration config, IWebHostEnvironment environment)
{
    public const string Legacy = "legacy";
    public static readonly TimeSpan Lifetime = TimeSpan.FromDays(7);
    private static readonly PasswordHasher<Account> Hasher = new(Options.Create(new PasswordHasherOptions { IterationCount = 210_000 }));
    private static readonly Lazy<string> Dummy = new(() => Hasher.HashPassword(new("", "", ""), NewToken()));
    private readonly string claimPath = Path.GetFullPath(config["Meridian:LegacyClaimPath"] ??
        Path.Combine(environment.ContentRootPath, "..", ".local", "legacy-claim.txt"));
    private readonly bool operatorConfigured = !string.IsNullOrWhiteSpace(config["Meridian:GitHubApp:PrivateKeyPath"]) ||
        !string.IsNullOrWhiteSpace(config["Meridian:InternalAi:CertificatePath"]);

    [GeneratedRegex("^[a-zA-Z0-9][a-zA-Z0-9._-]{2,39}$", RegexOptions.CultureInvariant)]
    private static partial Regex UsernamePattern();

    public async Task Initialize(CancellationToken ct)
    {
        if (!await CanClaim(ct) || File.Exists(claimPath)) return;
        Directory.CreateDirectory(Path.GetDirectoryName(claimPath)!);
        var mode = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None };
        if (!OperatingSystem.IsWindows()) mode.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        try
        {
            await using var file = new FileStream(claimPath, mode);
            await file.WriteAsync(Encoding.ASCII.GetBytes(NewToken()), ct);
        }
        catch (IOException) when (File.Exists(claimPath)) { }
    }

    public async Task<bool> LegacyAvailable(CancellationToken ct) => File.Exists(claimPath) && await CanClaim(ct);

    private async Task<bool> CanClaim(CancellationToken ct)
    {
        await using var conn = await database.Open(ct);
        await using var command = Command(conn, """
            SELECT CASE WHEN EXISTS (SELECT 1 FROM accounts WHERE workspace_id = 'legacy') THEN 0
            WHEN @operator = 'yes' OR EXISTS (SELECT 1 FROM snapshots WHERE workspace_id = 'legacy')
                OR EXISTS (SELECT 1 FROM import_jobs WHERE workspace_id = 'legacy')
                OR EXISTS (SELECT 1 FROM workspace_records WHERE kind = 'ai' AND
                    (scope_id = 'local' OR scope_id LIKE 'github:%' OR scope_id LIKE 'demo:%'))
            THEN 1 ELSE 0 END
            """, null, ("operator", operatorConfigured ? "yes" : "no"));
        return Convert.ToInt32(await command.ExecuteScalarAsync(ct)) == 1;
    }

    public async Task<AccountSession> Register(AccessInput input, CancellationToken ct)
    {
        var username = input.Username?.Trim() ?? "";
        if (!UsernamePattern().IsMatch(username))
            throw new WorkspaceProblem("invalid_username", "Use de 3 a 40 caracteres. Comece com letra ou número e use apenas letras, números, ponto, hífen ou sublinhado.");
        if (input.Password is not { Length: >= 10 and <= 128 } password || string.IsNullOrWhiteSpace(password))
            throw new WorkspaceProblem("invalid_password", "A senha precisa ter de 10 a 128 caracteres.");
        var workspace = NewId();
        var claim = input.LegacyCode?.Trim();
        if (!string.IsNullOrEmpty(claim))
        {
            if (claim.Length != 64 || !await LegacyAvailable(ct))
                throw new WorkspaceProblem("legacy_claim_invalid", "O código local está incorreto ou já foi usado.", 409);
            var stored = await File.ReadAllTextAsync(claimPath, ct);
            if (!CryptographicOperations.FixedTimeEquals(Digest(claim), Digest(stored.Trim())))
                throw new WorkspaceProblem("legacy_claim_invalid", "O código local está incorreto ou já foi usado.", 409);
            workspace = Legacy;
        }

        var user = new Account(NewId(), username, workspace);
        var hash = Hasher.HashPassword(user, password);
        await using var conn = await database.Open(ct);
        await using var tx = await conn.BeginTransactionAsync(ct);
        try
        {
            await using var insert = Command(conn, """
                INSERT INTO accounts (id, username, normalized_name, password_hash, workspace_id, created)
                VALUES (@id, @username, @name, @password, @workspace, @created)
                """, tx, ("id", user.Id), ("username", username), ("name", username.ToUpperInvariant()),
                ("password", hash), ("workspace", workspace), ("created", Utc()));
            await insert.ExecuteNonQueryAsync(ct);
            var session = await NewSession(conn, tx, user, ct);
            await tx.CommitAsync(ct);
            return session;
        }
        catch (Exception error) when (error is SqliteException { SqliteErrorCode: 19 } or PostgresException { SqlState: "23505" })
        {
            throw new WorkspaceProblem("account_conflict", "O nome de usuário ou o vínculo com o workspace já está em uso.", 409);
        }
    }

    public async Task<AccountSession> Login(AccessInput input, CancellationToken ct)
    {
        var username = input.Username?.Trim() ?? "";
        if (input.Password is not { Length: > 0 and <= 128 } password || !UsernamePattern().IsMatch(username))
            throw Unauthorized();
        await using var conn = await database.Open(ct);
        Account? user = null;
        string? hash = null;
        await using (var lookup = Command(conn, """
            SELECT id, username, workspace_id, password_hash FROM accounts WHERE normalized_name = @name
            """, null, ("name", username.ToUpperInvariant())))
        await using (var row = await lookup.ExecuteReaderAsync(ct))
        {
            if (await row.ReadAsync(ct))
            {
                user = new(row.GetString(0), row.GetString(1), row.GetString(2));
                hash = row.GetString(3);
            }
        }
        var result = Hasher.VerifyHashedPassword(user ?? new("", "", ""), hash ?? Dummy.Value, password);
        if (user is null || result == PasswordVerificationResult.Failed) throw Unauthorized();
        await using var tx = await conn.BeginTransactionAsync(ct);
        if (result == PasswordVerificationResult.SuccessRehashNeeded)
        {
            await using var update = Command(conn, "UPDATE accounts SET password_hash = @hash WHERE id = @id AND password_hash = @old",
                tx, ("hash", Hasher.HashPassword(user, password)), ("id", user.Id), ("old", hash!));
            await update.ExecuteNonQueryAsync(ct);
        }
        var session = await NewSession(conn, tx, user, ct);
        await tx.CommitAsync(ct);
        return session;
    }

    public async Task<Account?> Resolve(string? token, CancellationToken ct)
    {
        if (token is not { Length: 64 }) return null;
        await using var conn = await database.Open(ct);
        await using var query = Command(conn, """
            SELECT a.id, a.username, a.workspace_id FROM account_sessions s
            JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = @token AND s.expires > @now
            """, null, ("token", TokenHash(token)), ("now", Utc()));
        await using var row = await query.ExecuteReaderAsync(ct);
        return await row.ReadAsync(ct) ? new(row.GetString(0), row.GetString(1), row.GetString(2)) : null;
    }

    public async Task Revoke(string? token, CancellationToken ct)
    {
        if (token is not { Length: 64 }) return;
        await using var conn = await database.Open(ct);
        await using var cmd = Command(conn, "DELETE FROM account_sessions WHERE token_hash = @token", null, ("token", TokenHash(token)));
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static async Task<AccountSession> NewSession(System.Data.Common.DbConnection connection, System.Data.Common.DbTransaction tx,
        Account user, CancellationToken ct)
    {
        var token = NewToken();
        await using var cleanup = Command(connection, "DELETE FROM account_sessions WHERE expires <= @now", tx, ("now", Utc()));
        await cleanup.ExecuteNonQueryAsync(ct);
        await using var insert = Command(connection, "INSERT INTO account_sessions (token_hash, account_id, expires) VALUES (@token, @account, @expires)",
            tx, ("token", TokenHash(token)), ("account", user.Id), ("expires", DateTimeOffset.UtcNow.Add(Lifetime).ToUnixTimeMilliseconds()));
        await insert.ExecuteNonQueryAsync(ct);
        return new(user, token);
    }

    private static WorkspaceProblem Unauthorized() => new("invalid_credentials", "Usuário ou senha incorretos.", 401);
    private static byte[] Digest(string value) => SHA256.HashData(Encoding.UTF8.GetBytes(value));
    private static string TokenHash(string value) => Convert.ToHexStringLower(Digest(value));
    private static string NewToken() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
    private static long Utc() => DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
}
