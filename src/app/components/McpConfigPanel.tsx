import { useEffect, useRef, useState } from "react";
import { Check, Copy, Download, FileCode2, Import } from "lucide-react";
import { localClientConfig, parseLocalConfig, remoteClientConfig, type ClientFormat } from "../services/mcpClientConfig";
import type { DeviceAccess, LocalConfig } from "../services/mcpConnection";

export function CopyButton({ value, label, primary = false }: { value: string; label: string; primary?: boolean }) {
  const [status, setStatus] = useState<"copied" | "select" | "idle">("idle");
  const fallback = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (status === "select") {
      fallback.current?.focus();
      fallback.current?.select();
    }
    if (status !== "copied") return;
    const timer = setTimeout(() => setStatus("idle"), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  useEffect(() => setStatus("idle"), [value]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      setStatus("select");
      fallback.current?.select();
    }
  }
  return <>
    <button className={primary ? "mc-primary" : ""} onClick={copy} disabled={!value} aria-live="polite">
      {status === "copied" ? <><Check />已复制</> : <><Copy />{label}</>}
    </button>
    {status === "select" && <label className="mc-fallback">剪贴板不可用，请按 Ctrl+C 复制
      <textarea ref={fallback} onBlur={() => setStatus("idle")} value={value} readOnly rows={3} />
    </label>}
  </>;
}

function FormatSwitch({ format, onChange }: { format: ClientFormat; onChange: (value: ClientFormat) => void }) {
  return <div className="mc-format" role="group" aria-label="配置格式">
    <button aria-pressed={format === "json"} onClick={() => onChange("json")}>通用 JSON</button>
    <button aria-pressed={format === "toml"} onClick={() => onChange("toml")}>Codex TOML</button>
  </div>;
}

function ManualPaths({ initial, onSave, onCancel }: {
  initial?: LocalConfig;
  onSave: (config: LocalConfig) => void;
  onCancel?: () => void;
}) {
  const [command, setCommand] = useState(initial?.command ?? "");
  const [script, setScript] = useState(initial?.args[0] ?? "");
  const [issue, setIssue] = useState("");
  const config = parseLocalConfig({ command, args: [script] });
  async function importConfig(file?: File) {
    if (!file) return;
    try {
      if (file.size > 16384) throw new Error();
      const parsed = parseLocalConfig(JSON.parse(await file.text()));
      if (!parsed) throw new Error();
      onSave(parsed);
    } catch {
      setIssue("无法识别此文件。请选择宿主目录中的 local-config.json。");
    }
  }
  return <div className="mc-manual">
    <label>Node 启动命令<input dir="ltr" value={command} onChange={event => setCommand(event.target.value)} placeholder="node.exe 的完整路径" /></label>
    <label>服务脚本<input dir="ltr" value={script} onChange={event => setScript(event.target.value)} placeholder="server.mjs 的完整路径" /></label>
    <div className="mc-actions">
      <button disabled={!config} onClick={() => config && onSave(config)}>生成配置</button>
      <label className="mc-upload"><Import />导入 local-config.json<input type="file" accept=".json" onChange={event => void importConfig(event.target.files?.[0])} /></label>
      {onCancel && <button onClick={onCancel}>取消</button>}
    </div>
    {issue && <p role="alert">{issue}</p>}
  </div>;
}

export function LocalConfigPanel({ detected }: { detected?: LocalConfig }) {
  const [format, setFormat] = useState<ClientFormat>("json");
  const [manual, setManual] = useState<LocalConfig>();
  const [editing, setEditing] = useState(false);
  const config = detected ?? manual;
  return <section className="mc-config">
    <div className="mc-split"><h2><FileCode2 />助手配置</h2><FormatSwitch format={format} onChange={setFormat} /></div>
    {editing && manual && !detected ? <ManualPaths initial={manual} onCancel={() => setEditing(false)} onSave={value => {
      setManual(value);
      setEditing(false);
    }} /> : config ? <>
      <p>{format === "toml" ? "粘贴到 Codex 的 config.toml。如果已有同名配置，请替换原来的段落。" : "添加到助手的 MCP 服务器列表。已通过 Magpie 接入的助手无需重复添加。"}</p>
      <div className="mc-actions">
        <CopyButton primary value={localClientConfig(config, format)} label="复制完整配置" />
        <CopyButton value={config.command} label="复制命令" />
        <CopyButton value={config.args[0]} label="复制参数" />
        {!detected && <button onClick={() => setEditing(true)}>修改路径</button>}
      </div>
      {!detected && <p>使用手动提供的路径，尚未由宿主验证。</p>}
      <pre tabIndex={0} aria-label="本机助手配置" dir="ltr">{localClientConfig(config, format)}</pre>
      <p>保存后请在助手中调用 <code>remarks_status</code>，成功记录会显示在本页。</p>
    </> : <>
      <p>连接浏览器后，这里会显示「复制完整配置」「复制命令」和「复制参数」。安装路径会自动填好。</p>
      <details><summary>手动填写路径或导入本机配置</summary><ManualPaths onSave={setManual} /></details>
    </>}
  </section>;
}

export function downloadConfig(name: string, text: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "application/octet-stream" }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function AccessPanel({ access, name, close }: { access: DeviceAccess; name: string; close: () => void }) {
  const [format, setFormat] = useState<ClientFormat>("json");
  const [direct, setDirect] = useState(true);
  const data = JSON.stringify(access, null, 2);
  return <section className="mc-grant">
    <h2>已授权给「<bdi>{name}</bdi>」</h2>
    <p>授权信息只在这里提供一次，请妥善保存。丢失后请撤销设备并重新授权。</p>
    <div className="mc-format" role="group" aria-label="连接方式">
      <button aria-pressed={direct} onClick={() => setDirect(true)}>HTTPS 直连</button>
      <button aria-pressed={!direct} onClick={() => setDirect(false)}>配套连接器</button>
    </div>
    {direct ? <>
      <p>先在另一台电脑核对下方 SHA-256 指纹，让助手信任导出的证书，再粘贴配置。如果助手不支持指定证书，请使用连接器。</p>
      <code>{access.fingerprint}</code>
      <div className="mc-actions"><button onClick={() => downloadConfig("richkobe-bookmarks.crt", access.certificate)}><Download />导出证书</button><FormatSwitch format={format} onChange={setFormat} /></div>
      <div className="mc-actions">
        <CopyButton primary label="复制完整配置" value={remoteClientConfig(access, format)} />
        <CopyButton label="复制授权头值" value={`Bearer ${access.token}`} />
        <CopyButton label="复制令牌" value={access.token} />
      </div>
    </> : <>
      <p>把配置文件安全传到另一台电脑。解压连接器，将配置文件拖到 <code>setup.cmd</code>，再复制它生成的启动配置。导入后请删除传输用的文件。</p>
      <div className="mc-actions">
        <button className="mc-primary" onClick={() => downloadConfig("richkobe-connection.json", data)}><Download />下载连接配置</button>
        <CopyButton label="复制连接配置" value={data} />
      </div>
    </>}
    <button onClick={close}>已保存，收起授权信息</button>
  </section>;
}
