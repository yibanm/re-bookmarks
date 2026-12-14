import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { request as httpsRequest } from "node:https";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { FrameDecoder, NamedPipeBridgeClient, encodeFrame } from "../src/protocol.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const extensionId = "bkkpcjmbhiobnamokngmiclpmfepmhom";
const profileId = randomUUID();
const pipeName = `remarks.test.${randomUUID()}`;
const env = { ...process.env, REMARKS_MCP_PIPE_NAME: pipeName, REMARKS_PROFILE_ID: profileId, REMARKS_MCP_LOOPBACK_ONLY: "1" };

function host(directory, origin = `chrome-extension://${extensionId}/`) {
  const process = spawn(join(directory, "remarks-mcp-native-host.exe"), [origin], { env, windowsHide: true });
  const exited = once(process, "exit");
  const decoder = new FrameDecoder();
  process.stderr.on("data", bytes => console.error(bytes.toString()));
  process.stdout.on("data", chunk => decoder.push(chunk));
  const receive = async () => (await once(decoder, "message", { signal: AbortSignal.timeout(16000) }))[0];
  const send = (message) => process.stdin.write(encodeFrame(message));
  const hello = async (profile = profileId) => {
    const reply = receive();
    send({ type: "request", id: "hello", method: "mcp.host.hello", payload: { protocolVersion: 1, profileId: profile } });
    return reply;
  };
  const control = async (method, payload = {}) => {
    const id = randomUUID();
    const reply = receive();
    send({ type: "request", id, method: `mcp.lan.${method}`, payload });
    const response = await reply;
    assert.equal(response.id, id);
    return response;
  };
  return { hello, send, receive, exited, process, control };
}

