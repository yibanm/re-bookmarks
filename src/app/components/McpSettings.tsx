import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ArrowLeft, ArrowRight, Cable, CircleCheck, ClipboardCheck, Laptop, Monitor, Network, Plus, Power, RefreshCw, ShieldCheck, Trash2, Unplug } from "lucide-react";
import { controlMcp, disableMcp, enableMcp, getMcpConfig, getMcpState, MCP_CONFIG_KEY, MCP_STATE_KEY, supportsMcp, type DeviceAccess, type LanDevice, type LanState, type McpState } from "../services/mcpConnection";
import { AppBrand } from "./AppBrand";
import { PreviewDialog } from "./PreviewDialog";
import { AccessPanel, CopyButton, LocalConfigPanel } from "./McpConfigPanel";
import "../../styles/mcp-center.css";

const tabs = [
  { id: "local", title: "本机连接", icon: Monitor },
  { id: "lan", title: "局域网连接", icon: Network },
  { id: "devices", title: "已授权设备", icon: Laptop },
] as const;
type Tab = typeof tabs[number]["id"];
type Grant = { deviceId: string; name: string; access: DeviceAccess };
const labels = { off: "未连接", connecting: "正在连接", connected: "已连接", error: "连接失败" };
const timestamp = (time: number) => new Date(time).toLocaleString("zh-CN", { hour12: false });

