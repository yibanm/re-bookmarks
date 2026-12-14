using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

internal sealed partial class Program
{
    private static string ProfilePath()
    {
        var pointer = Path.Combine(AppContext.BaseDirectory, "profile-path.txt");
        if (!File.Exists(pointer)) return Path.Combine(AppContext.BaseDirectory, "paired-profile.txt");
        var path = File.ReadAllText(pointer).Trim();
        if (!Path.IsPathFullyQualified(path) || Path.GetFileName(path) != "paired-profile.txt") throw new InvalidDataException();
        return path;
    }

    private sealed record ClientConfig(string Command, string[] Args)
    {
        public static ClientConfig? Load()
        {
            var file = Path.Combine(AppContext.BaseDirectory, "local-config.json");
            var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", ".."));
            try
            {
                var config = File.Exists(file) ? JsonSerializer.Deserialize<ClientConfig>(File.ReadAllText(file), Json) :
                    new ClientConfig(Path.Combine(root, "node.exe"), [Path.Combine(root, "src", "server.mjs")]);
                if (config?.Args is not [string script] || !File.Exists(config.Command) || !File.Exists(script) ||
                    !Path.IsPathFullyQualified(config.Command) || !Path.IsPathFullyQualified(script) ||
                    !string.Equals(Path.GetFileName(config.Command), "node.exe", StringComparison.OrdinalIgnoreCase) ||
                    !string.Equals(Path.GetFileName(script), "server.mjs", StringComparison.OrdinalIgnoreCase)) return null;
                return config;
            }
            catch (Exception error) when (error is JsonException or IOException or UnauthorizedAccessException) { return null; }
        }
    }

    private sealed class HostControls(Guid profile, string pipeName) : IDisposable
    {
        private readonly SemaphoreSlim serial = new(1);
        private readonly Lock lifecycle = new();
        private Process? service;
        private volatile string? session;
        private bool disposed;
        public ClientConfig? Config { get; } = ClientConfig.Load();
        private string LanScript => Path.Combine(Path.GetDirectoryName(Config!.Args[0])!, "lan.mjs");
        public bool Available => Config != null && File.Exists(LanScript);

        public bool ValidSource(JsonElement hello, Message request)
        {
            var payload = request.Payload!.Value;
            if (!hello.TryGetProperty("lanSession", out var provided))
                return !payload.TryGetProperty("remoteDeviceName", out _) && !payload.TryGetProperty("remoteDeviceId", out _);
            return session is string active && provided.ValueKind == JsonValueKind.String && provided.GetString() == active &&
                request.Method is ("mcp.bookmarks.status" or "mcp.bookmarks.get" or "mcp.bookmarks.list" or "mcp.bookmarks.propose") &&
                payload.TryGetProperty("remoteDeviceId", out var id) && id.ValueKind == JsonValueKind.String && id.TryGetGuid(out _) &&
                payload.TryGetProperty("remoteDeviceName", out var name) && name.ValueKind == JsonValueKind.String &&
                name.GetString() is { Length: > 0 and <= 48 };
        }

        private Process Start(string script, bool test)
        {
            var options = new ProcessStartInfo(Config!.Command)
            {
                UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true,
                StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8,
                WorkingDirectory = Path.GetDirectoryName(script)!,
            };
            options.ArgumentList.Add(script);
            options.Environment["REMARKS_PROFILE_ID"] = profile.ToString("D");
            options.Environment["REMARKS_MCP_PIPE_NAME"] = pipeName;
            if (test) options.Environment["REMARKS_MCP_TEST_PROBE"] = "1";
            return Process.Start(options) ?? throw new IOException();
        }

        private static async Task Send(Process child, object message, CancellationToken token)
        {
            await child.StandardInput.WriteLineAsync(JsonSerializer.Serialize(message, Json).AsMemory(), token);
            await child.StandardInput.FlushAsync(token);
        }