async function stdio(profile = profileId, script = join(root, "src/server.mjs"), environment = env) {
  const child = spawn(process.execPath, [script], {
    env: { ...environment, REMARKS_PROFILE_ID: profile }, windowsHide: true,
  });
  const reader = createInterface({ input: child.stdout });
  const exited = once(child, "exit");
  let id = 0;
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const request = async (method, params) => {
    const line = once(reader, "line", { signal: AbortSignal.timeout(16000) });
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
  skip: process.platform !== "win32", timeout: 180_000,
}, async (context) => {
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "install-edge-host.ps1",
    "-ExtensionId", extensionId, "-NoRegister"], { cwd: root, windowsHide: true });
  const directory = await mkdtemp(join(root, "native-host/bin/fixture-"));
  const staging = join(root, "native-host/bin/staging");
  const copyHost = destination => cp(staging, destination, {
    recursive: true, filter: name => !/(?:paired-profile\.txt|profile-path\.txt|lan-state-[^\\/]+)$/.test(name),
  });
  await copyHost(directory);
  const profileFile = join(directory, "paired-profile.txt");
  const initial = new NamedPipeBridgeClient({ profileFile, profileId: null, pipeName });
  const fixture = host(directory);
  let restart;
  context.after(async () => {
    fixture.process.stdin.end();
    await fixture.exited;
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  });
  await assert.rejects(initial.request("mcp.bookmarks.status"), { code: "NOT_PAIRED" });
  assert.equal((await host(directory, "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/").exited)[0], 1);
  const handshake = (await fixture.hello()).payload;
  assert.equal(handshake.protocolVersion, 1);
  assert.equal(handshake.profileId, profileId);
  assert.equal(handshake.pipeName, pipeName);
  assert.equal(handshake.lanSupported, true);
  assert.equal(handshake.localConfig.command.toLowerCase(), process.execPath.toLowerCase());
  assert.equal(handshake.localConfig.args[0].toLowerCase(), join(root, 'src/server.mjs').toLowerCase());
  const probe = fixture.receive();
  fixture.send({ type: 'request', id: 'probe', method: 'mcp.host.test', payload: {} });
  const request = await probe;
  assert.equal(request.method, 'mcp.bookmarks.status');
  assert.equal(request.payload.testProbe, true);
  const probeReply = fixture.receive();
  fixture.send({ ...request, type: 'response', payload: { connected: true, protocolVersion: 1, pendingProposals: 0 } });
  assert.deepEqual((await probeReply).payload, { connected: true });
  assert.equal(await readFile(profileFile, "utf8"), profileId);
  const concurrentHost = host(directory);
  assert.equal((await concurrentHost.hello()).error.code, "MCP_HOST_IN_USE");
  await concurrentHost.exited;
  const wrong = new NamedPipeBridgeClient({ profileId: randomUUID(), pipeName });
  await assert.rejects(wrong.request("mcp.bookmarks.status"), { code: "PROFILE_MISMATCH" });
  const second = new NamedPipeBridgeClient({ profileId, pipeName });
  await assert.rejects(second.request("mcp.bookmarks.status", { remoteDeviceId: randomUUID(), remoteDeviceName: "test" }), { code: "METHOD_NOT_ALLOWED" });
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

  await context.test("isolated HTTPS, remote device access and revocation", async () => {
    const address = "127.0.0.1";
    const reserved = createServer();
    reserved.listen(0, address);
    await once(reserved, "listening");
    const port = reserved.address().port;
    try {
      const initial = await fixture.control("status");
      assert.equal(initial.error, undefined);
      assert.equal(initial.payload.running, false);
      assert.deepEqual(initial.payload.addresses, [address]);
      assert.equal((await fixture.control("start", { address: "0.0.0.0", port })).error.code, "INVALID_ADDRESS");
      assert.equal((await fixture.control("start", { address, port })).error?.code, "PORT_IN_USE");
    } finally {
      reserved.close();
    }
    const started = await fixture.control("start", { address, port });
    assert.equal(started.error, undefined);
    assert.equal(started.payload.running, true);
    const access = (await fixture.control("add", { name: "测试电脑" })).payload;
    const { url, certificate, fingerprint, token, deviceId } = access;
    assert.equal(url, `https://${address}:${port}/mcp`);
    assert.equal(typeof token, "string");
    assert.equal((await fixture.control("status")).payload.token, undefined);
    const post = (message, headers = {}) => new Promise((resolve, reject) => {
      const request = httpsRequest(url, { method: "POST", ca: certificate, agent: false, headers: {
        Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers,
      } }, response => {
        let body = "";
        response.setEncoding("utf8").on("data", part => { body += part; });
        response.on("end", () => resolve({ code: response.statusCode, result: body ? JSON.parse(body).result : null }));
      });
      request.on("error", reject);
      request.end(JSON.stringify({ jsonrpc: "2.0", id: 1, ...message }));
    });
    const list = { method: "tools/list", params: {} };
    assert.equal((await post(list, { Authorization: "" })).code, 401);
    assert.equal((await post(list, { Origin: "https://example.test" })).code, 403);
    assert.equal((await post(list, { Host: `${address}:123` })).code, 403);
    const tools = await post(list);
    assert.equal(tools.code, 200);
    assert.deepEqual(tools.result.tools.map(tool => tool.name).sort(), ["remarks_get_bookmark", "remarks_list_bookmarks", "remarks_propose_bookmark_change", "remarks_status"]);
    const unknown = await post({ method: "tools/call", params: { name: "remarks_cancel_proposal", arguments: { proposalId: "1" } } });
    assert.equal(unknown.result?.structuredContent, undefined);
    const forged = await post({ method: "tools/call", params: { name: "remarks_get_bookmark", arguments: { bookmarkId: "1", remoteDeviceName: "forged" } } });
    assert.equal(forged.result.isError, true);
    const remote = fixture.receive();
    const read = post({ method: "tools/call", params: { name: "remarks_get_bookmark", arguments: { bookmarkId: "123" } } });
    const query = await remote;
    assert.deepEqual(query.payload, { bookmarkId: "123", remoteDeviceId: deviceId, remoteDeviceName: "测试电脑" });
    fixture.send({ ...query, type: "response", payload: { id: "123", title: "示例", url: "https://example.test/page?private" } });
    assert.equal((await read).result.structuredContent.url, "https://example.test/page");
    const setup = join(directory, "access.json");
    const connector = join(root, "connector/connector.mjs");
    const environment = { ...env, LOCALAPPDATA: directory };
    await writeFile(setup, JSON.stringify({ url, token, certificate, fingerprint: "invalid" }));
    assert.throws(() => execFileSync(process.execPath, [connector, "--setup", setup], { env: environment, windowsHide: true, stdio: "ignore" }));
    await writeFile(setup, JSON.stringify({ url, token, certificate, fingerprint }));
    const result = execFileSync(process.execPath, [connector, "--setup", setup], { env: environment, windowsHide: true, encoding: "utf8" });
    assert.equal(result.includes(token), false);
    assert.match(result, /mcp_servers.remarks-bookmarks/);
    const client = await stdio(profileId, connector, environment);
    try {
      assert.equal((await client.request("tools/list", {})).tools.length, 4);
      const frame = fixture.receive();
      const change = client.request("tools/call", { name: "remarks_propose_bookmark_change", arguments: { action: "rename", bookmarkId: "42", title: "new" } });
      const proposal = await frame;
      assert.equal(proposal.payload.remoteDeviceId, deviceId);
      fixture.send({ ...proposal, type: "response", payload: { id: "p1", action: "rename", status: "pending", createdAt: 1, updatedAt: 1, count: 1 } });
      assert.equal((await change).structuredContent.status, "pending");
    } finally {
      await client.stop();
    }
    const stopped = (await fixture.control("stop")).payload;
    assert.equal(stopped.running, false);
    assert.equal(typeof stopped.devices[0].lastSeenAt, "number");
    await assert.rejects(post(list));
    assert.equal((await fixture.control("start", { address, port })).payload.fingerprint, fingerprint);
    assert.equal((await post(list)).code, 200);
    assert.equal((await fixture.control("revoke", { id: deviceId })).payload.devices.length, 0);
    assert.equal((await post(list)).code, 401);
    const another = (await fixture.control("add", { name: "升级回归" })).payload;
    const recordDir = (await readdir(directory)).find(name => name.startsWith("lan-state-"));
    assert.equal((await readFile(join(directory, recordDir, "devices.json"), "utf8")).includes(another.token), false);
    const withDevice = () => post(list, { Authorization: `Bearer ${another.token}` });
    assert.equal((await withDevice()).code, 200);
    restart = { address, port, withDevice, fingerprint };
  });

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
  if (restart) await context.test("upgrade preserves pairing, public certificate and devices while defaulting to offline", async () => {
    const { address, port, withDevice, fingerprint } = restart;
    await assert.rejects(withDevice());
    const upgraded = await mkdtemp(join(directory, "升级-"));
    await copyHost(upgraded);
    await writeFile(join(upgraded, "profile-path.txt"), `\uFEFF${profileFile}\r\n`);
    const server = host(upgraded);
    try {
      assert.equal((await server.hello()).payload.profileId, profileId);
      const status = (await server.control("status")).payload;
      assert.equal(status.running, false);
      assert.equal(status.devices.length, 1);
      assert.equal(status.devices[0].name, "升级回归");
      const restarted = await server.control("start", { address, port });
      assert.equal(restarted.error, undefined);
      assert.equal(restarted.payload.fingerprint, fingerprint);
      assert.equal((await withDevice()).code, 200);
      assert.equal((await server.control("stop")).payload.running, false);
      await assert.rejects(withDevice());
    } finally {
      server.process.stdin.end();
      await server.exited;
    }
  });
});
