import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { NamedPipeBridgeClient } from "./protocol.mjs";
import { createMcpServer } from "./server.mjs";

const maxBytes = 64 * 1024;
const digest = value => createHash("sha256").update(value).digest("hex");
const privateIps = new BlockList();
privateIps.addSubnet("10.0.0.0", 8);
privateIps.addSubnet("172.16.0.0", 12);
privateIps.addSubnet("192.168.0.0", 16);

function addresses() {
  return Object.values(networkInterfaces()).flat().filter(entry => entry.family === "IPv4" && (
    process.env.REMARKS_MCP_LOOPBACK_ONLY === "1" ? entry.address === "127.0.0.1" :
      !entry.internal && privateIps.check(entry.address)
  ));
}

function sameNetwork(ip, entry) {
  if (!isIPv4(ip) || (!privateIps.check(ip) && ip !== "127.0.0.1")) return false;
  const mask = entry.netmask.split(".").map(Number);
  const octets = entry.address.split(".");
  return ip.split(".").every((part, index) => (part & mask[index]) === (octets[index] & mask[index]));
}

class ControlError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

class Devices {
  constructor(directory) {
    this.path = join(directory, "devices.json");
    this.records = existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf8")) : [];
  }

  save(records) {
    writeFileSync(`${this.path}.tmp`, JSON.stringify(records), { mode: 0o600 });
    renameSync(`${this.path}.tmp`, this.path);
    this.records = records;
  }

  publicList() {
    return this.records.map(({ id, name, createdAt, lastSeenAt }) => ({ id, name, createdAt, lastSeenAt }));
  }

  add(name) {
    if (typeof name !== "string" || !name.trim() || name.length > 48 || /[\p{Cc}\p{Cf}]/u.test(name)) {
      throw new ControlError("INVALID_NAME", "请输入 1 至 48 个字符的设备名称。");
    }
    if (this.records.length >= 64) throw new ControlError("DEVICE_LIMIT", "已授权 64 台设备，请先撤销不用的设备。");
    if (this.records.some(record => record.name === name.trim())) throw new ControlError("DUPLICATE_NAME", "请使用不同的名称区分设备。");
    const token = randomBytes(32).toString("base64url");
    const deviceId = randomUUID();
    this.save([...this.records, { id: deviceId, name: name.trim(), createdAt: Date.now(), hash: digest(token) }]);
    return { token, deviceId };
  }

  revoke(id) {
    if (!this.records.some(record => record.id === id)) throw new ControlError("UNKNOWN_DEVICE", "该设备已被撤销，请刷新列表。");
    this.save(this.records.filter(record => record.id !== id));
  }

  authorize(header) {
    const match = /^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(header);
    if (!match) return;
    const hash = digest(match[1]);
    const record = this.records.find(device => device.hash === hash);
    if (record && Date.now() - (record.lastSeenAt || 0) >= 10000) {
      record.lastSeenAt = Date.now();
      this.save(this.records);
    }
    return record;
  }
}

function reject(response, status, headers = {}) {
  response.writeHead(status, { Connection: "close", ...headers });
  response.end();
}

