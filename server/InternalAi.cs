using System.Net;
using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace RepoMeridian;

internal sealed class InternalAi(IConfiguration config) : IDisposable
{
    private readonly Lazy<X509Certificate2> certificate = new(() => Load(config));
    internal static X509KeyStorageFlags KeyStorage =>
        OperatingSystem.IsWindows() ? X509KeyStorageFlags.UserKeySet : X509KeyStorageFlags.EphemeralKeySet;
    public Uri? Destination
    {
        get
        {
            var endpoint = config["Meridian:InternalAi:Endpoint"];
            return Uri.TryCreate(endpoint, UriKind.Absolute, out var uri) && uri.Scheme == "https" &&
                string.IsNullOrEmpty(uri.UserInfo) && string.IsNullOrEmpty(uri.Fragment) && string.IsNullOrEmpty(uri.Query) &&
                !string.IsNullOrEmpty(uri.Host) ? uri : null;
        }
    }

    public bool Configured
    {
        get
        {
            if (Destination is null) return false;
            try { EnsureValid(certificate.Value); return true; }
            catch (WorkspaceProblem) { return false; }
        }
    }

    public HttpMessageHandler Handler()
    {
        if (Destination is null)
            throw new WorkspaceProblem("internal_endpoint", "Configure um endpoint HTTPS interno no servidor.", 409);
        var identity = certificate.Value;
        EnsureValid(identity);
        return new SocketsHttpHandler
        {
            AllowAutoRedirect = false, AutomaticDecompression = DecompressionMethods.All, ConnectTimeout = TimeSpan.FromSeconds(10),
            SslOptions = new SslClientAuthenticationOptions
            {
                ClientCertificates = new X509CertificateCollection { identity },
            }
        };
    }

    public void Dispose()
    {
        if (certificate.IsValueCreated) certificate.Value.Dispose();
    }

    private static X509Certificate2 Load(IConfiguration config)
    {
        var path = config["Meridian:InternalAi:CertificatePath"];
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathFullyQualified(path))
            throw new WorkspaceProblem("internal_certificate", "Configure o caminho absoluto de um certificado cliente PFX no servidor.", 409);
        try
        {
            return X509CertificateLoader.LoadPkcs12FromFile(path, config["Meridian:InternalAi:CertificatePassword"], KeyStorage);
        }
        catch (Exception failure) when (failure is CryptographicException or IOException or UnauthorizedAccessException)
        {
            throw new WorkspaceProblem("internal_certificate", "O certificado cliente não pôde ser aberto pelo servidor.", 409);
        }
    }

    private static void EnsureValid(X509Certificate2 identity)
    {
        var now = DateTime.UtcNow;
        if (!identity.HasPrivateKey || now < identity.NotBefore.ToUniversalTime() || now > identity.NotAfter.ToUniversalTime())
            throw new WorkspaceProblem("internal_certificate", "O certificado cliente precisa estar vigente e incluir a chave privada.", 409);
    }
}