        private static async Task<JsonElement> Receive(Process child, CancellationToken token)
        {
            var line = await child.StandardOutput.ReadLineAsync(token) ?? throw new EndOfStreamException();
            if (line.Length > MaxFrame) throw new InvalidDataException();
            return JsonSerializer.Deserialize<JsonElement>(line);
        }

        private async Task<Message> TestConnection(Message message, CancellationToken token)
        {
            using var child = Start(Config!.Args[0], true);
            try
            {
                await Send(child, new { jsonrpc = "2.0", id = 1, method = "initialize", @params = new {
                    protocolVersion = "2025-11-25", capabilities = new { }, clientInfo = new { name = "bookmarks-test", version = "1" }
                } }, token);
                var initialized = await Receive(child, token);
                if (!initialized.TryGetProperty("result", out _)) throw new InvalidDataException();
                await Send(child, new { jsonrpc = "2.0", method = "notifications/initialized" }, token);
                await Send(child, new { jsonrpc = "2.0", id = 2, method = "tools/call",
                    @params = new { name = "remarks_status", arguments = new { } } }, token);
                var reply = await Receive(child, token);
                return reply.TryGetProperty("result", out var result) && result.TryGetProperty("structuredContent", out var data) &&
                    data.TryGetProperty("connected", out var connected) && connected.ValueKind == JsonValueKind.True
                    ? message.Reply(new { connected = true })
                    : message.Reject("PROBE_FAILED", "助手未能访问 Edge，请重新连接浏览器。");
            }
            finally { CloseChild(child); }
        }

        private string StateDirectory()
        {
            if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
            var suffix = Convert.ToHexString(SHA256.HashData(profile.ToByteArray()))[..24];
            var directory = new DirectoryInfo(Path.Combine(Path.GetDirectoryName(ProfilePath())!, $"lan-state-{suffix}"));
            using var identity = WindowsIdentity.GetCurrent();
            var security = new DirectorySecurity();
            security.SetAccessRuleProtection(true, false);
            security.AddAccessRule(new(identity.User!, FileSystemRights.FullControl,
                InheritanceFlags.ObjectInherit | InheritanceFlags.ContainerInherit, PropagationFlags.None, AccessControlType.Allow));
            if (!directory.Exists) directory.Create(security);
            directory.Refresh();
            if ((directory.Attributes & FileAttributes.ReparsePoint) != 0) throw new UnauthorizedAccessException();
            directory.SetAccessControl(security);
            return directory.FullName;
        }

        private static bool ActiveAddress(string address)
        {
            if (!IPAddress.TryParse(address, out var ip) || ip.AddressFamily != System.Net.Sockets.AddressFamily.InterNetwork ||
                ip.ToString() != address) return false;
            if (Environment.GetEnvironmentVariable("REMARKS_MCP_LOOPBACK_ONLY") == "1") return IPAddress.Loopback.Equals(ip);
            var bytes = ip.GetAddressBytes();
            return (bytes[0] == 10 || (bytes[0] == 172 && bytes[1] is >= 16 and <= 31) || (bytes[0] == 192 && bytes[1] == 168)) &&
                NetworkInterface.GetAllNetworkInterfaces().Where(network => network.OperationalStatus == OperationalStatus.Up)
                    .Any(network => network.GetIPProperties().UnicastAddresses.Any(item => item.Address.Equals(ip)));
        }

