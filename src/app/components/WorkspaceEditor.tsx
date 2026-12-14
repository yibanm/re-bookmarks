import { useMemo, useState } from "react";
import { type Library, type LibraryEntry as Entry } from "../services/bookmarkLibrary";
import {
  applyWorkspaceChange, needsWorkspaceConfirmation, prepareWorkspaceChange, type WorkspaceChange,
} from "../services/mcpProposals";
import { PreviewDialog } from "./PreviewDialog";
import type { NoticeTone } from "./TopNotice";

const dialogTitles = { create: "添加书签", "create-folder": "新建文件夹", rename: "编辑书签", move: "移动书签", delete: "删除书签", details: "书签详情" };
const successMessages = { create: "已添加书签", "create-folder": "已新建文件夹", rename: "已保存修改", move: "已移动", delete: "已删除" };

export type WorkspaceDraft =
  | { action: "create" | "create-folder"; parentId: string }
  | { action: "details" | "rename" | "move" | "delete"; entries: Entry[] };

function changedSinceSelection(entries: Entry[], library: Library) {
  const expected = new Map(entries.map(entry => [entry.id, entry]));
  for (const current of library.entries) {
    const entry = expected.get(current.id);
    if (!entry) continue;
    if (entry.parentId !== current.parentId || entry.url !== current.url || entry.path !== current.path || entry.title !== current.title) return true;
    expected.delete(current.id);
  }
  return expected.size > 0;
}

function checkSnapshot(entries: Entry[], change: WorkspaceChange) {
  if (!entries.length) return;
  for (const [index, entry] of entries.entries()) {
    const item = change.items[index];
    if (item?.id !== entry.id || entry.title !== item.title || entry.url !== item.url || entry.parentId !== item.parentId) {
      throw new Error("书签已变化，请重新选择。");
    }
  }
}

function OriginalEntries({ entries }: { entries: Entry[] }) {
  return <div className="ws-changes">{entries.map(entry => <div className="ws-change" key={entry.id}>
    <strong><bdi>{entry.title || "未命名书签"}</bdi></strong>
    <span>{entry.path}</span>
    <bdi dir="ltr">{entry.url}</bdi>
  </div>)}</div>;
}

