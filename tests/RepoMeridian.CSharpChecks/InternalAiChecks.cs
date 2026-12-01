using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using Microsoft.Extensions.Configuration;
using RepoMeridian;

internal static class InternalAiChecks
{
    public static async Task Run()
    {
        var temp = Directory.CreateTempSubdirectory("repomeridian-mtls-");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(12));
        try
        {
            var now = DateTimeOffset.UtcNow;
            using var rootKey = RSA.Create(2048);
            var ca = new CertificateRequest("CN=RepoMeridian Test CA", rootKey, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            ca.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, false, 0, true));
            ca.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyCertSign, true));
            using var root = ca.CreateSelfSigned(now.AddDays(-2), now.AddDays(2));
            using var serverKey = RSA.Create(2048);
            using var clientKey = RSA.Create(2048);
            using var issuedServer = Leaf(root, serverKey, "localhost", "1.3.6.1.5.5.7.3.1", now, named: true);
            using var clientCert = Leaf(root, clientKey, "Repomeridian test client", "1.3.6.1.5.5.7.3.2", now, named: false);
            var certificatePath = Path.Join(temp.FullName, "local.pfx");
            const string password = "fixture-only";
            using var server = X509CertificateLoader.LoadPkcs12(issuedServer.Export(X509ContentType.Pkcs12, password),
                password, InternalAi.KeyStorage);
            await File.WriteAllBytesAsync(certificatePath, clientCert.Export(X509ContentType.Pkcs12, password), timeout.Token);
            using var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            var endpoint = $"https://localhost:{((IPEndPoint)listener.LocalEndpoint).Port}/v1/responses";
            var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Meridian:InternalAi:Endpoint"] = endpoint,
                ["Meridian:InternalAi:CertificatePath"] = certificatePath,
                ["Meridian:InternalAi:CertificatePassword"] = password
            }).Build();
            using var provider = new InternalAi(config);
            Require(provider.Configured && provider.Destination?.AbsoluteUri == endpoint, "mTLS PFX is available");
            using var handler = (SocketsHttpHandler)provider.Handler();
            Require(handler.SslOptions.RemoteCertificateValidationCallback is null && !handler.AllowAutoRedirect,
                "Production handler uses default certificate verification and blocks redirects");
            // The test CA stays private to this handler. It is never installed in OS trust.
            var chain = new X509ChainPolicy { TrustMode = X509ChainTrustMode.CustomRootTrust, RevocationMode = X509RevocationMode.NoCheck };
            chain.CustomTrustStore.Add(root);
            handler.SslOptions.CertificateChainPolicy = chain;
            handler.UseProxy = false;
            using var client = new HttpClient(handler);
            var echo = Serve(listener, server, clientCert, timeout.Token);
            using var payload = AiWorkspace.Request(new("internal", "test-model", true, 256, null), null, "{}", provider.Destination);
            Require(payload.Headers.Authorization is null, "Internal provider allows certificate-only authentication");
            try
            {
                using var response = await client.SendAsync(payload, timeout.Token);
                Require(response.IsSuccessStatusCode, "Local TLS handshake and response");
            }
            catch (HttpRequestException clientError)
            {
                try { await echo; }
                catch (Exception serverError) { throw new AggregateException(clientError, serverError); }
                throw;
            }
            await echo;
            using var insecure = new InternalAi(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Meridian:InternalAi:Endpoint"] = "http://localhost/v1/responses",
                ["Meridian:InternalAi:CertificatePath"] = certificatePath,
                ["Meridian:InternalAi:CertificatePassword"] = password
            }).Build());
            Require(!insecure.Configured, "Plain HTTP stays unavailable");
            Console.WriteLine("mTLS checks passed. Client PFX, HTTPS handshake with test CA and default TLS verification.");
        }
        finally { temp.Delete(recursive: true); }
    }

    private static X509Certificate2 Leaf(X509Certificate2 root, RSA key, string name, string usage, DateTimeOffset now, bool named)
    {
        var request = new CertificateRequest("CN=" + name, key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
        request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
        request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection { new(usage) }, false));
        if (named)
        {
            var subject = new SubjectAlternativeNameBuilder();
            subject.AddDnsName(name);
            request.CertificateExtensions.Add(subject.Build());
        }
        using var signed = request.Create(root, now.AddDays(-1), now.AddDays(1), RandomNumberGenerator.GetBytes(16));
        return signed.CopyWithPrivateKey(key);
    }

    private static async Task Serve(TcpListener listener, X509Certificate2 server, X509Certificate2 expectedClient, CancellationToken ct)
    {
        using var connection = await listener.AcceptTcpClientAsync(ct);
        await using var stream = new SslStream(connection.GetStream());
        await stream.AuthenticateAsServerAsync(new SslServerAuthenticationOptions
        {
            ServerCertificate = server,
            ClientCertificateRequired = true,
            RemoteCertificateValidationCallback = (_, cert, _, _) => cert?.GetCertHashString() == expectedClient.GetCertHashString(),
            EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13
        }, ct);
        Require(stream.IsMutuallyAuthenticated, "Server confirmed the client identity");
        var received = new byte[1024];
        Require(await stream.ReadAsync(received, ct) > 0, "Server read a request over TLS");
        await stream.WriteAsync("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"u8.ToArray(), ct);
        await stream.FlushAsync(ct);
    }

    private static void Require(bool condition, string description)
    {
        if (!condition) throw new InvalidOperationException(description);
    }
}
