import type { DeviceAccess, LocalConfig } from "./mcpConnection";

export type ClientFormat = "json" | "toml";
const name = "remarks-bookmarks";

export function parseLocalConfig(data: unknown): LocalConfig | undefined {
  if (!data || typeof data !== "object") return;
  const { command, args } = data as Partial<LocalConfig>;
  if (typeof command !== "string" || !Array.isArray(args) || args.length !== 1 || typeof args[0] !== "string") return;
  const normalize = (value: string) => value.trim().replace(/^"(.*)"$/, "$1").replaceAll("\\", "/");
  const executable = normalize(command);
  const script = normalize(args[0]);
  if (!/^[a-z]:\/(?:[^<>:"|?*\u0000-\u001f]+\/)?node\.exe$/i.test(executable) ||
      !/^[a-z]:\/(?:[^<>:"|?*\u0000-\u001f]+\/)?server\.mjs$/i.test(script)) return;
  return { command: executable, args: [script] };
}

export function localClientConfig(config: LocalConfig, format: ClientFormat) {
  if (format === "toml") return `[mcp_servers.${name}]\ncommand = ${JSON.stringify(config.command)}\nargs = ${JSON.stringify(config.args)}`;
  return JSON.stringify({ mcpServers: { [name]: config } }, null, 2);
}

export function remoteClientConfig({ url, token }: DeviceAccess, format: ClientFormat) {
  const headers = { Authorization: `Bearer ${token}` };
  if (format === "toml") return `[mcp_servers.${name}]\nurl = ${JSON.stringify(url)}\nhttp_headers = { Authorization = ${JSON.stringify(headers.Authorization)} }`;
  return JSON.stringify({ mcpServers: { [name]: { type: "http", url, headers } } }, null, 2);
}
