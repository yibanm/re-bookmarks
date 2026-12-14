import { useMemo, useRef, useState } from "react";
import { BookmarkCheck, BookmarkPlus, ChevronDown, Folder, LoaderCircle } from "lucide-react";
import { getWebsite, indexLibrary } from "../services/bookmarkLibrary";
import { applyWorkspaceChange, prepareWorkspaceChange } from "../services/mcpProposals";
import type { PopupCurrentPage } from "../services/popupQuickCard";
import type { getCurrentWhitelist } from "../services/whitelist";
import { sanitizeUrl } from "../services/rules";

type Props = {
  page: PopupCurrentPage | null;
  protection: Awaited<ReturnType<typeof getCurrentWhitelist>> | null;
  onSaved: (url: string, path: string) => void;
};

export function SaveCurrentBookmark({ page, protection, onSaved }: Props) {
  const [selectedId, setSelectedId] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const website = page && getWebsite(page.url);
  const folders = useMemo(() => {
    if (!protection || !website || page?.saved) return [];
    const { folders } = indexLibrary(protection.tree, protection.index);
    return [...folders.values()].filter((folder) => !folder.protectedReason);
  }, [protection, page?.saved, Boolean(website)]);
  const selected = selectedId ? folders.find((folder) => folder.id === selectedId) : folders[0];

  if (page?.saved) {
    const path = page.savedPaths.join("、") || "根目录";
    return (
      <a className="quick-saved" href={`../options/index.html#/workspace?q=${encodeURIComponent(sanitizeUrl(page.url))}`}
        target="_blank" rel="noopener noreferrer" title={`已收藏到 ${path}，在书签库查看`}>
        <BookmarkCheck aria-hidden="true" />
        <span><strong>已收藏</strong><small>{path}</small></span>
        <span>在书签库查看</span>
      </a>
    );
  }

  const savePage = async () => {
    if (!page || !website || !selected || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      const title = (page.title.replace(/[\u0000-\u001f]+/g, " ").trim() || website.hostname)
        .slice(0, 256).replace(/[\uD800-\uDBFF]$/u, "");
      const change = await prepareWorkspaceChange({ action: "create", title, url: page.url, parentId: selected.id });
      await applyWorkspaceChange(change);
      onSaved(page.url, selected.path);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "收藏失败，请重试");
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  return (
    <section className="quick-capture" aria-label="收藏当前页面">
      {website && <p className="quick-capture-title" title={page.title}>{page.title || website.hostname}</p>}
      <div className="quick-capture-actions">
        {website && <label className="quick-destination" title={selected?.path}>
          <Folder aria-hidden="true" />
          <select aria-label="选择收藏目录" value={selected?.id ?? ""} disabled={saving || !folders.length}
            onChange={(event) => { setSelectedId(event.target.value); setError(""); }}>
            {!selected && <option value="" disabled>{!protection ? "读取目录…" : folders.length ? "请重新选择" : "无可写目录"}</option>}
            {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.path}</option>)}
          </select>
          <ChevronDown aria-hidden="true" />
        </label>}
        <button className="quick-save" type="button" disabled={!website || !selected || saving} onClick={() => void savePage()}>
          {saving ? <LoaderCircle className="home-action-spinner" aria-hidden="true" /> : <BookmarkPlus aria-hidden="true" />}
          {saving ? "收藏中…" : "收藏当前页面"}
        </button>
      </div>
      {!website && <p className="quick-hint">打开普通网页后即可收藏</p>}
      {error && <p role="alert" className="quick-error">{error}</p>}
    </section>
  );
}
