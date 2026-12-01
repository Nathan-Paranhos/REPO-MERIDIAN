using System.Text.RegularExpressions;

namespace RepoMeridian;

internal static partial class ImportInput
{
    [GeneratedRegex(@"\Ahttps://github\.com/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})/([a-zA-Z0-9_.-]{1,100})/?\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex GitHubUrl();

    public static ImportTarget Validate(ImportRequest request)
    {
        var branch = request.Branch?.Trim() ?? "";
        if (branch.Length is 0 or > 250 || branch == "@" || branch.StartsWith('-') ||
            branch.EndsWith('.') || branch.Contains("..") || branch.Contains("@{") ||
            branch.Split('/').Any(part => part.Length == 0 || part.StartsWith('.') || part.EndsWith(".lock", StringComparison.Ordinal)) ||
            branch.Any(character => char.IsControl(character) || char.IsWhiteSpace(character) || "~^:?*[\\".Contains(character)))
            throw new ImportProblem("invalid_branch", "Informe um nome de branch válido, como main.");

        if (request.Mode == "demo")
            return new ImportTarget("demo", "Orders Demo", branch, null);
        if (request.Mode != "github")
            throw new ImportProblem("invalid_mode", "Selecione GitHub público ou demonstração local.");

        var match = GitHubUrl().Match(request.Url?.Trim() ?? "");
        if (!match.Success)
            throw new ImportProblem("invalid_url", "Informe uma URL como https://github.com/organização/repositório.");
        var name = match.Groups[2].Value;
        if (name.EndsWith(".git", StringComparison.OrdinalIgnoreCase)) name = name[..^4];
        if (name is "" or "." or "..")
            throw new ImportProblem("invalid_url", "Informe a URL de um repositório público do GitHub.");
        var repository = $"{match.Groups[1].Value}/{name}";
        return new ImportTarget("github", repository, branch, $"https://github.com/{repository}");
    }
}
