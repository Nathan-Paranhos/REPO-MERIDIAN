using RepoMeridian;
using System.Text.Json;

const string program = """
    var app = WebApplication.CreateBuilder().Build();
    app.MapGet("/orders", (OrderService service) => service.List());
    app.MapGet("/named", OrderService.Handle);
    new FakeRoutes().MapGet("/fake", () => 42);
    app.MapMethods("/order-events", ["GET", "POST"], (OrderService service) => service.List());
    """;
const string domain = """
    public interface IOrders { int Count(); }
    public sealed class Orders : IOrders { public int Count() => 3; }
    public sealed class OrderService(IOrders orders)
    {
        public int List() => orders.Count();
        public static string Handle() => "ok";
    }
    public sealed class FakeRoutes { public void MapGet(string path, Func<int> handler) {} }
    """;
var result = CSharpAnalyzer.Merge([
    new("Program.cs", program, "", "csharp"),
    new("Orders.cs", domain, "", "csharp"),
    new("broken.cs", "public class Broken {", "", "csharp"),
    new("Api.csproj", """<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>""",
        "", "text")
], new(new([], []), new([], []), [], [], new(0, 0, 0, [], [])), CancellationToken.None);

var routes = result.Flow.Nodes.Where(node => node.Kind == "route-csharp").ToDictionary(node => node.Label);
Require(routes.Keys.ToHashSet().SetEquals(new[] { "GET /named", "GET /orders", "GET, POST /order-events" }), "Real ASP.NET Core routes only");
var handler = result.Flow.Nodes.Single(node => node.Label == "Handler de GET /orders");
var list = result.Flow.Nodes.Single(node => node.Label == "List");
var contract = result.Topology.Nodes.Single(node => node.Label == "IOrders");
var service = result.Topology.Nodes.Single(node => node.Label == "OrderService");
var implementation = result.Topology.Nodes.Single(node => node.Label == "Orders");
Require(result.Flow.Edges.Any(edge => edge.Source == routes["GET /orders"].Id && edge.Target == handler.Id), "Route to lambda");
Require(result.Flow.Edges.Any(edge => edge.Source == routes["GET /named"].Id &&
    result.Flow.Nodes.Any(node => node.Id == edge.Target && node.Label == "Handle")), "Route to named method");
Require(result.Flow.Edges.Any(edge => edge.Source == handler.Id && edge.Target == list.Id), "Lambda to project method");
Require(result.Flow.Edges.Any(edge => edge.Source == list.Id && result.Flow.Nodes.Any(node => node.Id == edge.Target &&
    node.Label == "Count" && node.ModuleId == contract.Id)), "Interface call targets the declared contract");
Require(result.Topology.Edges.Any(edge => edge.Source == implementation.Id && edge.Target == contract.Id &&
    edge.Label == "Declara interface"), "Explicit interface implementation");
Require(result.Topology.Edges.Any(edge => edge.Source == service.Id && edge.Target == contract.Id &&
    edge.Label == "Usa tipo"), "Constructor type reference");
Require(result.Evidence.Any(range => range.Id == routes["GET /orders"].EvidenceIds[0] && range is
    { Path: "Program.cs", StartLine: 2, EndLine: 2 }), "Physical line anchor");
Require(result.Coverage.CSharp == 3 && result.Coverage.Partial.SequenceEqual(new[] { "broken.cs" }), "C# coverage");
Console.WriteLine("C# checks passed. Routes, static calls, contracts, file lines and partial coverage.");

const string providerAnswer = """{"answer":"A fonte mostra o retorno.","reason":null,"keep":null,"test":null,"evidenceIds":["e1"]}""";
using var openai = JsonDocument.Parse(JsonSerializer.Serialize(new { output = new[] {
    new { type = "message", content = new[] { new { type = "output_text", text = providerAnswer } } }
} }));
using var anthropic = JsonDocument.Parse(JsonSerializer.Serialize(new { content = new[] {
    new { type = "text", text = providerAnswer }
} }));
Require(AiWorkspace.Decode("openai", openai.RootElement, ["e1"]).EvidenceIds!.SequenceEqual(["e1"]), "OpenAI response limit");
Require(AiWorkspace.Decode("anthropic", anthropic.RootElement, ["e1"]).EvidenceIds!.SequenceEqual(["e1"]), "Anthropic response limit");
try
{
    AiWorkspace.Decode("openai", openai.RootElement, ["e2"]);
    throw new InvalidOperationException("Unexpected citation accepted.");
}
catch (WorkspaceProblem failure) when (failure.Code == "invalid_provider_answer") { }
using var providerRequest = AiWorkspace.Request(new("openai", "test-model", true, 512, null), "placeholder", "{}");
Require(providerRequest.RequestUri?.Host == "api.openai.com" && providerRequest.Headers.Authorization?.Scheme == "Bearer",
    "Provider destination and authentication");
Require(UnifiedPatch.Create("src/a.ts", "version a", "version b\n").Contains("\\ No newline at end of file"), "No-newline patch");
Console.WriteLine("Workspace checks passed. Provider adapters, citation validation and patch format.");
await PublicationChecks.Run();
await InternalAiChecks.Run();
await AccountChecks.Run();

static void Require(bool condition, string description)
{
    if (!condition) throw new InvalidOperationException(description);
}
