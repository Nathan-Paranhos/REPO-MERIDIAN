using System.Net;
using System.Security.Cryptography;
using System.Text;

namespace RepoMeridian;

internal static class HostedProxy
{
    public static string? Configure(IConfiguration config)
    {
        var secret = config["Meridian:ProxySecret"];
        if (string.IsNullOrEmpty(secret) && !config.GetValue<bool>("Meridian:RequireProxy")) return null;
        if (secret is not { Length: >= 32 and <= 256 } || secret.Any(ch => ch <= ' ' || ch >= '\u007f'))
            throw new InvalidOperationException("Meridian:ProxySecret deve ter de 32 a 256 caracteres ASCII sem espaços.");
        return secret;
    }

    public static void UseHostedProxy(this WebApplication app, string secret)
    {
        var expected = Encoding.ASCII.GetBytes(secret);
        app.Use(async (context, next) =>
        {
            if (context.Request.Path.StartsWithSegments("/api"))
            {
                var value = context.Request.Headers["X-RepoMeridian-Proxy"];
                if (value.Count != 1 || value[0] is not { } supplied || supplied.Length != secret.Length ||
                    !CryptographicOperations.FixedTimeEquals(expected, Encoding.UTF8.GetBytes(supplied)))
                {
                    await AccountApi.Error("proxy_required", "Use o endereço público do RepoMeridian.", 403).ExecuteAsync(context);
                    return;
                }
                context.Request.Scheme = "https";
                if (IPAddress.TryParse(context.Request.Headers["X-RepoMeridian-Client-IP"].ToString(), out var ip))
                    context.Connection.RemoteIpAddress = ip;
            }
            await next(context);
        });
    }
}
