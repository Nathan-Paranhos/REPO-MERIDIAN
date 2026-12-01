using Microsoft.AspNetCore.Builder;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using RepoMeridian;

internal static class AccountChecks
{
    public static async Task Run()
    {
        var temp = Directory.CreateTempSubdirectory("repomeridian-account-");
        try
        {
            var databasePath = Path.Join(temp.FullName, "previous.db");
            var claimPath = Path.Join(temp.FullName, "claim.txt");
            await using (var previous = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = databasePath }.ConnectionString))
            {
                await previous.OpenAsync();
                await using var seed = previous.CreateCommand();
                seed.CommandText = """
                    CREATE TABLE snapshots (id TEXT PRIMARY KEY, created BIGINT NOT NULL, body TEXT NOT NULL);
                    INSERT INTO snapshots VALUES ('previous', 1, '{"id":"previous"}');
                    """;
                await seed.ExecuteNonQueryAsync();
            }
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = temp.FullName });
            builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Meridian:Database"] = databasePath,
                ["Meridian:LegacyClaimPath"] = claimPath,
                ["ConnectionStrings:Meridian"] = ""
            });
            var database = new ImportStore(builder.Configuration, builder.Environment);
            await database.Initialize(default);
            Require((await database.Latest(default))?.Id == "previous", "Snapshot from the old schema remains in the legacy workspace.");
            var accounts = new AccountStore(database, builder.Configuration, builder.Environment);
            await accounts.Initialize(default);
            Require(await accounts.LegacyAvailable(default), "A migrated workspace has an operator claim code.");
            var user = new AccessInput("old-workspace", "migration-test-password", await File.ReadAllTextAsync(claimPath));
            await RejectClaim(accounts, user with { LegacyCode = new string('0', 64) });
            var session = await accounts.Register(user, default);
            Require(session.Account.WorkspaceId == AccountStore.Legacy, "Valid claim attaches the existing workspace.");
            var restarted = new AccountStore(new ImportStore(builder.Configuration, builder.Environment), builder.Configuration, builder.Environment);
            Require(await restarted.Resolve(session.Token, default) == session.Account, "Session persists when the store is reopened.");
            await RejectClaim(restarted, user with { Username = "second-operator" });
            Require(!await restarted.LegacyAvailable(default), "The operator claim is single-use.");
            Console.WriteLine("Account checks passed. SQLite migration, operator claim and persistent session.");
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            temp.Delete(recursive: true);
        }
    }

    private static async Task RejectClaim(AccountStore store, AccessInput input)
    {
        try { await store.Register(input, default); }
        catch (WorkspaceProblem failure) when (failure.Code == "legacy_claim_invalid") { return; }
        throw new InvalidOperationException("Invalid or reused operator claim was accepted.");
    }

    private static void Require(bool condition, string description)
    {
        if (!condition) throw new InvalidOperationException(description);
    }
}
