import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { isIPv4 } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { checkServerIdentity } from "node:tls";
import { fileURLToPath } from "node:url";

const directory = join(process.env.LOCALAPPDATA || join(homedir(), ".config"), "richkobe Bookmarks", "Connector");
const storage = join(directory, "device.json");

function parseAccess(text) {
  if (!text || text.length > 16384) throw new Error();
  const { url, token, certificate, fingerprint } = JSON.parse(text.trim());
  const endpoint = new URL(url);
  const host = endpoint.hostname;
  const privateAddress = /^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host);
  if (!isIPv4(host) || !(privateAddress || (process.env.REMARKS_MCP_LOOPBACK_ONLY === "1" && host === "127.0.0.1")) ||
      endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.pathname !== "/mcp" ||
      endpoint.search || endpoint.hash || !/^[a-zA-Z0-9_-]{43}$/.test(token)) throw new Error();
  const trusted = new X509Certificate(certificate);
  if (trusted.fingerprint256 !== fingerprint || !trusted.checkIP(host) || Date.parse(trusted.validTo) <= Date.now()) throw new Error();
  return { url: endpoint.href, token, certificate: trusted.toString(), fingerprint };
}

function setup(file) {
  const text = file ? readFileSync(file, "utf8") : execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-Clipboard -Raw"], {
    encoding: "utf8", windowsHide: true, maxBuffer: 32768, stdio: ["ignore", "pipe", "ignore"],
  });
  const access = parseAccess(text);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(`${storage}.tmp`, JSON.stringify(access), { mode: 0o600 });
  renameSync(`${storage}.tmp`, storage);
  const command = process.execPath.replaceAll("\\", "/");
  const args = [fileURLToPath(import.meta.url).replaceAll("\\", "/")];
  const json = JSON.stringify({ mcpServers: { "remarks-bookmarks": { command, args } } }, null, 2);
  const toml = `[mcp_servers.remarks-bookmarks]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}`;
  writeFileSync(join(directory, "client.json"), json);
  writeFileSync(join(directory, "client.toml"), toml);
  console.log(`已导入 ${access.url}\n请与主机核对证书指纹 SHA-256\n${access.fingerprint}`);
  console.log(`\n通用 JSON\n${json}\n\nCodex TOML\n${toml}\n\n配置文件保存在 ${directory}`);
  console.log("请将对应格式复制到助手的 MCP 设置，重启助手后运行 remarks_status。请妥善保管含授权信息的导入文件。");
}

function send(access, line, version) {
  return new Promise((resolve, reject) => {
    const client = request(access.url, {
      method: "POST", ca: access.certificate, rejectUnauthorized: true, minVersion: "TLSv1.2", agent: false,
      signal: AbortSignal.timeout(40000),
      checkServerIdentity(hostname, certificate) {
        return checkServerIdentity(hostname, certificate) ||
          (certificate.fingerprint256 !== access.fingerprint ? new Error("Certificate changed") : undefined);
      },
      headers: {
        Authorization: `Bearer ${access.token}`, Accept: "application/json, text/event-stream", "Content-Type": "application/json",
        ...(version ? { "MCP-Protocol-Version": version } : {}),
      },
    }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", part => {
        body += part;
        if (body.length > 2_500_000) response.destroy(new Error());
      });
      response.once("error", reject);
      response.once("end", () => {
        if (response.statusCode === 202) return resolve();
        if (response.statusCode !== 200) return reject(Object.assign(new Error(), { status: response.statusCode }));
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    client.on("error", reject);
    client.end(line);
  });
}

async function serve() {
  const access = parseAccess(readFileSync(storage, "utf8"));
  let version;
  for await (const line of createInterface({ input: process.stdin })) {
    let message;
    try {
      message = JSON.parse(line);
      if (Buffer.byteLength(line) > 65536 || !message || Array.isArray(message)) throw new Error();
      const reply = await send(access, line, version);
      if (message.id === undefined) continue;
      if (!reply || reply.id !== message.id || reply.jsonrpc !== "2.0") throw new Error();
      if (message.method === "initialize") version = reply.result?.protocolVersion;
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    } catch (error) {
      if (message?.id === undefined) continue;
      const reason = error.status === 401 ? "设备授权已失效，请重新添加设备并导入授权。" :
        error.status === 429 ? "调用频繁，请稍后重试。" : "请检查主机 Edge、局域网共享、地址及证书。提案失败请先在主机核对。";
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: reason } })}\n`);
    }
  }
}

try {
  if (process.argv[2] === "--setup") setup(process.argv[3]);
  else await serve();
} catch {
  console.error("配置无效或无法读取。请在主机复制连接器配置或导出授权 JSON，再运行 setup.cmd 导入。");
  process.exitCode = 1;
}
