import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
  ArrowDownWideNarrow, Bookmark, Check, ChevronDown, ChevronRight, ClipboardCheck, Clock3, Folder, FolderInput,
  FolderOpen, FolderPlus, Info, ListFilter, ListChecks, Menu, Pencil, Plug, Plus, Search, Settings, ShieldCheck,
  Trash2, Wrench, X,
} from "lucide-react";
import { getBookmarkFaviconUrl } from "../services/bookmarks";
import {
  findLibraryEntries, getWebsite, indexLibrary, isDefaultFavicon, type Directory, type Library, type LibraryEntry as Entry,
  type LibraryFilter, type LibrarySort,
} from "../services/bookmarkLibrary";
import { MAX_BOOKMARK_BATCH } from "../services/mcpProposals";
import { getCurrentWhitelist } from "../services/whitelist";
import { STORAGE_KEYS } from "../services/storage";
import { AppBrand } from "./AppBrand";
import { BookmarkRowMenu } from "./BookmarkRowActionMenu";
import { WorkspaceEditor, type WorkspaceDraft } from "./WorkspaceEditor";
import type { NoticeTone } from "./TopNotice";

export { indexLibrary };

const PAGE_SIZE = 100;
const sortOptions = { latest: "最近添加", oldest: "最早添加", title: "按标题", site: "按网站", browser: "浏览器顺序" };
const filterOptions = { all: "全部", editable: "可编辑", protected: "受保护", direct: "仅当前目录" };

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
    events.forEach(event => event?.addListener(schedule));
    chrome.storage.onChanged.addListener(onStorage);
    return () => {
      revision.current++;
      window.clearTimeout(timer);
      events.forEach(event => event?.removeListener(schedule));
      chrome.storage.onChanged.removeListener(onStorage);
    };
  }, [refresh]);
  return { library, error, refresh };
}

