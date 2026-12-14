import { setStorageValue } from "./storage";
import { withStorageMutation } from "./storageMutation";

export const MCP_CONFIG_KEY = "remarks.mcpConfig";
export const MCP_STATE_KEY = "remarks.mcpState";
export const MCP_PERMISSION = { permissions: ["nativeMessaging"] };
export type LocalConfig = { command: string; args: [string] };
export type McpState = {
  status: "off" | "connecting" | "connected" | "error";
  message?: string;
  localConfig?: LocalConfig;
  lanSupported?: boolean;
  lastCall?: number;
};
export type LanDevice = { id: string; name: string; createdAt: number; lastSeenAt?: number };
export type LanState = {
  running: boolean;
  addresses: string[];
  address?: string;
  port?: number;
  url?: string;
  certificate?: string;
  fingerprint?: string;
  devices: LanDevice[];
};
export type DeviceAccess = Required<Pick<LanState, "url" | "certificate" | "fingerprint">> & { token: string };
export const MCP_CONTROL = "remarks.mcp.control";
export const controlMethods = ["mcp.lan.status", "mcp.lan.start", "mcp.lan.stop", "mcp.lan.add", "mcp.lan.revoke", "mcp.host.test"] as const;
type ControlMethod = typeof controlMethods[number];

export async function controlMcp(method: "mcp.host.test"): Promise<{ connected: boolean }>;
export async function controlMcp(method: "mcp.lan.add", payload: { name: string }): Promise<LanState & DeviceAccess & { deviceId: string }>;
export async function controlMcp(method: ControlMethod, payload?: Record<string, unknown>): Promise<LanState>;
export async function controlMcp(method: ControlMethod, payload = {}) {
  const reply = await chrome.runtime.sendMessage({ type: MCP_CONTROL, method, payload });
  if (!reply?.payload || reply.error) throw new Error(reply?.error || "宿主没有响应，请检查安装并重新连接。");
  return reply.payload;
}
type McpConfig = { enabled: boolean; profileId?: string; revision?: string };

export function supportsMcp() {
  return typeof chrome !== "undefined" && Boolean(chrome.runtime?.getManifest?.().optional_permissions?.includes("nativeMessaging")) &&
    /Windows NT/.test(navigator.userAgent) && /\bEdg\//.test(navigator.userAgent);
}

export function getMcpConfig() {
  return new Promise<McpConfig>((resolve, reject) => {
    chrome.storage.local.get(MCP_CONFIG_KEY, result => {
      if (chrome.runtime.lastError) return reject(new Error("读取本机配对设置失败，请重试。"));
      resolve(result[MCP_CONFIG_KEY] ?? { enabled: false });
    });
  });
}

export async function getMcpState(): Promise<McpState> {
  const result = await chrome.storage.session.get(MCP_STATE_KEY);
  return result[MCP_STATE_KEY] ?? { status: "off" };
}

export async function enableMcp() {
  if (!supportsMcp()) throw new Error("本机 MCP 仅支持 Windows 上的 Microsoft Edge");
  const granted = await chrome.permissions.request(MCP_PERMISSION);
  if (!granted) throw new Error("未授权与本机应用通信，MCP 保持关闭。");
  await withStorageMutation(MCP_CONFIG_KEY, async () => {
    const config = await getMcpConfig();
    await setStorageValue<McpConfig>(MCP_CONFIG_KEY, {
      enabled: true, profileId: config.profileId || crypto.randomUUID(), revision: crypto.randomUUID(),
    });
  });
}

export async function disableMcp(revokePermission = true) {
  try {
    await withStorageMutation(MCP_CONFIG_KEY, async () => {
      const config = await getMcpConfig();
      if (config.enabled) await setStorageValue(MCP_CONFIG_KEY, { ...config, enabled: false });
    });
  } finally {
    if (revokePermission) await chrome.permissions.remove(MCP_PERMISSION);
  }
}