export function WorkspaceEditor({ draft, library, onClose, onSaved }: {
  draft: WorkspaceDraft; library: Library; onClose: () => void; onSaved: (message: string, tone: NoticeTone) => void;
}) {
  const { action } = draft;
  const entries = useMemo(() => "entries" in draft ? draft.entries : [], [draft]);
  const entry = entries[0];
  const [title, setTitle] = useState(entry?.title ?? "");
  const [url, setUrl] = useState(entry?.url ?? "");
  const [targetId, setTargetId] = useState("parentId" in draft ? draft.parentId : "");
  const [preview, setPreview] = useState<WorkspaceChange>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const stale = useMemo(() => changedSinceSelection(entries, library), [entries, library]);
  const previousParents = useMemo(() => new Set(entries.map(item => item.parentId)), [entries]);
  const showTarget = action === "move" || action === "create" || action === "create-folder";
  const target = library.folders.get(targetId);
  const invalidTarget = showTarget && (!target || target.protectedReason || previousParents.has(target.id));
  const unchanged = action === "rename" && title === entry.title && url === entry.url;
  const editsTitle = ["create", "create-folder", "rename"].includes(action);
  const invalidTitle = editsTitle && !title.trim() && !(action === "rename" && title === entry.title);
  const disabled = Boolean(busy || stale || invalidTarget || unchanged || invalidTitle);
  const deleting = action === "delete";
  const reviewing = deleting || Boolean(preview);
  const confirmLabel = deleting ? `确认删除 ${entries.length} 条` : action === "move" ? `确认移动 ${entries.length} 条` : "确认修改网址";
  const saveLabel = action === "rename" && url !== entry?.url ? "预览修改" : action === "move" ? entries.length > 1 ? "预览移动" : "移动" : "保存";

  if (action === "details") return <PreviewDialog label="书签详情" description={entry.protectedReason ?? "收藏信息"} onClose={onClose}
    actions={<button type="button" data-dialog-return className="extension-page__wide-secondary" onClick={onClose}>关闭</button>}>
    <OriginalEntries entries={entries} />
    <p className="ws-muted">收藏时间　{entry.dateAdded ? new Date(entry.dateAdded).toLocaleString("zh-CN") : "未知"}</p>
  </PreviewDialog>;

  async function submit() {
    if (disabled || action === "details") return;
    setBusy(true);
    setError("");
    try {
      const change = preview ?? await prepareWorkspaceChange({
        action, title, url, bookmarkIds: entries.map(item => item.id), targetParentId: targetId, parentId: targetId,
      });
      checkSnapshot(entries, change);
      if (needsWorkspaceConfirmation(change) && !reviewing) {
        setPreview(change);
        return;
      }
      const result = await applyWorkspaceChange(change, reviewing);
      if (result.failures.length) {
        onSaved(`已完成 ${result.succeededCount} 项，失败 ${result.failures.length} 项，请查看执行记录。`, "error");
      } else {
        const count = action === "move" || deleting ? ` ${result.succeededCount} 条书签` : "";
        onSaved(`${successMessages[action]}${count}`, "success");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "未能保存，请重试");
    } finally {
      setBusy(false);
    }
  }

  return <PreviewDialog label={reviewing ? `${confirmLabel}？` : dialogTitles[action]} busy={busy} onClose={onClose}
    description={reviewing ? deleting ? "删除前将自动备份。浏览器同步也会删除其他设备上的对应书签。" : "请核对以下修改。执行前将自动备份。"
      : action === "move" ? `为 ${entries.length} 条书签选择新的目录。` : "保存后会立即更新浏览器收藏。"}
    actions={<>
      <button type="button" data-dialog-return className="extension-page__wide-secondary" disabled={busy}
        onClick={() => { if (preview) { setPreview(undefined); setError(""); } else onClose(); }}>{preview ? "返回修改" : "取消"}</button>
      <button type="submit" form="workspace-editor" className={`extension-page__wide-primary${deleting ? " ws-confirm-delete" : ""}`}
        disabled={disabled}>{busy ? "正在保存…" : reviewing ? confirmLabel : saveLabel}</button>
    </>}>
    <form id="workspace-editor" className="ws-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {(reviewing || action === "move") && <OriginalEntries entries={entries} />}
      {preview?.action === "rename" && <div className="ws-changes" role="status">
        {preview.newTitle !== entry.title && <strong className="ws-next">新标题　<bdi>{preview.newTitle}</bdi></strong>}
        <strong className="ws-next">新网址　<bdi dir="ltr">{preview.newUrl}</bdi></strong>
      </div>}
      {preview?.action === "move" && <strong className="ws-next" role="status">移至　{preview.targetPath?.join(" / ")}</strong>}
      {!reviewing && <>
        {editsTitle && <label className="preview-dialog__field"><span>{action === "create-folder" ? "文件夹名称" : "书签标题"}</span>
          <input className="extension-control" value={title} disabled={busy} onChange={event => setTitle(event.target.value)} maxLength={256}
            required={action !== "rename" || Boolean(entry.title)} />
        </label>}
        {(action === "create" || action === "rename") && <label className="preview-dialog__field"><span>网址</span>
          <input className="extension-control" type="url" value={url} disabled={busy} onChange={event => setUrl(event.target.value)}
            placeholder="https://" maxLength={2048} required dir="ltr" />
        </label>}
        {showTarget && <label className="preview-dialog__field"><span>目标目录</span>
          <select className="extension-control" value={targetId} disabled={busy} onChange={event => setTargetId(event.target.value)} required>
            <option value="" disabled>选择目录</option>
            {Array.from(library.folders.values()).map(folder => <option key={folder.id} value={folder.id}
              disabled={Boolean(folder.protectedReason || previousParents.has(folder.id))}>
              {folder.path}{folder.protectedReason ? "（受保护）" : previousParents.has(folder.id) ? "（当前位置）" : ""}
            </option>)}
          </select>
        </label>}
      </>}
      {(stale || error) && <p role="alert" className="ws-error">{stale ? "书签已变化，请关闭并重新选择。" : error}</p>}
    </form>
  </PreviewDialog>;
}
