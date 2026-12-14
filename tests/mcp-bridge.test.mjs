import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { setupBrowser } from "./browser-mock.mjs";
import { loadService } from "./load-service.mjs";

const connection = await loadService("src/app/services/mcpConnection.ts");
const { initializeMcpBridge } = await loadService("src/background/mcpBridge.ts");
const event = () => {
  const listeners = new Set();
  return { addListener: listener => listeners.add(listener), emit: (...args) => listeners.forEach(listener => listener(...args)) };
};

function setup({ grant = true, edge = true } = {}) {
  const { values } = setupBrowser();
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: `Windows NT 10.0 Chrome/156 ${edge ? "Edg/159.0" : ""}` });
  chrome.runtime.getManifest = () => ({ optional_permissions: ["nativeMessaging"] });
  chrome.runtime.id = "extension";
  chrome.runtime.onMessage = event();
  chrome.runtime.sendMessage = message => new Promise(resolve => chrome.runtime.onMessage.emit(message, {
    id: "extension", url: chrome.runtime.getURL("options/index.html") + "#/mcp",
  }, resolve));
  const ports = [];
  let permission = false;
  const session = {};
  chrome.storage.session = { set: async data => Object.assign(session, data), get: async () => session };
  const original = chrome.storage.local.set;
  chrome.storage.local.set = (data, done) => original(data, () => {
    done();
    chrome.storage.onChanged.emit(Object.fromEntries(Object.entries(data).map(([key, newValue]) => [key, { newValue }])), "local");
  });
  chrome.permissions = {
    request: async () => permission = grant, contains: async () => permission,
    remove: async () => { permission = false; chrome.permissions.onRemoved.emit({ permissions: ["nativeMessaging"] }); return true; },
    onRemoved: event(),
  };
  chrome.runtime.connectNative = name => {
    assert.equal(name, "com.remarks.bookmarks_mcp");
    const port = {
      messages: [], onMessage: event(), onDisconnect: event(),
      postMessage: message => port.messages.push(message), disconnect: () => { port.closed = true; },
    };
    ports.push(port);
    return port;
  };
  initializeMcpBridge();
  return { ports, values };
}

function request(port, method, payload = {}) {
  const id = crypto.randomUUID();
  port.onMessage.emit({ id, method, type: "request", payload });
  return id;
}

test("MCP 默认关闭，拒绝权限不连接，普通 Chromium 不显示开关", async () => {
  const { ports } = setup({ grant: false });
  await tick();
  assert.equal(ports.length, 0);
  await assert.rejects(connection.enableMcp(), /授权/);
  await tick();
  assert.equal(ports.length, 0);
  assert.equal((await connection.getMcpConfig()).enabled, false);
  setup({ edge: false });
  assert.equal(connection.supportsMcp(), false);
  await assert.rejects(connection.enableMcp(), /Edge/);
});

test("原生宿主握手后才接受请求，禁止助手批准，撤权即断开", async () => {
  const { ports } = setup();
  await connection.enableMcp();
  await tick();
  assert.equal(ports.length, 1);
  const [port] = ports;
  const [hello] = port.messages;
  assert.equal(hello.method, "mcp.host.hello");
  assert.equal(hello.payload.protocolVersion, 1);
  request(port, "mcp.bookmarks.status");
  await tick();
  assert.equal(port.messages.length, 1);
  port.onMessage.emit({ ...hello, type: "response" });
  const id = request(port, "mcp.bookmarks.status");
  await tick();
  assert.equal((await connection.getMcpState()).status, "connected");
  assert.equal(port.messages.at(-1).id, id);
  assert.equal(port.messages.at(-1).payload.connected, true);
  request(port, "mcp.bookmarks.proposals.apply");
  await tick();
  assert.ok(port.messages.at(-1).error);
  await chrome.permissions.remove();
  await tick();
  assert.ok(port.closed);
  assert.equal((await connection.getMcpConfig()).enabled, false);
  request(port, "mcp.bookmarks.status");
  await tick();
  assert.equal(port.messages.length, 3);
});

test("配置文件冲突有可恢复提示，重试复用原配对，停用阻止重连", async () => {
  const { ports } = setup();
  await connection.enableMcp();
  await tick();
  const [first] = ports;
  const { method, id, payload } = first.messages[0];
  first.onMessage.emit({ method, id, type: "response", error: { code: "PROFILE_MISMATCH", message: "mismatch" } });
  await tick();
  assert.match((await connection.getMcpState()).message, /配置文件/);
  await connection.enableMcp();
  await tick();
  assert.equal(ports[1].messages[0].payload.profileId, payload.profileId);
  await connection.disableMcp();
  await tick();
  assert.equal(ports[1].closed, true);
  assert.equal((await connection.getMcpState()).status, "off");
  assert.equal(await chrome.permissions.contains(), false);
});