async function serve(request, response, { entry, url, bridge, devices, quota }) {
  const { headers, socket } = request;
  if (!sameNetwork(socket.remoteAddress, entry) || headers.host !== url.host || headers.origin !== undefined) return reject(response, 403);
  if (request.url !== "/mcp") return reject(response, 404);
  if (request.method !== "POST") return reject(response, 405, { Allow: "POST" });
  if (Date.now() >= quota.resetAt) {
    quota.resetAt = Date.now() + 60_000;
    quota.counts.clear();
  }
  const count = quota.counts.get(socket.remoteAddress) ?? 0;
  if (count >= 180) return reject(response, 429, { "Retry-After": "60" });
  quota.counts.set(socket.remoteAddress, count + 1);
  const device = devices.authorize(headers.authorization);
  if (!device) return reject(response, 401, { "WWW-Authenticate": "Bearer" });
  if (Number(headers["content-length"]) > maxBytes) return reject(response, 413);
  const chunks = [];
  let length = 0;
  for await (const bytes of request) {
    length += bytes.length;
    if (length > maxBytes) return reject(response, 413);
    chunks.push(bytes);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  if (body.trimStart().startsWith("[")) return reject(response, 400);
  const webHeaders = new Headers();
  for (const name of ["content-type", "accept", "mcp-protocol-version"]) {
    if (headers[name]) webHeaders.set(name, headers[name]);
  }
  const server = createMcpServer({
    request(method, input) {
      if (socket.destroyed || !devices.records.includes(device)) throw new Error("Disconnected");
      return bridge.request(method, { ...input, remoteDeviceId: device.id, remoteDeviceName: device.name });
    },
  }, { remote: true });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    const result = await transport.handleRequest(new Request(url, { method: "POST", body, headers: webHeaders }));
    if (!devices.records.includes(device)) return reject(response, 401);
    response.writeHead(result.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(Buffer.from(await result.arrayBuffer()));
  } finally {
    await server.close();
  }
}

class LanService {
  constructor({ directory, session }) {
    this.devices = new Devices(directory);
    this.bridge = new NamedPipeBridgeClient({ lanSession: session });
  }

  async start({ address, port }, tls) {
    if (this.server) throw new ControlError("ALREADY_STARTED", "请先关闭共享再切换地址或端口。");
    const entry = addresses().find(item => item.address === address);
    if (!entry) throw new ControlError("INVALID_ADDRESS", "此局域网地址不可用，请刷新地址后再试。");
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new ControlError("INVALID_PORT", "端口必须在 1024 到 65535 之间。");
    const cert = new X509Certificate(tls.cert);
    if (!cert.checkIP(address)) throw new ControlError("INVALID_CERTIFICATE", "证书地址与所选局域网地址不一致。");
    const url = new URL(`https://${address}:${port}/mcp`);
    const settings = { entry, url, bridge: this.bridge, devices: this.devices, quota: { resetAt: 0, counts: new Map() } };
    const server = createServer({ ...tls, minVersion: "TLSv1.2", handshakeTimeout: 5000, headersTimeout: 7000, requestTimeout: 10000 }, (request, response) => {
      void serve(request, response, settings).catch(() => {
        if (response.headersSent) response.destroy();
        else reject(response, 500);
      });
    });
    server.maxConnections = 32;
    server.setTimeout(40_000);
    const ready = once(server, "listening");
    server.listen({ host: address, port, exclusive: true });
    try { await ready; }
    catch (error) {
      if (error.code === "EADDRINUSE") throw new ControlError("PORT_IN_USE", "端口已被占用，请换一个端口。");
      throw new ControlError("LISTEN_FAILED", "无法监听此地址和端口，请检查本机网络。");
    }
    this.server = server;
    this.endpoint = { address, port, url: url.href, certificate: tls.cert, fingerprint: cert.fingerprint256 };
    this.monitor = setInterval(() => {
      if (!addresses().some(item => item.address === address && item.netmask === entry.netmask)) this.stop();
    }, 3000);
  }

  stop() {
    clearInterval(this.monitor);
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = this.endpoint = undefined;
  }

  async control({ method, payload, tls }) {
    let added;
    switch (method) {
      case "mcp.lan.start": await this.start(payload, tls); break;
      case "mcp.lan.stop": this.stop(); break;
      case "mcp.lan.add":
        if (!this.server) throw new ControlError("NOT_RUNNING", "请先开启局域网共享。");
        added = this.devices.add(payload.name);
        break;
      case "mcp.lan.revoke": this.devices.revoke(payload.id); break;
      case "mcp.lan.status": break;
      default: throw new ControlError("UNKNOWN_OPERATION", "未知的局域网操作。");
    }
    return { running: Boolean(this.server), addresses: addresses().map(entry => entry.address),
      devices: this.devices.publicList(), ...this.endpoint, ...added };
  }
}

async function run() {
  const input = createInterface({ input: process.stdin });
  let service;
  input.on("close", () => service?.stop());
  for await (const line of input) {
    const request = JSON.parse(line);
    if (!service) {
      service = new LanService(request);
      continue;
    }
    const reply = { type: "response", id: request.id, method: request.method };
    try { reply.payload = await service.control(request); }
    catch (error) {
      reply.error = error instanceof ControlError ? { code: error.code, message: error.message } :
        { code: "LAN_FAILED", message: "局域网操作失败，请检查服务安装和设备数据目录。" };
    }
    process.stdout.write(`${JSON.stringify(reply)}\n`);
  }
  service?.stop();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(() => process.exit(1));
}