export default function McpSettings() {
  const supported = supportsMcp();
  const [tab, setTab] = useState<Tab>("local");
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<McpState>({ status: "off" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [lan, setLan] = useState<LanState>();
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("37825");
  const [deviceName, setDeviceName] = useState("");
  const [grant, setGrant] = useState<Grant>();
  const [revoke, setRevoke] = useState<LanDevice>();
  const revision = useRef(0);
  const connected = state.status === "connected";
  const modern = connected && state.lanSupported;

  useEffect(() => {
    if (!supported) return;
    let current = 0;
    const refresh = async () => {
      const request = ++current;
      try {
        const [config, status] = await Promise.all([getMcpConfig(), getMcpState()]);
        if (request !== current) return;
        setEnabled(config.enabled);
        setState(config.enabled ? status : { status: "off" });
      } catch {
        if (request === current) setError("读取本机连接状态失败，请刷新页面。");
      }
    };
    function update(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      if ((area === "local" && changes[MCP_CONFIG_KEY]) || (area === "session" && changes[MCP_STATE_KEY])) void refresh();
    }
    chrome.storage.onChanged.addListener(update);
    void refresh();
    return () => {
      current++;
      chrome.storage.onChanged.removeListener(update);
    };
  }, [supported]);

  useEffect(() => {
    if (!modern) {
      setLan(undefined);
      setGrant(undefined);
      setRevoke(undefined);
      return;
    }
    if (busy) return;
    async function readStatus() {
      const request = ++revision.current;
      try {
        const data = await controlMcp("mcp.lan.status");
        if (request !== revision.current) return;
        setLan(data);
        setGrant(previous => data.running && data.url === previous?.access.url && data.fingerprint === previous?.access.fingerprint && data.devices.some(device => device.id === previous?.deviceId) ? previous : undefined);
        setAddress(previous => data.addresses.includes(previous) ? previous : data.addresses[0] ?? "");
      } catch (reason) {
        if (request === revision.current) setError(reason instanceof Error ? reason.message : "无法读取共享状态，请重新连接。");
      }
    }
    void readStatus();
    const timer = setInterval(() => { if (!document.hidden && tab !== "local") void readStatus(); }, 10000);
    return () => {
      revision.current++;
      clearInterval(timer);
    };
  }, [modern, busy, tab]);

  async function run(action: () => Promise<void>) {
    revision.current++;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "操作失败，请检查宿主连接。");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    const result = await controlMcp("mcp.host.test");
    if (!result.connected) throw new Error("MCP 服务未连接到 Edge，请检查宿主版本。");
    setNotice("测试通过。MCP 服务已成功调用 remarks_status 并收到 Edge 回复。");
  }

  async function addDevice() {
    const name = deviceName.trim();
    const { token, deviceId, ...data } = await controlMcp("mcp.lan.add", { name });
    setLan(data);
    const { url, certificate, fingerprint } = data;
    if (!token || !deviceId || !url || !certificate || !fingerprint) throw new Error("未收到完整授权，请在已授权设备中撤销该设备后重试。");
    setGrant({ deviceId, name, access: { url, token, certificate, fingerprint } });
    setDeviceName("");
  }

  async function removeDevice() {
    if (!revoke) return;
    const result = await controlMcp("mcp.lan.revoke", { id: revoke.id });
    setLan(result);
    if (grant?.deviceId === revoke.id) setGrant(undefined);
    setRevoke(undefined);
    setNotice("设备已撤销，原授权信息已失效。");
  }

  function navigate(next: Tab) {
    setTab(next);
    setNotice("");
    setError("");
  }

  return <div className="mc-page">
    <header><div><AppBrand linkHome={false} /><Link to="/workspace"><ArrowLeft />书签库</Link></div></header>
    <main>
      <div className="mc-split"><h1>MCP 连接</h1><Link to="/workspace/review"><ClipboardCheck />审核提案<ArrowRight /></Link></div>
      <nav aria-label="MCP 管理">{tabs.map(({ id, title, icon: Icon }) => <button key={id} aria-current={id === tab ? "page" : undefined} onClick={() => navigate(id)}>
        <Icon />{title}{id === "devices" && !!lan?.devices.length && <span>{lan.devices.length}</span>}
      </button>)}</nav>
      {(error || state.message) && <p role="alert">{error || state.message}</p>}
      {notice && <p className="mc-success" role="status"><CircleCheck />{notice}</p>}
      {tab === "local" ? <>
        <section className="mc-status">
          <div className="mc-split">
            <h2><Cable />Windows Edge</h2>
            <span role="status" className={`mc-badge${connected ? " is-online" : ""}`}>{supported ? labels[state.status] : "需要 Windows Edge"}</span>
          </div>
          {supported ? <>
            {connected ? <>
              <div className="mc-metrics">
                <div><span>本机宿主</span><strong>{modern ? "已连接" : "需要升级"}</strong></div>
                <div><span>本机助手调用</span><strong>{state.lastCall ? timestamp(state.lastCall) : "等待首次调用"}</strong></div>
                <div><span>局域网共享</span><strong>{!lan ? "未获取" : lan.running ? "已开启" : "已关闭"}</strong></div>
              </div>
              {!modern && <p>请先断开连接，运行新版 MCP 安装程序，再重新连接浏览器。原有配对会保留。</p>}
            </> : <p>首次使用请先安装配套的 MCP 服务。已安装可直接连接当前 Edge 配置文件，按提示允许与本机应用通信。</p>}
            <div className="mc-actions">
              {!connected && <button className="mc-primary" disabled={busy || state.status === "connecting"} onClick={() => void run(enableMcp)}><Cable />{enabled ? "重新连接" : "连接浏览器"}</button>}
              {modern && <button disabled={busy} onClick={() => void run(test)}><RefreshCw />{busy ? "处理中…" : "测试连接"}</button>}
              {enabled && <button disabled={busy} onClick={() => void run(() => disableMcp())}><Unplug />断开连接</button>}
            </div>
          </> : <p>请在 Windows 的 Microsoft Edge 中加载本扩展，安装配套宿主并连接浏览器。当前浏览器仍可直接使用书签库。</p>}
          <p className="mc-scope"><ShieldCheck />助手可读取标题、目录和移除敏感参数的网址，结果可能发送至所选 AI 服务。修改须在本机审核，不提供浏览历史或 API Key。</p>
        </section>
        <LocalConfigPanel detected={state.localConfig} />
      </> : !modern ? <section><h2><Network />先连接本机 Edge</h2>
        <p>局域网共享需要已配对的新版 Windows 宿主。保持主机和 Edge 运行，其他电脑才可访问。</p>
        <button className="mc-primary" onClick={() => navigate("local")}>前往本机连接<ArrowRight /></button>
      </section> : !lan ? <p role="status">正在读取共享状态…</p> : tab === "lan" ? <>
        <section>
          <div className="mc-split"><h2><Network />局域网共享</h2><span className={`mc-badge${lan.running ? " is-online" : ""}`}>{lan.running ? "共享中" : "已关闭"}</span></div>
          {lan.running && lan.url ? <>
            <div className="mc-actions"><code>{lan.url}</code><CopyButton value={lan.url} label="复制地址" /></div>
            <p>仅向同一局域网内已授权的设备共享。关闭共享或断开浏览器后，其他电脑将无法访问。</p>
            <button disabled={busy} onClick={() => void run(async () => { setLan(await controlMcp("mcp.lan.stop")); setGrant(undefined); })}><Power />关闭共享</button>
          </> : <>
            <p>同一局域网内的授权设备可以查阅书签和提交提案。请只在可信的专用网络开启。地址变更后，请重新核对证书并更新配置。</p>
            {lan.addresses.length ? <form className="mc-actions" onSubmit={event => { event.preventDefault(); void run(async () => { setLan(await controlMcp("mcp.lan.start", { address, port: Number(port) })); }); }}>
              <label>本机地址<select value={address} onChange={event => setAddress(event.target.value)}>{lan.addresses.map(ip => <option key={ip}>{ip}</option>)}</select></label>
              <label>端口<input value={port} type="number" min={1024} max={65535} required onChange={event => setPort(event.target.value)} /></label>
              <button className="mc-primary" disabled={busy || !address}><Power />开启共享</button>
            </form> : <p>没有可用的局域网地址。请检查网络连接后刷新。</p>}
          </>}
        </section>
        {lan.running && (grant ? <AccessPanel access={grant.access} name={grant.name} close={() => setGrant(undefined)} /> : <section>
          <h2><Laptop />添加设备</h2>
          <p>每台设备使用独立的授权信息。添加后可选择 HTTPS 直连或配套连接器。</p>
          <form className="mc-actions" onSubmit={event => { event.preventDefault(); void run(addDevice); }}>
            <label>设备名称<input maxLength={48} value={deviceName} placeholder="例如，办公室电脑" onChange={event => setDeviceName(event.target.value)} required /></label>
            <button className="mc-primary" disabled={!deviceName.trim() || busy}><Plus />添加设备</button>
          </form>
        </section>)}
      </> : <section>
        <div className="mc-split"><h2><Laptop />已授权设备</h2><button onClick={() => navigate("lan")}><Plus />添加设备</button></div>
        {!lan.devices.length && <p>还没有已授权的设备。开启局域网共享后，可为其他电脑生成连接配置。</p>}
        {lan.devices.map(device => <div key={device.id} className="mc-split mc-device">
          <div><strong><bdi>{device.name}</bdi></strong><p>授权于 {timestamp(device.createdAt)}<br />{device.lastSeenAt ? `最近访问 ${timestamp(device.lastSeenAt)}` : "尚未访问"}</p></div>
          <button disabled={busy} className="mc-danger" onClick={() => setRevoke(device)}><Trash2 />撤销授权</button>
        </div>)}
      </section>}
      {revoke && <PreviewDialog label="撤销设备授权" description={`「${revoke.name}」现有的连接配置将立即失效。如需再次连接，请重新添加设备。`} busy={busy} onClose={() => setRevoke(undefined)} actions={<div className="mc-actions"><button disabled={busy} onClick={() => setRevoke(undefined)}>取消</button><button className="mc-danger" disabled={busy} onClick={() => void run(removeDevice)}>确认撤销</button></div>}>
        {error && <p role="alert">{error}</p>}
      </PreviewDialog>}
    </main>
  </div>;
}
