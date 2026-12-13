import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Bookmark, BookmarkPlus, ChevronDown, ChevronRight, Folder, FolderInput, FolderOpen, FolderPlus, Globe2, Pencil, Search, ShieldCheck, Trash2 } from "lucide-react";
import { getBookmarkFaviconUrl, getDefaultBookmarkParentIdFromTree, isBookmarkFolder, type BrowserBookmarkNode } from "../services/bookmarks";
import { getCurrentWhitelist, type WhitelistIndex } from "../services/whitelist";
import { STORAGE_KEYS } from "../services/storage";
import { PreviewDialog } from "./PreviewDialog";

type WorkspaceProposal =
  | { action: "create-folder"; parentId: string; title: string }
  | { action: "create"; parentId: string; title: string; url: string }
  | { action: "rename"; bookmarkId: string; title: string; url?: string }
  | { action: "move"; bookmarkIds: string[]; targetParentId: string }
  | { action: "delete"; bookmarkIds: string[] };

type SubmitProposal = (proposal: WorkspaceProposal) => Promise<void>;
type Directory = { id: string; label: string; path: string; start: number; end: number; children: Directory[]; protectedReason?: string };
type Entry = { id: string; title: string; url: string; parentId: string; path: string; dateAdded?: number; protectedReason?: string };
const PAGE_SIZE = 100;

export function indexLibrary(tree: BrowserBookmarkNode[], index: WhitelistIndex) {
  const folders = new Map<string, Directory>();
  const entries: Entry[] = [];
  const visit = (nodes: BrowserBookmarkNode[], parentPath: string, inheritedReadOnly = false) => {
    const siblings: Directory[] = [];
    const titles = new Set<string>();
    const duplicates = new Set<string>();
    for (const node of nodes.filter(isBookmarkFolder)) {
      if (titles.has(node.title)) duplicates.add(node.title);
      titles.add(node.title);
    }
    for (const node of nodes) {
      const readOnly = inheritedReadOnly || Boolean(node.unmodifiable);
      const protectedReason = readOnly ? "浏览器管理的只读项目" : index.reasonById.get(node.id);
      if (isBookmarkFolder(node)) {
        const label = (node.title || "未命名文件夹") + (duplicates.has(node.title) ? ` (#${node.id})` : "");
        const path = parentPath ? `${parentPath} / ${label}` : label;
        const folder: Directory = { id: node.id, label, path, start: entries.length, end: 0, children: [], protectedReason };
        folders.set(node.id, folder);
        folder.children = visit(node.children ?? [], path, readOnly);
        folder.end = entries.length;
        siblings.push(folder);
      } else if (node.url) {
        entries.push({ id: node.id, title: node.title, parentId: node.parentId ?? "", path: parentPath, url: node.url, dateAdded: node.dateAdded, protectedReason });
      }
    }
    return siblings;
  };
  const roots = visit(tree[0]?.children ?? [], "");
  const defaultFolder = folders.get(getDefaultBookmarkParentIdFromTree(tree) ?? "");
  return { roots, folders, entries, defaultFolder };
}

type Library = ReturnType<typeof indexLibrary>;

function useLibrary() {
  const [library, setLibrary] = useState<Library>();
  const [error, setError] = useState("");
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++revision.current;
    try {
      const { tree, index } = await getCurrentWhitelist();
      if (request !== revision.current) return;
      setLibrary(indexLibrary(tree, index));
      setError("");
    } catch (cause) {
      if (request === revision.current) setError(cause instanceof Error ? cause.message : "读取书签失败");
    }
  }, []);
  useEffect(() => {
    void refresh();
    if (typeof chrome === "undefined" || !chrome.bookmarks) return;
    let timer: number;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 120);
    };
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && changes[STORAGE_KEYS.bookmarkWhitelist]) schedule();
    };
    const { onCreated, onRemoved, onMoved, onChanged, onChildrenReordered } = chrome.bookmarks;
    const events = [onCreated, onRemoved, onMoved, onChanged, onChildrenReordered];
    events.forEach((event) => event?.addListener(schedule));
    chrome.storage.onChanged.addListener(onStorage);
    return () => {
      revision.current++;
      window.clearTimeout(timer);
      events.forEach((event) => event?.removeListener(schedule));
      chrome.storage.onChanged.removeListener(onStorage);
    };
  }, [refresh]);
  return { library, error, refresh };
}

