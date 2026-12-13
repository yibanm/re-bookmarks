import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, useMatch, useSearchParams } from "react-router";
import { Archive, Bookmark, CheckCircle2, ClipboardCheck, Settings, ShieldCheck } from "lucide-react";
import { applyMcpProposal, cancelMcpProposal, createWorkspaceProposal, getMcpProposals, MCP_PROPOSALS_STORAGE_KEY, type McpProposal } from "../services/mcpProposals";
import { BookmarkWorkspace } from "./BookmarkWorkspace";
import { PageHeading } from "./PageHeading";
import { PreviewDialog } from "./PreviewDialog";
import { TopNotice, TopNotices, type NoticeTone } from "./TopNotice";
import "../../styles/bookmark-workspace.css";

const actions = { create: "添加书签", "create-folder": "新建文件夹", rename: "编辑书签", move: "移动书签", delete: "删除书签" };
const statuses = { pending: "待审核", applying: "正在执行", partial: "部分完成", applied: "已完成", rejected: "已拒绝", expired: "已过期", failed: "执行失败" };

function changesUrl(proposal: McpProposal) {
  return proposal.action === "rename" && proposal.newUrl !== undefined && proposal.newUrl !== proposal.items[0]?.url;
}

function ProposalDetails({ proposal }: { proposal: McpProposal }) {
  const { action, items, targetPath, targetParentTitle, targetParentId, newTitle, newUrl } = proposal;
  const creating = action === "create" || action === "create-folder";
  return <div className="ws-changes">
    {items.map((item) => <div className="ws-change" key={item.id ?? proposal.id}>
      <strong><bdi>{item.title || "未命名书签"}</bdi></strong>
      {item.url && <bdi dir="ltr">{item.url}</bdi>}
      {!creating && <span>原目录　<bdi>{item.path?.join(" / ") || "浏览器目录"}</bdi>（ID {item.parentId}）</span>}
      {action === "rename" && newTitle !== item.title && <strong className="ws-next">新标题　<bdi>{newTitle}</bdi></strong>}
      {changesUrl(proposal) && <strong className="ws-next">新网址　<bdi dir="ltr">{newUrl}</bdi></strong>}
    </div>)}
    {(creating || action === "move") && <strong className="ws-next">目标目录　<bdi>{targetPath?.join(" / ") || targetParentTitle}</bdi>（ID {targetParentId}）</strong>}
  </div>;
}

type ReviewProps = {
  proposals: McpProposal[];
  refresh: () => Promise<void>;
  notify: (message: string, tone: NoticeTone) => void;
};

