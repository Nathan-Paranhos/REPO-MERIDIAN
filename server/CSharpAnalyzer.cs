using System.Security.Cryptography;
using System.Text;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace RepoMeridian;

internal sealed class CSharpAnalyzer(CancellationToken ct)
{
    private const int NodeLimit = 1100;
    private const int EdgeLimit = 3000;
    private static readonly Dictionary<string, string> HttpMethods = new(StringComparer.Ordinal)
    {
        ["MapGet"] = "GET", ["MapPost"] = "POST", ["MapPut"] = "PUT", ["MapPatch"] = "PATCH", ["MapDelete"] = "DELETE"
    };
    private static readonly Lazy<MetadataReference[]> Framework = new(() =>
        ((string?)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES") ?? "").Split(Path.PathSeparator)
        .Where(path => Path.GetFileName(path) is "netstandard.dll" ||
            Path.GetFileName(path).StartsWith("System.", StringComparison.Ordinal) ||
            Path.GetFileName(path).StartsWith("Microsoft.AspNetCore", StringComparison.Ordinal) ||
            Path.GetFileName(path).StartsWith("Microsoft.Extensions", StringComparison.Ordinal))
        .Select(path => MetadataReference.CreateFromFile(path)).ToArray());
    private readonly Dictionary<string, MapNode> types = new(StringComparer.Ordinal);
    private readonly Dictionary<string, MapNode> code = new(StringComparer.Ordinal);
    private readonly Dictionary<string, MapEdge> topology = new(StringComparer.Ordinal);
    private readonly Dictionary<string, MapEdge> flow = new(StringComparer.Ordinal);
    private readonly Dictionary<string, EvidenceRange> evidence = new(StringComparer.Ordinal);
    private readonly HashSet<string> limits = new(StringComparer.Ordinal);
    private readonly Dictionary<SyntaxTree, int[]> lines = new();
    private readonly Dictionary<SyntaxTree, MapNode> files = new();

    public static Analysis Merge(SourceFile[] files, Analysis initial, CancellationToken ct) =>
        new CSharpAnalyzer(ct).Analyze(files, initial);

    private Analysis Analyze(SourceFile[] sources, Analysis initial)
    {
        var inputs = sources.Where(file => file.Language == "csharp").ToArray();
        var trees = inputs.Select(file => CSharpSyntaxTree.ParseText(file.Text, path: file.Path, cancellationToken: ct)).ToArray();
        var readable = trees.Where(tree => !tree.GetDiagnostics(ct).Any(item => item.Severity == DiagnosticSeverity.Error)).ToArray();
        var partial = trees.Except(readable).Select(tree => tree.FilePath).ToArray();
        foreach (var tree in trees)
        {
            var text = tree.GetText(ct).ToString();
            lines[tree] = [0, .. text.Select((character, index) => (character, index))
                .Where(item => item.character == '\n' && item.index + 1 < text.Length).Select(item => item.index + 1)];
            if (partial.Contains(tree.FilePath)) FileNode(tree, true);
        }

        // Use only the app's trusted framework metadata. MSBuild, package restores and generators from the source are never invoked.
        var defaults = ImplicitUsings(sources);
        var compilation = CSharpCompilation.Create("Snapshot",
            defaults is null ? readable : [.. readable, defaults], Framework.Value,
            new CSharpCompilationOptions(OutputKind.ConsoleApplication));
        var contexts = readable.Select(tree => (Root: tree.GetRoot(ct), Model: compilation.GetSemanticModel(tree))).ToArray();
        foreach (var (root, _) in contexts)
        {
            foreach (var declaration in root.DescendantNodes().OfType<BaseTypeDeclarationSyntax>())
            {
                ct.ThrowIfCancellationRequested();
                TypeNode(declaration);
            }
            if (root.ChildNodes().OfType<GlobalStatementSyntax>().Any()) FileNode(root.SyntaxTree);
        }
        foreach (var (root, model) in contexts) Index(root, model);
        foreach (var (root, model) in contexts)
        {
            foreach (var call in root.ChildNodes().OfType<GlobalStatementSyntax>()
                .SelectMany(statement => statement.DescendantNodes().OfType<InvocationExpressionSyntax>()))
            {
                ct.ThrowIfCancellationRequested();
                Route(call, FileNode(root.SyntaxTree), model);
            }
        }
        foreach (var (root, model) in contexts) Connect(root, model);
        var cited = code.Values.Concat(types.Values).SelectMany(node => node.EvidenceIds)
            .Concat(flow.Values.Concat(topology.Values).SelectMany(edge => edge.EvidenceIds)).ToHashSet();

        return initial with
        {
            Flow = new([.. initial.Flow.Nodes, .. code.Values], [.. initial.Flow.Edges, .. flow.Values]),
            Topology = new([.. initial.Topology.Nodes, .. types.Values], [.. initial.Topology.Edges, .. topology.Values]),
            Evidence = [.. initial.Evidence, .. evidence.Values.Where(range => cited.Contains(range.Id))],
            Coverage = initial.Coverage with
            {
                CSharp = inputs.Length, Partial = [.. initial.Coverage.Partial, .. partial],
                Limits = [.. initial.Coverage.Limits, .. limits]
            }
        };
    }

    private static SyntaxTree? ImplicitUsings(SourceFile[] sources)
    {
        var manifests = sources.Where(file => file.Path.EndsWith(".csproj", StringComparison.OrdinalIgnoreCase) ||
            file.Path.EndsWith("Directory.Build.props", StringComparison.OrdinalIgnoreCase)).ToArray();
        if (!manifests.Any(file => file.Text.Contains("<ImplicitUsings>enable</ImplicitUsings>", StringComparison.OrdinalIgnoreCase)))
            return null;
        const string system = """
            global using System; global using System.Collections.Generic; global using System.IO;
            global using System.Linq; global using System.Net.Http;
            global using System.Threading; global using System.Threading.Tasks;
            """;
        const string aspnet = """
            global using Microsoft.AspNetCore.Builder; global using Microsoft.AspNetCore.Hosting;
            global using Microsoft.AspNetCore.Http; global using Microsoft.AspNetCore.Routing;
            global using Microsoft.Extensions.Configuration; global using Microsoft.Extensions.DependencyInjection;
            global using Microsoft.Extensions.Hosting; global using Microsoft.Extensions.Logging;
            """;
        return CSharpSyntaxTree.ParseText(manifests.Any(file => file.Text.Contains("Microsoft.NET.Sdk.Web", StringComparison.Ordinal))
            ? system + "\n" + aspnet : system);
    }

    private void Index(SyntaxNode root, SemanticModel model)
    {
        foreach (var node in root.DescendantNodes())
        {
            ct.ThrowIfCancellationRequested();
            if (node is UsingDirectiveSyntax { Name: { } name } use && use.Alias is null)
            {
                var imported = name.ToString();
                if (!imported.StartsWith("System", StringComparison.Ordinal) &&
                    !imported.StartsWith("Microsoft.", StringComparison.Ordinal) &&
                    model.GetSymbolInfo(name, ct).Symbol is null)
                {
                    var origin = FileNode(root.SyntaxTree);
                    var proof = Cite(name, origin.State);
                    var external = AddNode(types, Hash("namespace", imported), Short(imported), "dependency", "unverified",
                        "O arquivo declara este namespace. A declaração ou dependência ficou sem resolução neste snapshot.", [proof]);
                    Edge(topology, origin, external, "Declara using", "Namespace declarado no arquivo de origem.", [proof], "unverified");
                }
            }

            if (node is not (MethodDeclarationSyntax or ConstructorDeclarationSyntax or LocalFunctionStatementSyntax) ||
                OwningModule(node) is not { } module) continue;
            if (node is MethodDeclarationSyntax method)
                Routine(method, module, method.Identifier.ValueText, method.Identifier.Span, "Método declarado no arquivo.");
            else if (node is ConstructorDeclarationSyntax constructor)
                Routine(constructor, module, constructor.Identifier.ValueText, constructor.Identifier.Span, "Construtor declarado no arquivo.");
            else if (node is LocalFunctionStatementSyntax local)
                Routine(local, module, local.Identifier.ValueText, local.Identifier.Span, "Função local declarada no arquivo.");
        }
    }

    private void Connect(SyntaxNode root, SemanticModel model)
    {
        foreach (var node in root.DescendantNodes())
        {
            ct.ThrowIfCancellationRequested();
            if (node is InvocationExpressionSyntax call &&
                model.GetSymbolInfo(call, ct).Symbol is IMethodSymbol symbol &&
                DeclaredRoutine(symbol) is { } target)
            {
                var caller = call.Ancestors().FirstOrDefault(item => item is BaseMethodDeclarationSyntax or
                    LocalFunctionStatementSyntax or AnonymousFunctionExpressionSyntax or AccessorDeclarationSyntax);
                if (caller is not null && code.GetValueOrDefault(SyntaxId("routine", caller)) is { } origin)
                {
                    var name = call.Expression is MemberAccessExpressionSyntax access ? access.Name : call.Expression;
                    Edge(flow, origin, target, "Chama", "Chamada ligada a uma declaração C# deste snapshot. A execução depende do contexto.",
                        [Cite(name, origin.State), .. target.EvidenceIds]);
                }
            }

            var typeUse = node switch
            {
                BaseTypeSyntax item => item.Type,
                ParameterSyntax item => item.Type,
                PropertyDeclarationSyntax item => item.Type,
                VariableDeclarationSyntax item => item.Type,
                MethodDeclarationSyntax item => item.ReturnType,
                ObjectCreationExpressionSyntax item => item.Type,
                _ => null
            };
            if (typeUse is null || OwningModule(node) is not { } owner) continue;
            foreach (var simple in typeUse.DescendantNodesAndSelf().OfType<SimpleNameSyntax>())
            {
                if (simple.Identifier.ValueText == "var" || model.GetSymbolInfo(simple, ct).Symbol is not INamedTypeSymbol named) continue;
                if (Declaration(named.OriginalDefinition) is not BaseTypeDeclarationSyntax declaration ||
                    types.GetValueOrDefault(SyntaxId("type", declaration)) is not { } destination ||
                    destination.Id == owner.Id) continue;
                var direct = typeUse is QualifiedNameSyntax qualified ? qualified.Right : typeUse;
                var inheritance = node is BaseTypeSyntax && simple.Span == direct.Span;
                var label = inheritance ? (named.TypeKind == TypeKind.Interface ? "Declara interface" : "Herda") : "Usa tipo";
                Edge(topology, owner, destination, label,
                    "A referência de tipo resolve para uma declaração presente no snapshot.", [Cite(simple, owner.State), .. destination.EvidenceIds]);
            }
        }
    }

    private void Route(InvocationExpressionSyntax call, MapNode module, SemanticModel model)
    {
        if (call.Expression is not MemberAccessExpressionSyntax member ||
            call.ArgumentList.Arguments is not [{ Expression: LiteralExpressionSyntax pattern }, { Expression: var second }, ..] ||
            !pattern.IsKind(SyntaxKind.StringLiteralExpression) || pattern.Token.ValueText is not { Length: > 0 and <= 240 } path ||
            !path.StartsWith('/')) return;

        var operation = member.Name.Identifier.ValueText;
        var handler = second;
        var proofs = new List<string>();
        if (operation == "MapMethods")
        {
            if (second is not CollectionExpressionSyntax collection ||
                LiteralMethods(collection) is not { } methods || call.ArgumentList.Arguments.Count < 3) return;
            handler = call.ArgumentList.Arguments[2].Expression;
            proofs.Add(Cite(collection, module.State));
            operation = string.Join(", ", methods);
        }
        else
        {
            if (!HttpMethods.TryGetValue(operation, out var method)) return;
            operation = method;
        }

        var resolution = model.GetSymbolInfo(call, ct);
        if (resolution.Symbol is { } bound ? !IsFrameworkRoute(bound) :
            resolution.CandidateSymbols.IsEmpty || !resolution.CandidateSymbols.All(IsFrameworkRoute)) return;
        var proof = Cite(pattern, module.State, member.Name.SpanStart);
        proofs.Insert(0, proof);
        var label = operation + " " + path;
        var route = AddNode(code, SyntaxId("route", call), Short(label), "route-csharp", module.State,
            "Registro Minimal API do ASP.NET Core com padrão literal. Prefixos e disponibilidade em execução ficam sem verificação.",
            proofs.Distinct().ToArray(), module.Id);
        var target = handler switch
        {
            LambdaExpressionSyntax lambda =>
                Routine(lambda, module, "Handler de " + label, lambda.ArrowToken.Span, "Função fornecida no registro desta rota."),
            AnonymousMethodExpressionSyntax anonymous =>
                Routine(anonymous, module, "Handler de " + label, anonymous.DelegateKeyword.Span, "Função fornecida no registro desta rota."),
            _ => HandlerMethod(handler, model)
        };
        if (target is not null)
            Edge(flow, route, target, "Registra handler", "O registro contém este handler.", [.. proofs, .. target.EvidenceIds]);
    }

    private MapNode? HandlerMethod(ExpressionSyntax handler, SemanticModel model)
    {
        if (model.GetSymbolInfo(handler, ct).Symbol is IMethodSymbol bound) return DeclaredRoutine(bound);
        var group = model.GetMemberGroup(handler, ct);
        return group is [IMethodSymbol method] ? DeclaredRoutine(method) : null;
    }

    private static string[]? LiteralMethods(CollectionExpressionSyntax collection)
    {
        if (collection.Elements.Count is 0 or > 10) return null;
        var methods = new List<string>();
        foreach (var element in collection.Elements)
        {
            if (element is not ExpressionElementSyntax { Expression: LiteralExpressionSyntax literal } ||
                !literal.IsKind(SyntaxKind.StringLiteralExpression) ||
                literal.Token.ValueText is not ("GET" or "POST" or "PUT" or "PATCH" or "DELETE" or "HEAD" or "OPTIONS")) return null;
            methods.Add(literal.Token.ValueText);
        }
        return methods.Distinct().ToArray();
    }

    private static bool IsFrameworkRoute(ISymbol symbol) =>
        symbol is IMethodSymbol method &&
        (method.ReducedFrom ?? method).ContainingType.ToDisplayString() == "Microsoft.AspNetCore.Builder.EndpointRouteBuilderExtensions" &&
        method.ContainingAssembly.Name == "Microsoft.AspNetCore.Routing";

    private SyntaxNode? Declaration(ISymbol symbol)
    {
        var candidates = symbol.DeclaringSyntaxReferences;
        if (candidates.Length != 1 || !lines.ContainsKey(candidates[0].SyntaxTree)) return null;
        return candidates[0].GetSyntax(ct);
    }

    private MapNode? DeclaredRoutine(IMethodSymbol symbol)
    {
        var declaration = Declaration((symbol.ReducedFrom ?? symbol).OriginalDefinition);
        return declaration is null ? null : code.GetValueOrDefault(SyntaxId("routine", declaration));
    }

    private MapNode? OwningModule(SyntaxNode node)
    {
        var parent = node.Ancestors().FirstOrDefault(item => item is BaseTypeDeclarationSyntax or GlobalStatementSyntax);
        if (parent is BaseTypeDeclarationSyntax) return types.GetValueOrDefault(SyntaxId("type", parent));
        return parent is GlobalStatementSyntax ? FileNode(node.SyntaxTree) : null;
    }

    private void TypeNode(BaseTypeDeclarationSyntax declaration)
    {
        var state = State(declaration.SyntaxTree);
        var kind = declaration switch
        {
            InterfaceDeclarationSyntax => "interface",
            RecordDeclarationSyntax => "record",
            EnumDeclarationSyntax => "enum",
            StructDeclarationSyntax => "struct",
            _ => "class"
        };
        AddNode(types, SyntaxId("type", declaration), Short(declaration.Identifier.ValueText), kind, state,
            "Tipo declarado em C#. As conexões mostram referências estáticas ao código importado.",
            [Cite(declaration, state, declaration.SpanStart, declaration.Identifier.Span.End)]);
    }

    private MapNode FileNode(SyntaxTree tree, bool partial = false)
    {
        if (files.TryGetValue(tree, out var file)) return file;
        var state = partial ? "unverified" : State(tree);
        var proof = Range(tree, 1, Math.Min(5, lines[tree].Length), state);
        file = AddNode(types, Hash("file", tree.FilePath), Path.GetFileName(tree.FilePath), "csharp-file", state,
            partial ? "Arquivo C# recebido. A análise estrutural registrou erro de sintaxe." : "Arquivo C# do snapshot.",
            [proof], retain: true);
        files.Add(tree, file);
        return file;
    }

    private MapNode Routine(SyntaxNode syntax, MapNode module, string name, Microsoft.CodeAnalysis.Text.TextSpan span, string description) =>
        AddNode(code, SyntaxId("routine", syntax), Short(name), "method", module.State, description,
            [Cite(syntax, module.State, syntax.SpanStart, span.End)], module.Id);

    private MapNode AddNode(Dictionary<string, MapNode> map, string id, string label, string kind, string state,
        string description, string[] proofs, string? moduleId = null, bool retain = false)
    {
        if (map.TryGetValue(id, out var stored)) return stored;
        var item = new MapNode(id, label, kind, state, description, proofs, moduleId ?? id);
        if (map.Count < NodeLimit || retain) map.Add(id, item);
        else limits.Add("Limite de nós da análise C# atingido.");
        return item;
    }

    private void Edge(Dictionary<string, MapEdge> map, MapNode source, MapNode target, string label,
        string description, string[] proofs, string? state = null)
    {
        var nodes = ReferenceEquals(map, flow) ? code : types;
        if (!nodes.ContainsKey(source.Id) || !nodes.ContainsKey(target.Id)) return;
        var id = Hash("edge", source.Id, target.Id, label);
        if (map.TryGetValue(id, out var previous))
        {
            map[id] = previous with { EvidenceIds = previous.EvidenceIds.Concat(proofs).Distinct().Take(8).ToArray() };
            return;
        }
        if (map.Count >= EdgeLimit) { limits.Add("Limite de conexões da análise C# atingido."); return; }
        map.Add(id, new(id, source.Id, target.Id, label, state ?? source.State, description, proofs.Distinct().ToArray()));
    }

    private string Cite(SyntaxNode syntax, string state, int? start = null, int? end = null)
    {
        var tree = syntax.SyntaxTree;
        var first = Line(tree, start ?? syntax.SpanStart);
        var last = Line(tree, Math.Max(start ?? syntax.SpanStart, (end ?? syntax.Span.End) - 1));
        return last - first < 8 ? Range(tree, first, last, state) : Range(tree, last, last, state);
    }

    private int Line(SyntaxTree tree, int position)
    {
        var index = Array.BinarySearch(lines[tree], position);
        return index >= 0 ? index + 1 : ~index;
    }

    private string Range(SyntaxTree tree, int first, int last, string state)
    {
        var id = Hash("proof", tree.FilePath, first.ToString(), last.ToString(), state);
        evidence.TryAdd(id, new(id, tree.FilePath, first, last, state));
        return id;
    }

    private static string State(SyntaxTree tree) =>
        tree.FilePath.Split('/').Any(part => part.Equals("tests", StringComparison.OrdinalIgnoreCase)) ||
        tree.FilePath.EndsWith("Tests.cs", StringComparison.OrdinalIgnoreCase) ? "test" : "observed";

    private static string Short(string name) => name.Length <= 120 ? name : name[..117] + "…";
    private static string SyntaxId(string kind, SyntaxNode syntax) =>
        Hash(kind, syntax.SyntaxTree.FilePath, syntax.SpanStart.ToString());
    private static string Hash(params string[] parts) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("csharp\0" + string.Join('\0', parts))))[..24];
}