test("临时读取失败不重置配对，缺失标识可手动重试", async () => {
  const { ports, values } = setup();
  await tick();
  const config = { enabled: false, profileId: crypto.randomUUID() };
  values[connection.MCP_CONFIG_KEY] = config;
  const originalGet = chrome.storage.local.get;
  chrome.storage.local.get = (_key, done) => {
    chrome.runtime.lastError = { message: "读取失败" };
    done({});
    chrome.runtime.lastError = undefined;
  };
  await assert.rejects(connection.enableMcp(), /读取/);
  assert.deepEqual(values[connection.MCP_CONFIG_KEY], config);
  chrome.storage.local.get = originalGet;
  chrome.storage.local.set({ [connection.MCP_CONFIG_KEY]: { enabled: true, profileId: "" } }, () => {});
  await tick();
  assert.equal((await connection.getMcpState()).status, "error");
  await connection.enableMcp();
  await tick();
  assert.ok(ports.at(-1).messages[0].payload.profileId);
  await connection.disableMcp();
});

test("MCP 配置来自握手，控制响应按请求匹配，授权信息不进入存储", async () => {
  const { ports, values } = setup();
  await connection.enableMcp();
  await tick();
  const [port] = ports;
  const [hello] = port.messages;
  const localConfig = { command: "D:/Node/node.exe", args: ["D:/书签 服务/src/server.mjs"] };
  port.onMessage.emit({ ...hello, type: "response", payload: { ...hello.payload, localConfig, lanSupported: true } });
  await tick();
  assert.deepEqual((await connection.getMcpState()).localConfig, localConfig);
  const query = { type: connection.MCP_CONTROL, method: "mcp.lan.add", payload: { name: "笔记本" } };
  chrome.runtime.onMessage.emit(query, { id: "other", url: "https://example.test" }, () => assert.fail());
  chrome.runtime.onMessage.emit(query, { id: chrome.runtime.id, url: chrome.runtime.getURL("popup/index.html") }, () => assert.fail());
  assert.equal(port.messages.length, 1);
  const created = connection.controlMcp(query.method, query.payload);
  const control = port.messages.at(-1);
  port.onMessage.emit({ ...control, type: "response", method: "mcp.lan.stop", payload: {} });
  port.onMessage.emit({ ...control, type: "response", payload: { token: "test-device-token" } });
  assert.equal((await created).token, "test-device-token");
  request(port, "mcp.bookmarks.status", { testProbe: true });
  await tick();
  assert.equal((await connection.getMcpState()).lastCall, undefined);
  request(port, "mcp.bookmarks.status");
  await tick();
  assert.ok((await connection.getMcpState()).lastCall > 0);
  assert.ok(!JSON.stringify([values, await connection.getMcpState()]).includes("test-device-token"));
  const interrupted = assert.rejects(connection.controlMcp("mcp.lan.status"), /断开/);
  await connection.disableMcp();
  await interrupted;
});

test("生成可粘贴的 JSON 和 TOML，保留中文及空格，排除额外参数和无效路径", async () => {
  const { parseLocalConfig, localClientConfig, remoteClientConfig } = await loadService("src/app/services/mcpClientConfig.ts");
  const config = parseLocalConfig({ command: '"C:\\Program Files\\node.exe"', args: ["D:\\文档\\MCP 服务\\server.mjs"], extra: true });
  assert.deepEqual(config, { command: "C:/Program Files/node.exe", args: ["D:/文档/MCP 服务/server.mjs"] });
  assert.deepEqual(JSON.parse(localClientConfig(config, "json")).mcpServers["remarks-bookmarks"], config);
  assert.match(localClientConfig(config, "toml"), /\[mcp_servers\.remarks-bookmarks\]\ncommand = "C:\/Program Files\/node.exe"/);
  for (const invalid of [null, { ...config, args: ["server.mjs"] }, { ...config, args: [...config.args, "--extra"] }, { ...config, command: "C:/bad.exe" }]) assert.equal(parseLocalConfig(invalid), undefined);
  const access = { url: "https://example.test/mcp", token: "test-token", certificate: "do-not-include" };
  const direct = JSON.parse(remoteClientConfig(access, "json")).mcpServers["remarks-bookmarks"];
  assert.deepEqual(direct, { type: "http", url: access.url, headers: { Authorization: "Bearer test-token" } });
  assert.match(remoteClientConfig(access, "toml"), /http_headers = \{ Authorization = "Bearer test-token" \}/);
});