function DirectoryBranch({ folders, current, onSelect, depth = 0 }: {
  folders: Directory[]; current?: string; onSelect: (id: string) => void; depth?: number;
}) {
  const [toggled, setToggled] = useState(new Set<string>());
  return <ul>{folders.map(folder => {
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

function WebsiteIcon({ site, label }: { site: URL | null; label: string }) {
  const [failed, setFailed] = useState("");
  const icon = site && failed !== site.origin ? getBookmarkFaviconUrl(site.origin, 32) : "";
  const initial = Array.from(label)[0]?.toUpperCase() ?? "?";
  return <span className="ws-favicon" aria-hidden="true" data-tone={initial.charCodeAt(0) % 5}>
    {icon && site ? <img loading="lazy" alt="" src={icon} onError={() => setFailed(site.origin)}
      onLoad={async event => { if (await isDefaultFavicon(event.currentTarget)) setFailed(site.origin); }} /> : initial}
  </span>;
}

function BookmarkCard({ entry, selecting, selected, onToggle, onEdit }: {
  entry: Entry; selecting: boolean; selected: boolean; onToggle: () => void; onEdit: (draft: WorkspaceDraft) => void;
}) {
  const site = getWebsite(entry.url);
  const domain = site?.host.replace(/^www\./i, "") || "查看网址";
  const title = entry.title || domain;
  const protectedEntry = Boolean(entry.protectedReason);
  const inspect = () => onEdit({ action: "details", entries: [entry] });
  const contents = <>
    <WebsiteIcon site={site} label={site ? domain : title} />
    <span className="ws-entry-text"><strong>{title}</strong><small>{domain}</small></span>
    {protectedEntry && <ShieldCheck className="ws-shield" aria-label={entry.protectedReason} />}
  </>;

  return <article className={`ws-card${selected ? " is-selected" : ""}`}>
    {selecting ? <button type="button" className="ws-entry" aria-pressed={selected} disabled={protectedEntry}
      title={entry.protectedReason ?? title} onClick={onToggle}>
      {contents}{!protectedEntry && <span className="ws-check" aria-hidden="true">{selected && <Check />}</span>}
    </button> : <>
      {site ? <a href={site.href} target="_blank" rel="noopener noreferrer" className="ws-entry" title={`${title}\n${entry.path}\n${entry.url}`}>{contents}</a>
        : <button type="button" className="ws-entry" title={`${title}\n${entry.path}`} onClick={inspect}>{contents}</button>}
      <BookmarkRowMenu bookmarkTitle={title} busy={false} isProtected={protectedEntry}>
        <DropdownMenu.Item className="bookmark-row-menu__item" onSelect={inspect}><Info aria-hidden="true" />详情</DropdownMenu.Item>
        <DropdownMenu.Item className="bookmark-row-menu__item" disabled={protectedEntry} onSelect={() => onEdit({ action: "rename", entries: [entry] })}>
          <Pencil aria-hidden="true" />编辑
        </DropdownMenu.Item>
        <DropdownMenu.Item className="bookmark-row-menu__item" disabled={protectedEntry} onSelect={() => onEdit({ action: "move", entries: [entry] })}>
          <FolderInput aria-hidden="true" />移动
        </DropdownMenu.Item>
        <DropdownMenu.Separator className="bookmark-row-menu__separator" />
        <DropdownMenu.Item className="bookmark-row-menu__item bookmark-row-menu__item--danger" disabled={protectedEntry}
          onSelect={() => onEdit({ action: "delete", entries: [entry] })}><Trash2 aria-hidden="true" />删除</DropdownMenu.Item>
      </BookmarkRowMenu>
    </>}
  </article>;
}

type WorkspaceProps = {
  reviewing: boolean; pending?: number; review: ReactNode; reviewError?: ReactNode;
  notify: (message: string, tone: NoticeTone) => void;
};

export function BookmarkWorkspace({ reviewing, pending, review, reviewError, notify }: WorkspaceProps) {
  const { library, error, refresh } = useLibrary();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const recent = !reviewing && params.get("view") === "recent";
  const folderId = !reviewing && !recent ? params.get("folder") : null;
  const folder = library?.folders.get(folderId ?? "");
  const initialQuery = params.get("q") ?? "";
  const [query, setQuery] = useState(initialQuery);
  const [sort, setSort] = useState<LibrarySort>("latest");
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [draft, setDraft] = useState<WorkspaceDraft>();
  const [showNavigation, setShowNavigation] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Entry[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const parent = useMemo(() => {
    if (!library) return;
    const candidate = folder ?? library.defaultFolder;
    return candidate && !candidate.protectedReason ? candidate : [...library.folders.values()].find(item => !item.protectedReason);
  }, [library, folder]);
  const matches = useMemo(() => library && !reviewing ? findLibraryEntries(library, folder, { query, filter, sort, recent }) : [],
    [library, reviewing, folder, query, filter, sort, recent]);
  const selectedIds = new Set(selected.map(entry => entry.id));
  const visible = matches.slice(0, limit);
  const heading = reviewing ? "提案审核" : folder?.label ?? (recent ? "最近收藏" : "全部书签");
  const activeSelection = Boolean(selected.length);

  const deselect = useCallback(() => { setSelecting(false); setSelected([]); }, []);
  useEffect(() => {
    setQuery(initialQuery);
    setFilter("all");
    setSort("latest");
    setShowNavigation(false);
    deselect();
  }, [initialQuery, reviewing, recent, folderId, deselect]);
  useEffect(() => {
    setLimit(PAGE_SIZE);
    listRef.current?.scrollTo(0, 0);
  }, [reviewing, recent, folderId, sort, filter, query]);
  useEffect(() => {
    if (draft) return;
    function handleKeys(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setShowNavigation(false);
        searchRef.current?.select();
      } else if (event.key === "Escape") {
        if (showNavigation) {
          setShowNavigation(false);
          menuRef.current?.focus();
        } else if (selecting) deselect();
        else if (document.activeElement === searchRef.current) setQuery("");
      }
    }
    document.addEventListener("keydown", handleKeys);
    return () => document.removeEventListener("keydown", handleKeys);
  }, [draft, deselect, selecting, showNavigation]);

  function toggleSelection(entry: Entry) {
    if (selectedIds.has(entry.id)) setSelected(selected.filter(item => item.id !== entry.id));
    else if (selected.length < MAX_BOOKMARK_BATCH) setSelected([...selected, entry]);
    else notify(`单次最多操作 ${MAX_BOOKMARK_BATCH} 条书签。`, "warning");
  }

  function openWorkspace(path: string) {
    setShowNavigation(false);
    setQuery("");
    setFilter("all");
    deselect();
    void navigate(path);
  }

  function add(action: "create" | "create-folder") {
    if (!parent) return;
    setShowNavigation(false);
    setDraft({ action, parentId: parent.id });
  }

  const search = <form role="search" className="ws-search" onSubmit={event => {
    event.preventDefault();
    if (reviewing) void navigate(`/workspace?q=${encodeURIComponent(query)}`);
  }}>
    <Search aria-hidden="true" />
    <input ref={searchRef} placeholder={folder || recent ? "搜索当前范围…" : "搜索标题、网址或文件夹…"} aria-label="搜索书签"
      autoComplete="off" value={query} onChange={event => { setQuery(event.target.value); if (selecting) deselect(); }} />
    {query ? <button type="button" aria-label="清除搜索" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><X aria-hidden="true" /></button>
      : <kbd>Ctrl K</kbd>}
  </form>;

  return <div className="ws-layout">
    <header className="ws-topbar">
      <div className="ws-brand">
        <button ref={menuRef} className="ws-mobile-toggle" type="button" aria-label="书签导航" aria-expanded={showNavigation} aria-controls="ws-navigation"
          onClick={() => setShowNavigation(!showNavigation)}>{showNavigation ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}</button>
        <Link to="/workspace" aria-label="richkobe Bookmarks 书签库" onClick={() => setShowNavigation(false)}><AppBrand linkHome={false} /></Link>
      </div>
      {search}
      <button type="button" className="ws-primary ws-create" aria-label="添加书签" title={!parent ? "没有可写入的目录" : "添加书签"}
        onClick={() => add("create")} disabled={!parent}><Plus aria-hidden="true" />添加<span>书签</span></button>
    </header>
    <nav className={`ws-tree${showNavigation ? " is-open" : ""}`} id="ws-navigation" aria-label="书签导航">
      <div className="ws-shortcuts">
        <button type="button" onClick={() => openWorkspace("/workspace")} aria-current={!reviewing && !recent && !folder ? "page" : undefined}>
          <Bookmark aria-hidden="true" />全部书签<small>{library?.entries.length.toLocaleString()}</small>
        </button>
        <button type="button" onClick={() => openWorkspace("/workspace?view=recent")} aria-current={recent ? "page" : undefined}><Clock3 aria-hidden="true" />最近收藏</button>
        <button type="button" onClick={() => openWorkspace("/workspace/review")} aria-current={reviewing ? "page" : undefined}>
          <ClipboardCheck aria-hidden="true" />提案审核{Boolean(pending) && <small className="ws-count">{pending}</small>}
        </button>
      </div>
      <div className="ws-caption"><h2>文件夹</h2>
        <button type="button" title="新建文件夹" aria-label="新建文件夹" disabled={!parent} onClick={() => add("create-folder")}><FolderPlus aria-hidden="true" /></button>
      </div>
      <div className="ws-directories">
        {library && <DirectoryBranch folders={library.roots} current={folder?.id} onSelect={id => openWorkspace(`/workspace?folder=${encodeURIComponent(id)}`)} />}
      </div>
      <div className="ws-shortcuts ws-tools">
        <Link to="/manage"><Wrench aria-hidden="true" />整理工具</Link>
        <Link to="/mcp"><Plug aria-hidden="true" />MCP 连接</Link>
        <Link to="/options"><Settings aria-hidden="true" />设置</Link>
      </div>
    </nav>
    <section className={`ws-content${showNavigation ? " is-obscured" : ""}`} aria-label={heading}>
      {reviewError}
      {!reviewing && error && <div className="ws-error" role="alert">{error}<button type="button" onClick={refresh}>重新读取</button></div>}
      <div className="ws-toolbar">
        <div className="ws-section-title"><h1 title={folder?.path}>{heading}</h1>
          {!reviewing && library && <span aria-live="polite">{matches.length.toLocaleString()}</span>}
        </div>
        {!reviewing && !selecting && <div className="ws-controls">
          <label className="ws-option" title="排序"><ArrowDownWideNarrow aria-hidden="true" />{sortOptions[sort]}
            <select aria-label="排序" value={sort} onChange={event => setSort(event.target.value as LibrarySort)}>
              {Object.entries(sortOptions).map(([value, label]) => (value !== "browser" || !recent) && <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className={`ws-option${filter !== "all" ? " is-filtered" : ""}`} title="筛选"><ListFilter aria-hidden="true" />{filter === "all" ? "筛选" : filterOptions[filter]}
            <select aria-label="筛选" value={filter} onChange={event => setFilter(event.target.value as LibraryFilter)}>
              {Object.entries(filterOptions).map(([value, label]) => (value !== "direct" || folder) && <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <button type="button" onClick={() => setSelecting(true)} disabled={!matches.length}><ListChecks aria-hidden="true" />多选</button>
        </div>}
        {!reviewing && selecting && <div className="ws-controls ws-bulk">
          <span aria-live="polite">已选 {selected.length}/{MAX_BOOKMARK_BATCH}</span>
          <button type="button" disabled={!activeSelection} onClick={() => setDraft({ action: "move", entries: selected })}><FolderInput aria-hidden="true" />移动</button>
          <button type="button" disabled={!activeSelection} className="ws-danger" onClick={() => setDraft({ action: "delete", entries: selected })}><Trash2 aria-hidden="true" />删除</button>
          <button type="button" onClick={deselect}>取消</button>
        </div>}
      </div>
      <div className="ws-results" ref={listRef}>
        {reviewing ? review : !library ? !error && <p className="ws-empty" role="status">正在读取书签…</p> : visible.length ? <>
          <div className="ws-grid">{visible.map(entry => <BookmarkCard key={entry.id} entry={entry} selecting={selecting}
            selected={selectedIds.has(entry.id)} onToggle={() => toggleSelection(entry)} onEdit={setDraft} />)}</div>
          {limit < matches.length && <div className="ws-load"><button type="button" onClick={() => setLimit(limit + PAGE_SIZE)}>
            加载更多（已显示 {limit} / {matches.length}）<ChevronDown aria-hidden="true" /></button></div>}
        </> : <div className="ws-empty">
          {query || filter !== "all" ? <><Search aria-hidden="true" /><h2>没有符合条件的书签</h2>
            <button type="button" onClick={() => { setQuery(""); setFilter("all"); }}>清除搜索和筛选</button></>
            : <><Bookmark aria-hidden="true" /><h2>{folder ? "这个文件夹还是空的" : "还没有收藏书签"}</h2>
              <div className="ws-actions"><button type="button" disabled={!parent} onClick={() => add("create")}>添加书签</button><Link to="/import">导入书签</Link></div></>}
        </div>}
      </div>
    </section>
    {draft && library && <WorkspaceEditor draft={draft} library={library} onClose={() => setDraft(undefined)} onSaved={(message, tone) => {
      setDraft(undefined);
      deselect();
      notify(message, tone);
      void refresh();
    }} />}
  </div>;
}