function DirectoryBranch({ folders, current, onSelect, depth = 0 }: {
  folders: Directory[]; current?: string; onSelect: (id: string) => void; depth?: number;
}) {
  const [toggled, setToggled] = useState(new Set<string>());
  return <ul>{folders.map((folder) => {
    const expanded = (depth === 0) !== toggled.has(folder.id);
    const active = current === folder.id;
    const toggle = () => {
      const next = new Set(toggled);
      if (!next.delete(folder.id)) next.add(folder.id);
      setToggled(next);
    };
    return <li key={folder.id}>
      <div className={`ws-folder${active ? " is-selected" : ""}`}>
        {folder.children.length > 0 ? <button type="button" className="ws-toggle" aria-expanded={expanded}
          aria-label={`${expanded ? "收起" : "展开"}${folder.label}`} onClick={toggle}>
          {expanded ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        </button> : <span />}
        <button type="button" className="ws-directory" aria-current={active ? "true" : undefined}
          title={folder.path} onClick={() => onSelect(folder.id)}>
          {active ? <FolderOpen aria-hidden="true" /> : <Folder aria-hidden="true" />}
          <span>{folder.label}</span>
          {folder.protectedReason && <ShieldCheck className="ws-shield" aria-label={folder.protectedReason} />}
          <small>{folder.end - folder.start}</small>
        </button>
      </div>
      {expanded && folder.children.length > 0 && <DirectoryBranch folders={folder.children} current={current} onSelect={onSelect} depth={depth + 1} />}
    </li>;
  })}</ul>;
}

function getWebsite(url: string) {
  try {
    const parsed = new URL(url);
    if (["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password) return parsed;
  } catch {
    return null;
  }
  return null;
}

function WebsiteIcon({ url }: { url: string }) {
  const [failed, setFailed] = useState("");
  const site = getWebsite(url);
  const icon = site && failed !== url ? getBookmarkFaviconUrl(site.origin, 32) : "";
  return <span className="ws-favicon" aria-hidden="true">{icon
    ? <img loading="lazy" alt="" src={icon} onError={() => setFailed(url)} />
    : <Globe2 />}</span>;
}

function DetailText({ value, label }: { value: string; label: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const text = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const element = text.current;
    if (!element || expanded) return;
    const observer = new ResizeObserver(() => setOverflows(element.scrollHeight > element.clientHeight + 1));
    observer.observe(element);
    return () => observer.disconnect();
  }, [value, expanded]);
  return <><span className={expanded ? "ws-expanded" : "ws-clamped"} ref={text}>{value}</span>
    {overflows && <button type="button" aria-expanded={expanded} className="ws-expand" onClick={() => setExpanded(!expanded)}>
      {expanded ? "收起" : "展开完整"}{label}
    </button>}
  </>;
}

const dialogTitles = { create: "添加书签", "create-folder": "新建文件夹", rename: "编辑书签", move: "移动书签", delete: "删除书签" };
type Draft = { action: "create" | "create-folder"; parent: Directory } | { action: "move" | "rename" | "delete"; entry: Entry };

function ProposalDialog({ draft, library, onPropose, onClose }: {
  draft: Draft; library: Library; onPropose: SubmitProposal; onClose: () => void;
}) {
  const { action } = draft;
  const entry = "entry" in draft ? draft.entry : undefined;
  const [title, setTitle] = useState(entry?.title ?? "");
  const [url, setUrl] = useState(entry?.url ?? "");
  const [targetId, setTargetId] = useState("parent" in draft ? draft.parent.id : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const showTarget = action === "move" || action === "create" || action === "create-folder";
  const target = library.folders.get(targetId);
  const original = useMemo(() => entry && library.entries.find((item) => item.id === entry.id), [entry, library]);
  const stale = entry && (!original || original.title !== entry.title || original.url !== entry.url || original.parentId !== entry.parentId || original.path !== entry.path);
  const blocked = stale ? "书签已被移动、修改或删除，请关闭并重新查看。" : original?.protectedReason;
  const invalidTarget = showTarget && (!target || target.protectedReason || target.id === entry?.parentId);
  const unchanged = action === "rename" && title.trim() === entry?.title && url.trim() === entry.url;
  const invalidTitle = action !== "delete" && action !== "move" && !title.trim();
  const disabled = Boolean(busy || blocked || invalidTarget || unchanged || invalidTitle);

  async function submit() {
    if (disabled) return;
    setBusy(true);
    try {
      if (draft.action === "create-folder") await onPropose({ action: "create-folder", title: title.trim(), parentId: targetId });
      if (draft.action === "create") await onPropose({ action: "create", title: title.trim(), url: url.trim(), parentId: targetId });
      if (draft.action === "rename") await onPropose({ action: "rename", bookmarkId: draft.entry.id, title: title.trim(),
        ...(url.trim() !== draft.entry.url ? { url: url.trim() } : {}) });
      if (draft.action === "move") await onPropose({ action: "move", bookmarkIds: [draft.entry.id], targetParentId: targetId });
      if (draft.action === "delete") await onPropose({ action: "delete", bookmarkIds: [draft.entry.id] });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "提案未保存，请重试");
      setBusy(false);
    }
  }

  return <PreviewDialog label={dialogTitles[action]} busy={busy} onClose={onClose}
    description="提交后会进入待审核列表。审核通过前，浏览器书签保持原样。"
    actions={<>
      <button type="button" data-dialog-return className="extension-page__wide-secondary" onClick={onClose} disabled={busy}>取消</button>
      <button type="submit" form="workspace-proposal" className="extension-page__wide-primary" disabled={disabled}>{busy ? "正在提交…" : "提交审核"}</button>
    </>}>
    <form id="workspace-proposal" className="ws-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      {entry && <div className="ws-original"><strong>{entry.title || "未命名书签"}</strong><span>{entry.path}</span><bdi dir="ltr">{entry.url}</bdi></div>}
      {action !== "delete" && action !== "move" && <label className="preview-dialog__field"><span>{action === "create-folder" ? "文件夹名称" : "书签标题"}</span>
        <input className="extension-control" value={title} disabled={busy} onChange={(event) => setTitle(event.target.value)} maxLength={256} required />
      </label>}
      {(action === "create" || action === "rename") && <label className="preview-dialog__field"><span>网址</span>
        <input className="extension-control" type="url" value={url} disabled={busy} onChange={(event) => setUrl(event.target.value)} placeholder="https://" maxLength={2048} required />
      </label>}
      {showTarget && <label className="preview-dialog__field"><span>目标目录</span>
        <select className="extension-control" value={targetId} disabled={busy} onChange={(event) => setTargetId(event.target.value)} required>
          <option value="" disabled>选择目录</option>
          {Array.from(library.folders.values()).map((folder) => <option key={folder.id} value={folder.id}
            disabled={Boolean(folder.protectedReason || folder.id === entry?.parentId)}>
            {folder.path}{folder.protectedReason ? "（受保护）" : folder.id === entry?.parentId ? "（当前位置）" : ""}
          </option>)}
        </select>
      </label>}
      {(blocked || error) && <p role="alert" className="ws-error">{blocked || error}</p>}
    </form>
  </PreviewDialog>;
}

export function BookmarkWorkspace({ onPropose }: { onPropose: SubmitProposal }) {
  const { library, error, refresh } = useLibrary();
  const [folderId, setFolderId] = useState("");
  const [entryId, setEntryId] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [draft, setDraft] = useState<Draft>();
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const detailsRef = useRef<HTMLElement>(null);
  const folder = library?.folders.get(folderId);
  const parent = folder ?? library?.defaultFolder;
  const matches = useMemo(() => {
    if (!library) return [];
    const entries = folder ? library.entries.slice(folder.start, folder.end) : library.entries;
    const terms = query.trim().toLocaleLowerCase().split(/\s+/);
    if (!terms[0]) return entries;
    return entries.filter((entry) => {
      const label = `${entry.title} ${entry.url} ${entry.path}`.toLocaleLowerCase();
      return terms.every((term) => label.includes(term));
    });
  }, [library, folder, query]);
  const pages = Math.ceil(matches.length / PAGE_SIZE);
  const currentPage = Math.max(0, Math.min(pages - 1, page));
  const visible = matches.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const selected = visible.find((entry) => entry.id === entryId) ?? visible[0];
  const website = selected && getWebsite(selected.url);

  useEffect(() => {
    if (draft) return;
    function focusSearch(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.select();
      }
    }
    document.addEventListener("keydown", focusSearch);
    return () => document.removeEventListener("keydown", focusSearch);
  }, [draft]);

  function resetSelection(nextPage = 0) {
    setEntryId("");
    setPage(nextPage);
    listRef.current?.scrollTo(0, 0);
  }

  if (error) return <div className="ws-empty" role="alert">{error}<button type="button" onClick={refresh}>重新读取</button></div>;
  if (!library) return <p className="ws-empty" role="status">正在读取书签…</p>;
  return <div className="ws-layout">
    <nav className="ws-tree" aria-label="书签目录">
      <div className="ws-caption"><h2>目录</h2>
        {parent && <button type="button" title={parent.protectedReason ?? "新建文件夹"} aria-label="新建文件夹" disabled={Boolean(parent.protectedReason)} onClick={() => setDraft({ action: "create-folder", parent })}><FolderPlus aria-hidden="true" /></button>}
      </div>
      <div className="ws-scroll">
        <button type="button" aria-current={!folder ? "true" : undefined} className={`ws-directory ws-all${folder ? "" : " is-selected"}`}
          onClick={() => { setFolderId(""); resetSelection(); }}><Bookmark aria-hidden="true" /><span>全部书签</span><small>{library.entries.length}</small></button>
        <DirectoryBranch folders={library.roots} current={folder?.id} onSelect={(id) => { setFolderId(id); resetSelection(); }} />
      </div>
    </nav>
    <section className="ws-list" aria-label="书签列表">
      <div className="ws-caption"><h2 title={folder?.path}>{folder?.label ?? "全部书签"}</h2><small role="status">{matches.length} 条</small>
        {parent && <button type="button" className="ws-add" title={parent.protectedReason ?? "添加书签"} disabled={Boolean(parent.protectedReason)} onClick={() => setDraft({ action: "create", parent })}><BookmarkPlus aria-hidden="true" />添加书签</button>}
      </div>
      <label className="ws-search"><Search aria-hidden="true" />
        <input type="search" aria-label="搜索书签" placeholder="搜索标题、网址或目录" ref={searchRef} value={query}
          onChange={(event) => { setQuery(event.target.value); resetSelection(); }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" && visible.length) {
              event.preventDefault();
              listRef.current?.querySelector<HTMLButtonElement>("[aria-pressed='true']")?.focus();
            }
          }} />
        {!query && <kbd>Ctrl K</kbd>}
      </label>
      <div className="ws-scroll" ref={listRef}>
        {visible.map((entry, position) => <button key={entry.id} type="button" className="ws-entry" aria-pressed={entry.id === selected.id}
          title={`${entry.title}\n${entry.path}`} tabIndex={entry.id === selected.id ? 0 : -1}
          onClick={() => {
            setEntryId(entry.id);
            if (window.matchMedia("(max-width: 800px)").matches) detailsRef.current?.focus();
          }}
          onKeyDown={(event) => {
            const target = { ArrowDown: position + 1, ArrowUp: position - 1, Home: 0, End: visible.length - 1 }[event.key];
            if (target === undefined || !visible[target]) return;
            event.preventDefault();
            setEntryId(visible[target].id);
            listRef.current?.querySelectorAll("button")[target]?.focus();
          }}>
          <WebsiteIcon url={entry.url} />
          <span><strong>{entry.title || "未命名书签"}</strong><small>{getWebsite(entry.url)?.hostname || "本地网址"}　{entry.path}</small></span>
          {entry.protectedReason && <ShieldCheck className="ws-shield" aria-label={entry.protectedReason} />}
          <ChevronRight aria-hidden="true" />
        </button>)}
        {!matches.length && <div className="ws-empty"><Bookmark aria-hidden="true" />{query ? "没有匹配的书签" : "这里还没有书签"}
          {query && <button type="button" onClick={() => setQuery("")}>清空搜索</button>}
        </div>}
      </div>
      {pages > 1 && <footer className="ws-pages">
        <button type="button" disabled={!currentPage} onClick={() => resetSelection(currentPage - 1)}>上一页</button>
        {currentPage + 1} / {pages}
        <button type="button" disabled={currentPage + 1 === pages} onClick={() => resetSelection(currentPage + 1)}>下一页</button>
      </footer>}
    </section>
    <aside className="ws-detail" tabIndex={-1} ref={detailsRef} aria-label="书签详情">
      <div className="ws-caption"><h2>书签详情</h2></div>
      {selected ? <div className="ws-scroll" key={selected.id}>
        <WebsiteIcon url={selected.url} />
        <h3><DetailText value={selected.title || "未命名书签"} label="标题" /></h3>
        {website ? <a className="ws-open" href={website.href} target="_blank" rel="noopener noreferrer">打开网页<ArrowUpRight aria-hidden="true" /></a>
          : <p className="ws-muted">仅可打开不含账号信息的 HTTP 或 HTTPS 地址。</p>}
        <dl>
          <dt>所在目录</dt><dd>{selected.path}</dd>
          <dt>网址</dt><dd dir="ltr"><DetailText value={selected.url} label="网址" /></dd>
          <dt>收藏时间</dt><dd>{selected.dateAdded ? new Date(selected.dateAdded).toLocaleString("zh-CN") : "未知"}</dd>
        </dl>
        {selected.protectedReason ? <div className="ws-protected"><ShieldCheck aria-hidden="true" />{selected.protectedReason}</div>
          : <><div className="ws-actions">
            <button type="button" onClick={() => setDraft({ action: "rename", entry: selected })}><Pencil aria-hidden="true" />编辑</button>
            <button type="button" onClick={() => setDraft({ action: "move", entry: selected })}><FolderInput aria-hidden="true" />移动</button>
            <button type="button" className="ws-danger" onClick={() => setDraft({ action: "delete", entry: selected })}><Trash2 aria-hidden="true" />删除</button>
          </div><p className="ws-muted">所有修改先提交审核，批准后才写入书签。</p></>}
      </div> : <div className="ws-empty">选中书签后可查看详情</div>}
    </aside>
    {draft && <ProposalDialog draft={draft} library={library} onPropose={onPropose} onClose={() => setDraft(undefined)} />}
  </div>;
}