        private object Certificate(string address)
        {
            var ip = IPAddress.Parse(address);
            var path = Path.Combine(StateDirectory(), $"{address}.pem");
            if (File.Exists(path))
            {
                using var saved = X509Certificate2.CreateFromPemFile(path);
                if (saved.NotAfter.ToUniversalTime() > DateTime.UtcNow.AddDays(1) && saved.MatchesHostname(address))
                {
                    using var savedKey = saved.GetECDsaPrivateKey() ?? throw new CryptographicException();
                    return new { cert = saved.ExportCertificatePem(), key = savedKey.ExportPkcs8PrivateKeyPem() };
                }
            }
            using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
            var request = new CertificateRequest($"CN=richkobe Bookmarks {address}", key, HashAlgorithmName.SHA256);
            var alternativeNames = new SubjectAlternativeNameBuilder();
            alternativeNames.AddIpAddress(ip);
            request.CertificateExtensions.Add(alternativeNames.Build());
            request.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, true));
            request.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
            request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection { new("1.3.6.1.5.5.7.3.1") }, false));
            using var cert = request.CreateSelfSigned(DateTimeOffset.UtcNow.AddMinutes(-5), DateTimeOffset.UtcNow.AddDays(365));
            var pem = cert.ExportCertificatePem();
            var privateKey = key.ExportPkcs8PrivateKeyPem();
            File.WriteAllText(path + ".tmp", $"{pem}\n{privateKey}\n");
            File.Move(path + ".tmp", path, overwrite: true);
            return new { cert = pem, key = privateKey };
        }

        private async Task<Message> ControlLan(Message request, CancellationToken token)
        {
            Process worker;
            bool initialize;
            lock (lifecycle)
            {
                ObjectDisposedException.ThrowIf(disposed, this);
                initialize = service == null || service.HasExited;
                if (initialize)
                {
                    service?.Dispose();
                    session = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
                    service = Start(LanScript, false);
                }
                worker = service!;
            }
            if (initialize) await Send(worker, new { session, directory = StateDirectory() }, token);
            object? tls = null;
            if (request.Method == "mcp.lan.start")
            {
                if (!request.Payload!.Value.TryGetProperty("address", out var address) || address.ValueKind != JsonValueKind.String ||
                    !ActiveAddress(address.GetString()!))
                    return request.Reject("INVALID_ADDRESS", "请选择当前电脑的局域网地址。");
                tls = Certificate(address.GetString()!);
            }
            await Send(worker, new { request.Id, request.Method, request.Payload, tls }, token);
            var reply = (await Receive(worker, token)).Deserialize<Message>(Json) ?? throw new InvalidDataException();
            if (reply.Id != request.Id || reply.Type != "response" || reply.Method != request.Method) throw new InvalidDataException();
            return reply;
        }

        public async Task Handle(Message request, CancellationToken stop)
        {
            if (!await serial.WaitAsync(TimeSpan.FromSeconds(1), stop))
            {
                await WriteExtension(request.Reject("CONTROL_BUSY", "正在处理上一个请求，请稍后重试。"), stop);
                return;
            }
            Message reply;
            try
            {
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop);
                deadline.CancelAfter(TimeSpan.FromSeconds(12));
                try
                {
                    reply = !Available ? request.Reject("CONFIG_MISSING", "请重新安装 MCP 服务，检查 Node.js 和服务路径。") : request.Method switch
                    {
                        "mcp.host.test" => await TestConnection(request, deadline.Token),
                        "mcp.lan.status" or "mcp.lan.start" or "mcp.lan.stop" or "mcp.lan.add" or "mcp.lan.revoke"
                            => await ControlLan(request, deadline.Token),
                        _ => request.Reject("METHOD_NOT_ALLOWED", "不支持此宿主操作。"),
                    };
                }
                catch (Exception error) when (!stop.IsCancellationRequested)
                {
                    Console.Error.WriteLine($"richkobe Bookmarks control failed ({error.GetType().Name}).");
                    if (request.Method.StartsWith("mcp.lan.", StringComparison.Ordinal)) StopLan();
                    reply = request.Reject("CONTROL_FAILED", "宿主操作失败，请检查 MCP 安装及数据目录权限后重试。");
                }
            }
            finally { serial.Release(); }
            await WriteExtension(reply, stop);
        }

        private static void CloseChild(Process child)
        {
            try
            {
                child.StandardInput.Close();
                if (!child.WaitForExit(500)) child.Kill();
            }
            catch (Exception error) when (error is IOException or InvalidOperationException) { }
        }

        private void StopLan()
        {
            lock (lifecycle)
            {
                session = null;
                if (service == null) return;
                CloseChild(service);
                service.Dispose();
                service = null;
            }
        }

        public void Dispose()
        {
            lock (lifecycle) disposed = true;
            StopLan();
        }
    }
}
