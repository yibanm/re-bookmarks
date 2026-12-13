import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FrameDecoder, NamedPipeBridgeClient, encodeFrame } from "../src/protocol.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const extensionId = "bkkpcjmbhiobnamokngmiclpmfepmhom";
const profileId = randomUUID();
const pipeName = `remarks.test.${randomUUID()}`;
const env = { ...process.env, REMARKS_MCP_PIPE_NAME: pipeName, REMARKS_PROFILE_ID: profileId };

function host(directory, origin = `chrome-extension://${extensionId}/`) {
  const process = spawn(join(directory, "remarks-mcp-native-host.exe"), [origin], { env, windowsHide: true });
  const exited = once(process, "exit");
  const decoder = new FrameDecoder();
  process.stdout.on("data", chunk => decoder.push(chunk));
  const receive = async () => (await once(decoder, "message", { signal: AbortSignal.timeout(6000) }))[0];
  const send = (message) => process.stdin.write(encodeFrame(message));
  const hello = async (profile = profileId) => {
    const reply = receive();
    send({ type: "request", id: "hello", method: "mcp.host.hello", payload: { protocolVersion: 1, profileId: profile } });
    return reply;
  };
  return { hello, send, receive, exited, process };
}

async function stdio(profile = profileId) {
  const child = spawn(process.execPath, [join(root, "src/server.mjs")], {
    env: { ...env, REMARKS_PROFILE_ID: profile }, windowsHide: true,
  });
  const reader = createInterface({ input: child.stdout });
  const exited = once(child, "exit");
  let id = 0;
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = async (method, params) => {
    const line = once(reader, "line", { signal: AbortSignal.timeout(6000) });
    send({ method, id: ++id, params });
    const response = JSON.parse((await line)[0]);
    assert.equal(response.id, id);
    assert.equal(response.error, undefined);
    return response.result;
  };
  await request("initialize", { protocolVersion: "2025-11-25", clientInfo: { name: "fixture", version: "1" }, capabilities: {} });
  send({ method: "notifications/initialized" });
  return { request, stop: async () => { child.stdin.end(); await exited; } };
}

test("stdio lists tools and describes pairing before an extension is available", async () => {
  const client = await stdio("invalid-profile");
  try {
    assert.equal((await client.request("tools/list", {})).tools.length, 6);
    const result = await client.request("tools/call", { name: "remarks_status", arguments: {} });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /NOT_PAIRED/);
  } finally {
    await client.stop();
  }
});

test("isolated Native Host pairs once and routes concurrent MCP clients without touching browser data", {
  skip: process.platform !== "win32", timeout: 120_000,
}, async (context) => {
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "install-edge-host.ps1",
    "-ExtensionId", extensionId, "-NoRegister"], { cwd: root, windowsHide: true });
  const directory = await mkdtemp(join(root, "native-host/bin/fixture-"));
  await cp(join(root, "native-host/bin/staging"), directory, { recursive: true, filter: name => !name.endsWith("paired-profile.txt") });
  const profileFile = join(directory, "paired-profile.txt");
  const initial = new NamedPipeBridgeClient({ profileFile, profileId: null, pipeName });
  const fixture = host(directory);
  context.after(async () => {
    fixture.process.stdin.end();
    await fixture.exited;
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  await assert.rejects(initial.request("mcp.bookmarks.status"), { code: "NOT_PAIRED" });
  assert.equal((await host(directory, "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/").exited)[0], 1);
  assert.deepEqual((await fixture.hello()).payload, { protocolVersion: 1, profileId, pipeName });
  assert.equal(await readFile(profileFile, "utf8"), profileId);
  const concurrentHost = host(directory);
  assert.equal((await concurrentHost.hello()).error.code, "MCP_HOST_IN_USE");
  await concurrentHost.exited;
  const wrong = new NamedPipeBridgeClient({ profileId: randomUUID(), pipeName });
  await assert.rejects(wrong.request("mcp.bookmarks.status"), { code: "PROFILE_MISMATCH" });
  const second = new NamedPipeBridgeClient({ profileId, pipeName });
  const firstFrame = fixture.receive();
  const firstCall = initial.request("mcp.bookmarks.list", { query: "中文" });
  const first = await firstFrame;
  assert.equal(first.payload.query, "中文");
  const secondFrame = fixture.receive();
  const secondCall = second.request("mcp.bookmarks.proposals.list", {});
  const next = await secondFrame;
  assert.notEqual(next.id, first.id);
  fixture.send({ ...next, type: "response", payload: { items: ["second"] } });
  fixture.send({ ...first, type: "response", payload: { items: ["first"] } });
  assert.deepEqual(await Promise.all([firstCall, secondCall]), [{ items: ["first"] }, { items: ["second"] }]);

  const client = await stdio();
  try {
    const frame = fixture.receive();
    const call = client.request("tools/call", { name: "remarks_get_bookmark", arguments: { bookmarkId: "99" } });
    const request = await frame;
    assert.equal(request.method, "mcp.bookmarks.get");
    fixture.send({ ...request, type: "response", payload: { id: "99", title: "测试", url: "https://example.test/path?remove#no" } });
    assert.equal((await call).structuredContent.url, "https://example.test/path");

    const statusFrame = fixture.receive();
    const status = client.request("tools/call", { name: "remarks_status", arguments: {} });
    assert.equal((await statusFrame).method, "mcp.bookmarks.status");
    fixture.process.stdin.end();
    const disconnected = await status;
    assert.equal(disconnected.isError, true);
    assert.match(disconnected.content[0].text, /^EXTENSION_DISCONNECTED:/);
  } finally {
    await client.stop();
  }
  await fixture.exited;
  const replacement = host(directory);
  assert.equal((await replacement.hello(randomUUID())).error.code, "PROFILE_MISMATCH");
  await replacement.exited;
  assert.equal(await readFile(profileFile, "utf8"), profileId);
});
