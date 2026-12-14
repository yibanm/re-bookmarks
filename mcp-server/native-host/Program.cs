using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.IO.Pipes;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

internal sealed partial class Program
{
    private const string PipeName = "ReMarks.Bookmarks.MCP.v1";
    private const int MaxFrame = 1_048_576;
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
    };
    private static readonly HashSet<string> Methods = [
        "mcp.bookmarks.status", "mcp.bookmarks.list", "mcp.bookmarks.get", "mcp.bookmarks.propose",
        "mcp.bookmarks.proposals.list", "mcp.bookmarks.proposals.cancel"
    ];
    private static readonly Stream Input = Console.OpenStandardInput();
    private static readonly Stream Output = Console.OpenStandardOutput();
    private static readonly SemaphoreSlim OutputLock = new(1);
    private static readonly ConcurrentDictionary<string, TaskCompletionSource<Message>> Pending = new();
    private sealed record Failure(string Code, string Message);
    private sealed record Message(string Id, string Type, string Method, JsonElement? Payload, Failure? Error)
    {
        public Message Reply(object data) => new(Id, "response", Method, JsonSerializer.SerializeToElement(data, Json), null);
        public Message Reject(string code, string reason) => new(Id, "response", Method, null, new(code, reason));
    }

    private static bool ValidOrigin(string[] args)
    {
        if (args.Length < 1 || !Regex.IsMatch(args[0], @"\Achrome-extension://[a-p]{32}/\z")) return false;
        var manifest = Path.Combine(AppContext.BaseDirectory, "host-manifest.json");
        using var document = JsonDocument.Parse(File.ReadAllBytes(manifest));
        var origins = document.RootElement.GetProperty("allowed_origins");
        return origins.GetArrayLength() == 1 && origins[0].GetString() == args[0];
    }

    private static bool Pair(Guid profile)
    {
        var path = ProfilePath();
        if (!File.Exists(path))
        {
            var staged = $"{path}.{Guid.NewGuid():N}.tmp";
            try
            {
                File.WriteAllText(staged, profile.ToString("D"));
                File.Move(staged, path, overwrite: false);
            }
            catch (IOException) when (File.Exists(path)) { }
            finally { File.Delete(staged); }
        }
        return Guid.TryParseExact(File.ReadAllText(path).Trim(), "D", out var saved) && saved == profile;
    }

    private static bool Hello(Message message, string method, out Guid profile)
    {
        profile = Guid.Empty;
        return message.Type == "request" && message.Method == method && message.Payload is { } payload &&
            payload.TryGetProperty("protocolVersion", out var version) && version.ValueKind == JsonValueKind.Number &&
            version.TryGetInt32(out var number) && number == 1 &&
            payload.TryGetProperty("profileId", out var id) && id.ValueKind == JsonValueKind.String &&
            Guid.TryParseExact(id.GetString(), "D", out profile) && profile != Guid.Empty;
    }

    private static async Task<int> Main(string[] args)
    {
        try
        {
            if (!ValidOrigin(args)) return 1;
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            var hello = await Read(Input, deadline.Token);
            if (!Hello(hello, "mcp.host.hello", out var profile))
            {
                await Write(Output, hello.Reject("INVALID_EXTENSION_HELLO", "Invalid profile or protocol version."));
                return 2;
            }
            var pipeName = Environment.GetEnvironmentVariable("REMARKS_MCP_PIPE_NAME") ?? PipeName;
            if (!Regex.IsMatch(pipeName, @"\A[A-Za-z0-9_.-]{1,200}\z")) return 1;
            NamedPipeServerStream first;
            try { first = OpenPipe(pipeName, PipeOptions.FirstPipeInstance); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                await Write(Output, hello.Reject("MCP_HOST_IN_USE", "Another Edge profile already owns this bridge."));
                return 3;
            }
            if (!Pair(profile))
            {
                first.Dispose();
                await Write(Output, hello.Reject("PROFILE_MISMATCH", "Disconnect the previous profile and reset pairing first."));
                return 4;
            }
            using var stop = new CancellationTokenSource();
            using var controls = new HostControls(profile, pipeName);
            await Write(Output, hello.Reply(new { protocolVersion = 1, profileId = profile, pipeName,
                localConfig = controls.Config, lanSupported = controls.Available }));
            try
            {
                var listener = Listen(first, pipeName, profile, controls, stop.Token);
                var reader = Task.Run(() => ReadResponses(controls, stop.Token));
                await await Task.WhenAny(listener, reader);
                return 0;
            }
            finally { stop.Cancel(); }
        }
        catch (EndOfStreamException) { return 0; }
        catch (Exception error)
        {
            Console.Error.WriteLine($"richkobe Bookmarks native bridge closed ({error.GetType().Name}).");
            return 1;
        }
    }

    private static NamedPipeServerStream OpenPipe(string name, PipeOptions flags = PipeOptions.None) =>
        new(name, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances, PipeTransmissionMode.Byte,
            PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly | flags);

    private static async Task Listen(NamedPipeServerStream first, string name, Guid profile, HostControls controls, CancellationToken stop)
    {
        var waiting = first;
        using var capacity = new SemaphoreSlim(32);
        while (!stop.IsCancellationRequested)
        {
            await capacity.WaitAsync(stop);
            await waiting.WaitForConnectionAsync(stop);
            var connection = waiting;
            waiting = OpenPipe(name);
            _ = Serve(connection, profile, controls, stop).ContinueWith(completed => capacity.Release(), stop);
        }
    }

    private static async Task Serve(NamedPipeServerStream pipe, Guid profile, HostControls controls, CancellationToken stop)
    {
        await using var connection = pipe;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(stop);
        var token = deadline.Token;
        try
        {
            deadline.CancelAfter(TimeSpan.FromSeconds(5));
            var hello = await Read(pipe, token);
            if (!Hello(hello, "mcp.pipe.hello", out var actual) || actual != profile)
            {
                await Write(pipe, hello.Reject("PROFILE_MISMATCH", "This client has not paired with the active richkobe Bookmarks profile."), token);
                return;
            }
            await Write(pipe, hello.Reply(new { protocolVersion = 1, profileId = profile, extensionConnected = true }), token);
            var request = await Read(pipe, token);
            if (request.Type != "request" || !Methods.Contains(request.Method) || request.Id == hello.Id ||
                !controls.ValidSource(hello.Payload!.Value, request))
            {
                await Write(pipe, request.Reject("METHOD_NOT_ALLOWED", "Invalid bridge request."), token);
                return;
            }
            deadline.CancelAfter(TimeSpan.FromSeconds(31));
            var id = Guid.NewGuid().ToString("D");
            var completion = new TaskCompletionSource<Message>(TaskCreationOptions.RunContinuationsAsynchronously);
            if (!Pending.TryAdd(id, completion)) return;
            try
            {
                await WriteExtension(request with { Id = id }, token);
                var response = await completion.Task.WaitAsync(TimeSpan.FromSeconds(30), token);
                await Write(pipe, response.Method == request.Method ? response with { Id = request.Id } :
                    request.Reject("METHOD_MISMATCH", "richkobe Bookmarks replied to a different method."), token);
            }
            catch (TimeoutException)
            {
                await Write(pipe, request.Reject("REQUEST_TIMEOUT", "Check pending proposals before retrying."), token);
            }
            finally { Pending.TryRemove(id, out _); }
        }
        catch (Exception error) when (error is IOException or OperationCanceledException or InvalidDataException or JsonException) { }
    }

    private static async Task WriteExtension(Message message, CancellationToken token)
    {
        await OutputLock.WaitAsync(token);
        try { await Write(Output, message, token); }
        finally { OutputLock.Release(); }
    }

    private static async Task ReadResponses(HostControls controls, CancellationToken token)
    {
        while (true)
        {
            var response = await Read(Input, token);
            if (response.Type == "request") _ = controls.Handle(response, token);
            if (response.Type == "response" && Pending.TryGetValue(response.Id, out var completion))
                completion.TrySetResult(response);
        }
    }

    private static async Task<Message> Read(Stream stream, CancellationToken token)
    {
        var header = new byte[4];
        await stream.ReadExactlyAsync(header, token);
        var length = BinaryPrimitives.ReadInt32LittleEndian(header);
        if (length is <= 0 or > MaxFrame) throw new InvalidDataException();
        var body = new byte[length];
        await stream.ReadExactlyAsync(body, token);
        var message = JsonSerializer.Deserialize<Message>(body, Json) ?? throw new InvalidDataException();
        if (message.Id is null || !Regex.IsMatch(message.Id, @"\A[A-Za-z0-9_.:-]{1,128}\z") ||
            message.Type is not ("request" or "response") || string.IsNullOrWhiteSpace(message.Method) ||
            message.Method.Length > 128 || (message.Error is not null &&
                (message.Type != "response" || message.Error.Code is not { Length: > 0 and <= 96 } ||
                 message.Error.Message is not { Length: > 0 and <= 512 } || message.Payload != null)) ||
            (message.Error == null && message.Payload?.ValueKind != JsonValueKind.Object))
            throw new InvalidDataException();
        return message;
    }

    private static async Task Write(Stream stream, Message message, CancellationToken token = default)
    {
        var body = JsonSerializer.SerializeToUtf8Bytes(message, Json);
        if (body.Length > MaxFrame) throw new InvalidDataException();
        var header = new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(header, body.Length);
        await stream.WriteAsync(header, token);
        await stream.WriteAsync(body, token);
        await stream.FlushAsync(token);
    }
}
