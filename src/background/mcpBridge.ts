import {
  controlMethods, disableMcp, getMcpConfig, MCP_CONFIG_KEY, MCP_CONTROL, MCP_PERMISSION, MCP_STATE_KEY, supportsMcp, type McpState,
} from "../app/services/mcpConnection";
import { parseLocalConfig } from "../app/services/mcpClientConfig";
import { handleMcpRequest } from "../app/services/mcpProposals";

const HELLO = "mcp.host.hello";
const RETRY_DELAYS = [1000, 3000, 10000];
const MAX_BYTES = 1_048_576;
const encoder = new TextEncoder();
const withinLimit = (message: unknown) => encoder.encode(JSON.stringify(message)).length <= MAX_BYTES;

function report(state: McpState) {
  void chrome.storage.session.set({ [MCP_STATE_KEY]: state }).catch(() => undefined);
}

export function initializeMcpBridge() {
  if (!supportsMcp()) return;
  let generation = 0;
  let port: chrome.runtime.Port | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry = 0;
  let connected: McpState | undefined;
  const pending = new Map<string, { method: string; reply: (response: unknown) => void; timeout: ReturnType<typeof setTimeout> }>();

  function finish(id: string, result: unknown) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    clearTimeout(entry.timeout);
    entry.reply(result);
  }

  chrome.runtime.onMessage?.addListener((message, sender, reply) => {
    if (message?.type !== MCP_CONTROL || sender.id !== chrome.runtime.id ||
        sender.url?.split("#")[0] !== chrome.runtime.getURL("options/index.html") ||
        !controlMethods.includes(message.method)) return false;
    if (!port || !connected?.lanSupported || !withinLimit(message) || pending.size >= 16) {
      reply({ error: "请先连接浏览器并确认已安装新版宿主。" });
      return false;
    }
    const id = crypto.randomUUID();
    const timeout = setTimeout(() => finish(id, { error: "操作超时，请刷新状态后重试。" }), 20000);
    pending.set(id, { method: message.method, reply, timeout });
    try {
      port.postMessage({ id, type: "request", method: message.method, payload: message.payload });
    } catch {
      finish(id, { error: "连接已断开，请重新连接浏览器。" });
    }
    return true;
  });

  function disconnect() {
    generation++;
    connected = undefined;
    for (const id of pending.keys()) finish(id, { error: "浏览器已断开。" });
    clearTimeout(timer);
    const previous = port;
    port = undefined;
    previous?.disconnect();
  }

  function fail(message: string, retryable = true) {
    disconnect();
    report({ status: "error", message });
    if (retryable && retry < RETRY_DELAYS.length) {
      timer = setTimeout(() => void connect(), RETRY_DELAYS[retry++]);
    }
  }

  function permissionRemoved() {
    disconnect();
    report({ status: "off" });
    void disableMcp(false).catch(() => report({ status: "error", message: "权限已撤销，请检查扩展存储。" }));
  }

  async function connect() {
    disconnect();
    const attempt = generation;
    try {
      const { enabled, profileId } = await getMcpConfig();
      if (generation !== attempt) return;
      if (!enabled) return report({ status: "off" });
      if (!profileId) return fail("配对标识缺失，请重新连接。", false);
      const granted = await chrome.permissions.contains(MCP_PERMISSION);
      if (generation !== attempt) return;
      if (!granted) return permissionRemoved();
      report({ status: "connecting" });
      const native = chrome.runtime.connectNative("com.remarks.bookmarks_mcp");
      port = native;
      const helloId = crypto.randomUUID();
      let ready = false;
      native.onDisconnect.addListener(() => {
        const detail = chrome.runtime.lastError?.message;
        if (generation !== attempt) return;
        port = undefined;
        if (/not found|forbidden/i.test(detail ?? "")) {
          fail("找不到本机宿主或扩展 ID 不匹配。请安装 Edge 宿主后重试。", false);
        } else {
          fail("本机连接已断开，请检查 Edge 宿主是否安装并重试。");
        }
      });
      native.onMessage.addListener(async message => {
        if (generation !== attempt || !message || !withinLimit(message)) return;
        const { id, type, method, payload, error } = message;
        if (!ready) {
          if (type !== "response" || id !== helloId || method !== HELLO) return;
          if (error?.code === "PROFILE_MISMATCH") return fail("已配对其他 Edge 配置文件，请切换到原配置文件或重新配对。", false);
          if (error?.code === "MCP_HOST_IN_USE") return fail("另一个 Edge 配置文件正在使用 MCP，请先断开它。", false);
          if (error || payload?.protocolVersion !== 1 || payload.profileId !== profileId) {
            return fail("配对失败，请更新本机宿主并重试。", false);
          }
          clearTimeout(timer);
          ready = true;
          retry = 0;
          const config = parseLocalConfig(payload.localConfig);
          connected = { status: "connected", lanSupported: payload.lanSupported === true, ...(config ? { localConfig: config } : {}) };
          return report(connected);
        }
        if (type === "response" && pending.get(id)?.method === method) {
          return finish(id, error ? { error: error.message || "宿主请求失败。" } : { payload });
        }
        if (type !== "request" || typeof id !== "string" || !/^[\w.:-]{1,128}$/.test(id) ||
            typeof method !== "string" || !method || method.length > 128 || error) return;
        const reply = { id, type: "response", method };
        const result = await handleMcpRequest(method, payload).then(
          data => ({ ...reply, payload: data }),
          () => ({ ...reply, error: { code: "REQUEST_REJECTED", message: "请求未完成，请检查参数、白名单和提案状态。" } }),
        );
        if (generation !== attempt) return;
        try {
          if (connected && "payload" in result && !payload?.remoteDeviceId && !payload?.testProbe) {
            connected = { ...connected, lastCall: Date.now() };
            report(connected);
          }
          native.postMessage(withinLimit(result) ? result : {
            ...reply, error: { code: "RESULT_TOO_LARGE", message: "结果过大，请缩小查询范围。" },
          });
        } catch {
          fail("本机连接中断，请先核对提案记录再重试。");
        }
      });
      timer = setTimeout(() => fail("本机宿主未响应，请检查安装后重试。"), 10000);
      native.postMessage({ id: helloId, type: "request", method: HELLO, payload: { protocolVersion: 1, profileId } });
    } catch {
      if (generation === attempt) fail("无法连接本机宿主，请检查权限和安装后重试。");
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[MCP_CONFIG_KEY]) return;
    retry = 0;
    void connect();
  });
  chrome.permissions.onRemoved.addListener(removed => {
    if (removed.permissions?.includes("nativeMessaging")) permissionRemoved();
  });
  void connect();
}
