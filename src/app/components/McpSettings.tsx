import { useEffect, useState } from "react";
import { ArrowUpRight, Cable, RefreshCw } from "lucide-react";
import {
  disableMcp, enableMcp, getMcpConfig, getMcpState, MCP_CONFIG_KEY, MCP_STATE_KEY, supportsMcp, type McpState,
} from "../services/mcpConnection";
import { Switch } from "./Switch";

const labels = { off: "已关闭", connecting: "连接中", connected: "已连接", error: "未连接" };

export function McpSettings() {
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<McpState>({ status: "off" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const supported = supportsMcp();

  useEffect(() => {
    if (!supported) return;
    let revision = 0;
    const refresh = async () => {
      const current = ++revision;
      try {
        const [config, status] = await Promise.all([getMcpConfig(), getMcpState()]);
        if (current !== revision) return;
        setEnabled(config.enabled);
        setState(config.enabled ? status : { status: "off" });
      } catch {
        if (current === revision) setError("读取本机连接状态失败，请刷新设置页。");
      }
    };
    const update = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if ((area === "local" && changes[MCP_CONFIG_KEY]) || (area === "session" && changes[MCP_STATE_KEY])) void refresh();
    };
    chrome.storage.onChanged.addListener(update);
    void refresh();
    return () => {
      revision++;
      chrome.storage.onChanged.removeListener(update);
    };
  }, [supported]);

  if (!supported) return null;

  async function toggle(next: boolean) {
    setBusy(true);
    setError("");
    try {
      if (next) await enableMcp();
      else await disableMcp();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法更改连接，请检查扩展权限。");
    } finally {
      setBusy(false);
    }
  }

  const status = enabled && state.status === "off" ? "connecting" : state.status;
  return (
    <section className="extension-section settings-section settings-simple" id="mcp">
      <div className="settings-simple__header">
        <span className="settings-disclosure__icon"><Cable aria-hidden="true" /></span>
        <div>
          <h2 className="extension-section__title">本机 MCP</h2>
          <p role="status">{labels[status]} · {enabled ? "关闭即可断开" : "开关立即生效"}</p>
        </div>
        <Switch aria-label="启用本机 MCP" aria-describedby="mcp-scope" checked={enabled} disabled={busy} onCheckedChange={next => void toggle(next)} />
      </div>
      <div className="extension-form settings-simple__form">
        <div className="extension-switch-row__hint" id="mcp-scope">
          {status === "connected" ? "当前 Edge 配置文件已配对。" : "安装本机宿主后，首次开启会配对此 Edge 配置文件。"}
          本机助手可读取标题、目录和去除凭据、查询参数与片段的网址，结果可能发往所用 AI 服务。不会提供浏览历史或 API Key。
        </div>
        <div className="extension-switch-row__hint">助手只能提交变更提案。请在工作台核对并批准，执行前会自动备份。</div>
        {(error || state.message) && <div role="alert" className="extension-status extension-status--error">{error || state.message}</div>}
        {enabled && status === "error" && <button type="button" className="extension-page__wide-secondary" disabled={busy} onClick={() => void toggle(true)}>
          <RefreshCw aria-hidden="true" />重新连接
        </button>}
        <a className="extension-page__wide-secondary extension-page__wide-secondary--blue" href="../options/index.html#/workspace/review" target="_blank" rel="noopener noreferrer">
          在工作台审核提案<ArrowUpRight aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}