export function WorkspaceReview({ proposals, refresh, notify }: ReviewProps) {
  const [params, setParams] = useSearchParams();
  const history = params.get("view") === "history";
  const [sensitive, setSensitive] = useState<McpProposal>();
  const [busyId, setBusyId] = useState("");
  const visible = proposals.filter((proposal) => history !== (proposal.status === "pending" || proposal.status === "applying"))
    .sort((left, right) => history ? right.updatedAt - left.updatedAt : left.createdAt - right.createdAt);

  async function decide(proposal: McpProposal, approve: boolean, confirmed = false) {
    if (busyId) return;
    if (approve && !confirmed && (proposal.action === "delete" || changesUrl(proposal))) {
      setSensitive(proposal);
      return;
    }
    setBusyId(proposal.id);
    try {
      const result = approve ? await applyMcpProposal(proposal.id, confirmed) : await cancelMcpProposal(proposal.id);
      if (result.status === "failed" || result.status === "partial") {
        setParams({ view: "history" });
        notify(result.error || "部分书签未能处理，请查看执行记录。", "error");
      } else {
        notify(approve ? `已执行「${actions[proposal.action]}」，共 ${proposal.items.length} 项。` : "已拒绝提案，书签保持不变。", "success");
      }
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "处理提案失败，请查看执行记录。", "error");
    } finally {
      setSensitive(undefined);
      await refresh();
      setBusyId("");
    }
  }

  return <section className="ws-review" aria-label="提案审核">
    <header>
      <div className="ws-filters">
        <button type="button" aria-pressed={!history} onClick={() => setParams({})}>待处理</button>
        <button type="button" aria-pressed={history} onClick={() => setParams({ view: "history" })}>执行记录</button>
      </div>
      <Link to="/backups"><Archive aria-hidden="true" />查看备份</Link>
    </header>
    {!history && <p className="ws-review-hint"><ShieldCheck aria-hidden="true" />批准前请核对每项修改。执行前会自动备份，删除和修改网址需要再次确认。</p>}
    {visible.map((proposal) => {
      const pending = proposal.status === "pending";
      const restricted = proposal.action === "delete" || changesUrl(proposal);
      return <article key={proposal.id} className="ws-proposal">
        <header>
          <h2>{actions[proposal.action]}（{proposal.items.length} 项）</h2>
          <span className={`ws-status is-${proposal.status}`}>{statuses[proposal.status]}</span>
        </header>
        <p className="ws-muted">{proposal.source === "mcp" ? "MCP 助手" : "书签工作台"}　{pending ? "提交于" : "更新于"} {new Date(pending ? proposal.createdAt : proposal.updatedAt).toLocaleString("zh-CN")}</p>
        <ProposalDetails proposal={proposal} />
        {proposal.status === "applying" && <p className="ws-muted">正在等待执行结果。如果浏览器曾意外关闭，请先核对书签和备份，避免重复提交。</p>}
        {proposal.status === "expired" && <p className="ws-muted">这份提案已过期，需要重新提交。</p>}
        {proposal.succeededCount !== undefined && <p>已完成 {proposal.succeededCount} 项，失败 {proposal.failures?.length ?? 0} 项</p>}
        {proposal.error && <p className="ws-error">{proposal.error}</p>}
        {proposal.failures?.map((failure) => <p className="ws-error" key={failure.id}>
          {proposal.items.find((item) => item.id === failure.id)?.title || failure.id}：{failure.message}
        </p>)}
        {proposal.backupId && <Link to="/backups" className="ws-backup-link"><Archive aria-hidden="true" />查看备份记录</Link>}
        {pending && <div className="ws-actions">
          <button type="button" disabled={Boolean(busyId)} onClick={() => void decide(proposal, false)}>拒绝</button>
          <button type="button" disabled={Boolean(busyId)} className={proposal.action === "delete" ? "ws-danger" : "ws-primary"} onClick={() => void decide(proposal, true)}>
            {busyId === proposal.id ? "正在处理…" : restricted ? "批准并确认…" : `批准并执行 ${proposal.items.length} 项`}
          </button>
        </div>}
      </article>;
    })}
    {!visible.length && <div className="ws-empty"><CheckCircle2 aria-hidden="true" /><h2>{history ? "暂无执行记录" : "没有待处理的提案"}</h2>
      <Link to="/workspace">浏览书签</Link>
    </div>}
    {sensitive && <PreviewDialog
      label={sensitive.action === "delete" ? `确认删除 ${sensitive.items.length} 条书签？` : "确认修改书签网址？"}
      description={sensitive.action === "delete" ? "以下书签将从浏览器删除。启用书签同步后，其他设备也会同步删除。" : "打开此书签时将访问新网址。请仔细检查域名和完整路径。"}
      busy={Boolean(busyId)} onClose={() => setSensitive(undefined)}
      actions={<>
        <button type="button" className="extension-page__wide-secondary" data-dialog-return disabled={Boolean(busyId)} onClick={() => setSensitive(undefined)}>返回审核</button>
        <button type="button" className={`extension-page__wide-primary${sensitive.action === "delete" ? " ws-confirm-delete" : ""}`} disabled={Boolean(busyId)} onClick={() => void decide(sensitive, true, true)}>
          {busyId ? "正在执行…" : sensitive.action === "delete" ? `确认删除 ${sensitive.items.length} 条` : "确认修改网址"}
        </button>
      </>}>
      <ProposalDetails proposal={sensitive} />
    </PreviewDialog>}
  </section>;
}

export default function WorkspacePage() {
  const reviewing = Boolean(useMatch("/workspace/review"));
  const [proposals, setProposals] = useState<McpProposal[]>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ message: string; tone: NoticeTone; id: number }>();
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const records = await getMcpProposals();
      if (request === revision.current) {
        setProposals(records);
        setError("");
      }
    } catch (cause) {
      if (request === revision.current) setError(cause instanceof Error ? cause.message : "读取提案失败");
    }
  }, []);

  useEffect(() => {
    void refresh();
    function onChanged(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      if (area === "local" && changes[MCP_PROPOSALS_STORAGE_KEY]) void refresh();
    }
    if (typeof chrome === "undefined" || !chrome.storage?.onChanged) return;
    chrome.storage.onChanged.addListener(onChanged);
    window.addEventListener("focus", refresh);
    return () => {
      revision.current++;
      chrome.storage.onChanged.removeListener(onChanged);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);

  function notify(message: string, tone: NoticeTone) {
    setNotice({ message, tone, id: Date.now() });
  }

  const pending = proposals?.filter((proposal) => proposal.status === "pending").length;
  return <main className="extension-page remarks-bookmark-workspace">
    <header className="ws-heading">
      <PageHeading title="书签工作台" />
      <nav aria-label="工作台导航">
        <NavLink to="/workspace" end><Bookmark aria-hidden="true" />书签库</NavLink>
        <NavLink to="/workspace/review"><ClipboardCheck aria-hidden="true" />提案审核{!error && pending !== undefined && <span>{pending}</span>}</NavLink>
        <Link to="/options"><Settings aria-hidden="true" />设置</Link>
      </nav>
    </header>
    {error && <p role="alert" className="ws-error">读取提案失败　{error}　<button type="button" onClick={refresh}>重试</button></p>}
    {reviewing ? !error && (proposals ? <WorkspaceReview proposals={proposals} refresh={refresh} notify={notify} /> : <p role="status">正在读取提案…</p>)
      : <BookmarkWorkspace onPropose={async (proposal) => {
        await createWorkspaceProposal(proposal);
        notify("提案已保存，批准前不会修改书签。", "success");
        await refresh();
      }} />}
    {notice && <TopNotices><TopNotice key={notice.id} message={notice.message} tone={notice.tone}
      action={!reviewing && <Link to="/workspace/review">查看提案</Link>} /></TopNotices>}
  </main>;
}
