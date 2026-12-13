import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import net from "node:net";
import { FrameDecoder, NamedPipeBridgeClient, encodeFrame } from "../src/protocol.mjs";

test("length-prefixed frames decode across partial chunks and preserve unicode payloads", () => {
  const input = { id: "req-1", type: "request", method: "mcp.bookmarks.list", payload: { query: "中文" } };
  const frame = encodeFrame(input);
  const decoded = [];
  const decoder = new FrameDecoder();
  decoder.on("message", (message) => decoded.push(message));
  decoder.on("error", (error) => { throw error; });
  decoder.push(frame.subarray(0, 3));
  decoder.push(frame.subarray(3, 10));
  decoder.push(frame.subarray(10));
  assert.deepEqual(decoded, [input]);
});

test("malformed and over-limit native frames fail closed", () => {
  const decoder = new FrameDecoder();
  let failure;
  decoder.on("error", (error) => { failure = error; });
  const header = Buffer.alloc(4);
  header.writeUInt32LE(1_048_577);
  decoder.push(header);
  assert.match(failure.message, /maximum|range/i);
  assert.throws(() => encodeFrame({ id: "", type: "request", method: "x", payload: {} }), /id/i);
});

test("server starts without Edge and gives an actionable connection error on first MCP request", async () => {
  const client = new NamedPipeBridgeClient({
    profileId: "a1b2c3d4-e5f6-4789-8123-456789abcdef",
    pipeName: "remarks_test_pipe_unavailable",
    timeoutMs: 100,
  });
  await assert.rejects(
    client.request("mcp.bookmarks.status"),
    /Native Messaging host|Edge.*richkobe Bookmarks/i,
  );
});

test("pipe client refuses methods outside the public richkobe Bookmarks bridge contract", async () => {
  const client = new NamedPipeBridgeClient({ profileId: "a1b2c3d4-e5f6-4789-8123-456789abcdef" });
  await assert.rejects(client.request("mcp.bookmarks.approve", {}), /not allowed/i);
});

function simulatePipe(context, handleRequest) {
  const methods = [];
  context.mock.method(net, "createConnection", () => {
    const socket = new EventEmitter();
    const decoder = new FrameDecoder();
    decoder.on("message", request => {
      methods.push(request.method);
      handleRequest(socket, request);
    });
    socket.write = frame => queueMicrotask(() => decoder.push(frame));
    socket.destroy = () => socket.removeAllListeners();
    queueMicrotask(() => socket.emit("connect"));
    return socket;
  });
  return { methods, client: new NamedPipeBridgeClient({ profileId: "a1b2c3d4-e5f6-4789-8123-456789abcdef" }) };
}

test("a Windows pipe error during status handshake reports the extension as disconnected", async context => {
  const { client, methods } = simulatePipe(context, socket => {
    socket.emit("error", Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }));
  });
  await assert.rejects(client.request("mcp.bookmarks.status"), { code: "EXTENSION_DISCONNECTED" });
  assert.deepEqual(methods, ["mcp.pipe.hello"]);
});

test("a broken pipe after a proposal is sent never replays the request", async context => {
  const { client, methods } = simulatePipe(context, (socket, request) => {
    if (request.method === "mcp.pipe.hello") {
      socket.emit("data", encodeFrame({ ...request, type: "response", payload: { ...request.payload, extensionConnected: true } }));
    } else {
      socket.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      socket.emit("close");
    }
  });
  await assert.rejects(client.request("mcp.bookmarks.propose", { action: "rename", bookmarkId: "1", title: "示例" }), {
    code: "EXTENSION_DISCONNECTED", message: /check pending proposals/i,
  });
  assert.deepEqual(methods, ["mcp.pipe.hello", "mcp.bookmarks.propose"]);
});

test("a reply with the wrong request ID remains a protocol error", async context => {
  const { client } = simulatePipe(context, (socket, request) => {
    socket.emit("data", encodeFrame({ ...request, id: "different-id", type: "response" }));
  });
  await assert.rejects(client.request("mcp.bookmarks.status"), { code: "INVALID_RESPONSE" });
});

test("a silent host still reports a timeout instead of a disconnect", async context => {
  const { client } = simulatePipe(context, () => {});
  client.timeoutMs = 100;
  await assert.rejects(client.request("mcp.bookmarks.status"), { code: "REQUEST_TIMEOUT" });
});
