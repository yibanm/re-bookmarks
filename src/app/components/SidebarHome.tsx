import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  AlertTriangle, ArrowLeft, ArrowRight, ArrowUpRight, Bookmark, CheckCircle2, ChevronDown, ChevronRight,
  CircleHelp, Clock3, Copy, FileText, Folder, FolderInput, Grid2X2, Library, Link2Off, ListChecks,
  LoaderCircle, PanelRightOpen, Plug, Search, Settings, Sparkles, X,
} from "lucide-react";
import type { BookmarkImpressionMeta, BookmarkLinkHealthReport, BookmarkNode, FrequentBookmark, PreviewTaskCache } from "../types";
import { getFrequentBookmarks, hasHistoryPermission } from "../services/history";
import { getBookmarkFaviconUrl } from "../services/bookmarks";
import { isDefaultFavicon } from "../services/bookmarkLibrary";
import { getSemanticIndexMap } from "../services/semanticIndex";
import { getImpressionMatchIcon, isImpressionMatch, searchBookmarksByImpression } from "../services/impressionSearch";
import { useDeepImpressionSearch } from "../hooks/useDeepImpressionSearch";
import { useDuplicateBookmarkIgnores, useLinkHealthBookmarkIgnores } from "../hooks/useDuplicateBookmarkIgnores";
import { ensureRequiredHostPermission } from "../services/hostPermissions";
import { countDuplicateGroups, getLinkHealthProblemResults } from "../services/bookmarkTasks";
import { getHomeTasks, getOrganizeAction } from "../services/homeTasks";
import { getIgnoredManualTaskBookmarkIds, getLinkHealthReport, getPreviewPlan } from "../services/storage";
import { getPreviewTask } from "../services/previewTask";
import type { PopupCurrentPage } from "../services/popupQuickCard";
import { canOpenExtensionSidebar, openExtensionSidebar } from "../services/sidePanel";
import { sanitizeUrl } from "../services/rules";
import { useAppStore } from "../store/useAppStore";
import { filterAvailableBookmarks, getCurrentWhitelist, whitelistFingerprint } from "../services/whitelist";
import { AppBrand } from "./AppBrand";
import { TopNotice, TopNotices } from "./TopNotice";
import { SearchKeywordDropdown } from "./SearchKeywordDropdown";
import { ScrollEdges } from "./ScrollEdges";
import { PopupQuickCard } from "./PopupQuickCard";
import { SaveCurrentBookmark } from "./SaveCurrentBookmark";
import "../../styles/quick-home.css";

const optionsPage = "../options/index.html#";
const newTab = { target: "_blank", rel: "noopener noreferrer" };

function getDomain(url?: string) {
  if (!url) return "";
  try { return new URL(url).hostname.replace(/^www\./, ""); }
  catch { return ""; }
}

function SiteMark({ title, url }: { title: string; url?: string }) {
  const [failedUrl, setFailedUrl] = useState("");
  const favicon = url && url !== failedUrl ? getBookmarkFaviconUrl(url, 32) : "";
  const initial = Array.from(getDomain(url) || title || "·")[0].toUpperCase();
  return <span className="quick-mark" aria-hidden="true" data-tone={initial.charCodeAt(0) % 5}>
    {favicon ? <img src={favicon} alt="" draggable={false} onError={() => setFailedUrl(url ?? "")}
      onLoad={async event => { if (await isDefaultFavicon(event.currentTarget)) setFailedUrl(url ?? ""); }} /> : initial}
  </span>;
}

export async function getCurrentPage(bookmarks: BookmarkNode[]): Promise<PopupCurrentPage | null> {
  if (typeof chrome === "undefined" || !chrome.tabs?.query) return null;
  return new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError || !tabs[0]?.url || !/^(https?|file):/.test(tabs[0].url)) {
        resolve(null);
        return;
      }
      const tab = tabs[0];
      const url = tabs[0].url;
      const currentUrl = sanitizeUrl(url);
      const domain = getDomain(url);
      const savedPaths = new Set<string>();
      const related: BookmarkNode[] = [];
      for (const bookmark of bookmarks) {
        if (!bookmark.url) continue;
        if (sanitizeUrl(bookmark.url) === currentUrl) savedPaths.add(bookmark.path.join(" / ") || "根目录");
        else if (domain && related.length < 3 && getDomain(bookmark.url) === domain) related.push(bookmark);
      }
      resolve({ title: tab.title || domain || "当前网页", url, saved: Boolean(savedPaths.size), savedPaths: [...savedPaths], related, windowId: tab.windowId });
    });
  });
}

export function getHomeRecentLimit(compact: boolean) {
  return compact ? 4 : 5;
}

export function getHomeTaskVisual(kind: string): { icon: typeof Sparkles; tone: "amber" | "red" | "blue"; spin?: boolean } {
  switch (kind) {
    case "running": return { icon: LoaderCircle, tone: "blue", spin: true };
    case "failed": return { icon: AlertTriangle, tone: "red" };
    case "report": return { icon: FileText, tone: "red" };
    case "archive": return { icon: FolderInput, tone: "amber" };
    case "duplicate": return { icon: Copy, tone: "amber" };
    case "links": return { icon: Link2Off, tone: "amber" };
    case "healthy": return { icon: CheckCircle2, tone: "blue" };
    case "local": return { icon: Folder, tone: "blue" };
    default: return { icon: Sparkles, tone: "blue" };
  }
}

export function SidebarHome({ showAllTasks = false, compact = false }: { showAllTasks?: boolean; compact?: boolean }) {
  const { settings, bookmarks, pendingRecommendations, lastReport, loadAll, loading, error } = useAppStore();
  const { entries: duplicateIgnores } = useDuplicateBookmarkIgnores();
  const { entries: linkHealthIgnores } = useLinkHealthBookmarkIgnores();
  const [hasPreview, setHasPreview] = useState(false);
  const [previewTask, setPreviewTask] = useState<PreviewTaskCache | null>(null);
  const [currentPage, setCurrentPage] = useState<PopupCurrentPage | null>(null);
  const [linkHealthReport, setLinkHealthReport] = useState<BookmarkLinkHealthReport | null>(null);
  const [ignoredIds, setIgnoredIds] = useState<string[]>([]);
  const [refreshError, setRefreshError] = useState("");
  const [protection, setProtection] = useState<Awaited<ReturnType<typeof getCurrentWhitelist>> | null>(null);
  const [query, setQuery] = useState("");
  const [searchNotice, setSearchNotice] = useState("");
  const [frequent, setFrequent] = useState<FrequentBookmark[] | null>(null);
  const [showFrequent, setShowFrequent] = useState(false);
  const [semanticIndex, setSemanticIndex] = useState<Record<string, BookmarkImpressionMeta>>({});
  const searchRef = useRef<HTMLInputElement>(null);
  const startingSearch = useRef(false);
  const navigate = useNavigate();

  useEffect(() => {
    if (compact || !settings.enableHistory) return;
    let alive = true;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      setFrequent(null);
      try {
        if (!await hasHistoryPermission() || !alive || request !== revision) return;
        const items = await getFrequentBookmarks();
        if (alive && request === revision) setFrequent(items);
      } catch {
        if (alive && request === revision) setFrequent(null);
      }
    };
    void refresh();
    const events = [chrome.permissions?.onRemoved, chrome.permissions?.onAdded] as Array<chrome.events.Event<() => void> | undefined>;
    events.forEach((event) => event?.addListener(refresh));
    return () => {
      alive = false;
      events.forEach((event) => event?.removeListener(refresh));
    };
  }, [compact, settings.enableHistory, bookmarks]);

  useEffect(() => {
    let alive = true;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      void loadAll();
      void getSemanticIndexMap().then((index) => {
        if (alive && request === revision) setSemanticIndex(index);
      }).catch(() => undefined);
      try {
        const latest = await getCurrentWhitelist();
        if (!alive || request !== revision) return;
        setProtection(latest);
        if (!compact) {
          const [cache, task, report, ignored] = await Promise.all([
            getPreviewPlan(), getPreviewTask(), getLinkHealthReport(), getIgnoredManualTaskBookmarkIds(),
          ]);
          if (!alive || request !== revision) return;
          setLinkHealthReport(report);
          setPreviewTask(task);
          setIgnoredIds(ignored);
          setHasPreview(Boolean(cache?.whitelistFingerprint === whitelistFingerprint(latest.entries) && cache.movePlan.length || task?.movePlan?.length));
        }
        setRefreshError("");
      } catch (cause) {
        if (alive && request === revision) setRefreshError(cause instanceof Error ? cause.message : "读取书签失败");
      }
    };
    const changed = (_changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local") void refresh();
    };
    const events = [chrome.bookmarks?.onCreated, chrome.bookmarks?.onRemoved, chrome.bookmarks?.onChanged, chrome.bookmarks?.onMoved];
    void refresh();
    chrome.storage?.onChanged?.addListener(changed);
    for (const event of events) event?.addListener(refresh);
    return () => {
      alive = false;
      chrome.storage?.onChanged?.removeListener(changed);
      for (const event of events) event?.removeListener(refresh);
    };
  }, [compact, loadAll]);

  useEffect(() => {
    let alive = true;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void getCurrentPage(bookmarks).then((page) => { if (alive && request === revision) setCurrentPage(page); });
    };
    const events = [chrome.tabs?.onActivated, chrome.tabs?.onUpdated, chrome.windows?.onFocusChanged];
    refresh();
    for (const event of events) event?.addListener(refresh);
    return () => {
      alive = false;
      for (const event of events) event?.removeListener(refresh);
    };
  }, [bookmarks]);

  const tasks = useMemo(() => {
    if (compact) return [];
    const actionable = protection ? filterAvailableBookmarks(bookmarks, protection.index) : bookmarks;
    return getHomeTasks({
      bookmarks: actionable, recommendations: pendingRecommendations, ignoredIds, task: previewTask, hasPreview,
      failedCount: lastReport?.failedItems.length ?? 0,
      duplicateGroups: duplicateIgnores && protection ? countDuplicateGroups(bookmarks, duplicateIgnores, protection.index.protectedBookmarkIds) : 0,
      linkProblems: linkHealthReport && linkHealthIgnores ? getLinkHealthProblemResults(linkHealthReport, actionable, linkHealthIgnores).length : 0,
    }).tasks;
  }, [compact, bookmarks, protection, pendingRecommendations, ignoredIds, previewTask, hasPreview, lastReport, duplicateIgnores, linkHealthReport, linkHealthIgnores]);
  const action = getOrganizeAction(settings, previewTask, hasPreview);
  const queryText = query.trim();
  const searchableBookmarks = useMemo(() => bookmarks.flatMap((bookmark) => bookmark.url ? [{
    id: bookmark.id, title: bookmark.title, url: bookmark.url, folderPath: bookmark.path.join(" / "),
  }] : []), [bookmarks]);
  const existingTopFolders = useMemo(() => [...new Set(bookmarks.map((bookmark) => bookmark.path[0]).filter(Boolean))].slice(0, 30), [bookmarks]);
  const { state: deep, run, cancel, hasResult, running } = useDeepImpressionSearch({
    bookmarks: searchableBookmarks, semanticIndexMap: semanticIndex, existingTopFolders,
  });
  const matches = useMemo(() => queryText ? searchBookmarksByImpression(queryText, searchableBookmarks, semanticIndex) : [],
    [queryText, searchableBookmarks, semanticIndex]);
  const current = deep.query === queryText;
  const searching = current && running;
  const useDeep = current && hasResult && ((!deep.error && !searching) || deep.results?.length);
  const searchMatches = useDeep ? deep.results ?? [] : matches;
  const searchError = searchNotice || (current ? deep.error : "");
  const changeQuery = (value: string) => { setQuery(value); setSearchNotice(""); };
  const searchUrl = `${optionsPage}/workspace?q=${encodeURIComponent(queryText)}`;
  useEffect(() => {
    if (deep.query && deep.query !== queryText) cancel();
  }, [cancel, deep.query, queryText]);

  const handleDeepSearch = async () => {
    if (!queryText || searching || startingSearch.current) return;
    setSearchNotice("");
    if (!settings.provider.apiKey.trim() || !settings.provider.enabled) {
      setSearchNotice("请先连接并授权 AI 服务");
      return;
    }
    startingSearch.current = true;
    try {
      await ensureRequiredHostPermission();
      if (searchRef.current?.value.trim() === queryText) run(queryText);
    } catch (cause) {
      if (searchRef.current?.value.trim() === queryText) setSearchNotice(cause instanceof Error ? cause.message : "未授予网站访问权限");
    } finally {
      startingSearch.current = false;
    }
  };
  const openSidebar = async () => {
    try {
      await openExtensionSidebar(currentPage?.windowId, "/home");
      window.close();
    } catch (cause) {
      setRefreshError(cause instanceof Error ? cause.message : "打开侧边栏失败");
    }
  };

  const limit = getHomeRecentLimit(compact);
  const recent = useMemo(() => [...bookmarks].sort((left, right) => (right.dateAdded ?? 0) - (left.dateAdded ?? 0)).slice(0, limit), [bookmarks, limit]);
  const historyAvailable = !compact && settings.enableHistory && frequent !== null;
  const viewingFrequent = historyAvailable && showFrequent;
  const visible = viewingFrequent ? frequent.slice(0, limit) : recent;
  const taskList = <nav className="home-queue-list" aria-label="全部待办">
    {tasks.map((task) => {
      const { icon: Icon, spin, tone } = getHomeTaskVisual(task.kind);
      const progress = task.kind === "running" ? previewTask?.progress : null;
      return <Link key={task.to} to={task.to} className="home-queue-row" title={task.description}>
        <span className={`home-queue-row__icon home-queue-row__icon--${tone}`}><Icon aria-hidden="true" className={spin ? "home-action-spinner" : undefined} /></span>
        <span className="home-queue-row__label">{task.label}{progress && progress.totalBatches > 0 && ` (${progress.completedBatches}/${progress.totalBatches})`}</span>
        <ChevronRight className="home-row-chevron" aria-hidden="true" />
      </Link>;
    })}
    {!tasks.length && <p className="quick-hint">{loading ? "正在读取待办…" : "目前没有待办"}</p>}
  </nav>;

  return (
    <main className={`quick-home ${compact ? "quick-home--compact" : "quick-home--sidebar"}`}>
      <header className="quick-heading">
        <AppBrand linkHome={false} />
        {compact && canOpenExtensionSidebar() ? (
          <button type="button" aria-label="打开侧边栏" onClick={() => void openSidebar()}><PanelRightOpen aria-hidden="true" />侧边栏</button>
        ) : <a href={`${optionsPage}/welcome`} {...newTab}><CircleHelp aria-hidden="true" />使用指南</a>}
      </header>
      <TopNotices>
        <TopNotice message={error || refreshError || ""} tone="error" action={<button type="button" onClick={() => window.location.reload()}>重新加载</button>} />
      </TopNotices>
      {showAllTasks ? <section className="quick-task-page">
        <h1><button type="button" className="extension-page__back" onClick={() => navigate("/home")} aria-label="返回首页"><ArrowLeft aria-hidden="true" /></button>任务中心</h1>
        {taskList}
      </section> : <>
        <div className={`home-search-panel${queryText ? " home-search-panel--results" : ""}`}>
          <SearchKeywordDropdown query={query} onQueryChange={changeQuery} semanticIndex={semanticIndex} inputRef={searchRef}>
            {(inputProps) => <form className="home-search" role="search" onSubmit={(event) => {
              event.preventDefault();
              if (queryText) window.open(searchUrl, "_blank", "noopener,noreferrer");
            }}>
              <Search aria-hidden="true" />
              <input {...inputProps} value={query} onChange={(event) => changeQuery(event.target.value)} onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Escape" && query) { event.preventDefault(); changeQuery(""); }
                if (event.key === "Enter" && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                  event.preventDefault();
                  if (!event.repeat) void handleDeepSearch();
                }
              }} aria-label="搜索书签" placeholder="搜索标题、网址或用途" />
              {query && <button type="button" onClick={() => { changeQuery(""); searchRef.current?.focus(); }} aria-label="清除搜索"><X aria-hidden="true" /></button>}
            </form>}
          </SearchKeywordDropdown>
          {queryText && <section className="home-search-results" aria-label="搜索结果" aria-live="polite">
            <ScrollEdges className="home-search-results__list" resetKey={queryText}>
              <div className="scroll-edges__viewport">
                {searchMatches.length ? searchMatches.slice(0, 20).map((result) => {
                  const { bookmark } = result;
                  const path = bookmark.folderPath || getDomain(bookmark.url);
                  return <a key={bookmark.id} href={bookmark.url} {...newTab} className="home-search-result">
                    <SiteMark title={bookmark.title} url={bookmark.url} />
                    <span><strong title={bookmark.title}>{bookmark.title || "未命名书签"}</strong><small title={path}>{path}</small>
                      {result.matchHint && isImpressionMatch(result) && <em className="home-search-result__match">{getImpressionMatchIcon(result)} {result.matchHint}{result.healed && " · 已记住"}</em>}
                      {!result.matchHint && result.displayTags.length > 0 && <span className="home-search-result__tags">{result.displayTags.slice(0, 3).map((tag) => <b key={tag}>{tag}</b>)}</span>}
                    </span><ArrowUpRight aria-hidden="true" />
                  </a>;
                }) : <p>{loading ? "正在读取书签…" : "没有找到匹配的书签"}</p>}
              </div>
            </ScrollEdges>
            <div className="home-search-ai-bar">
              <button type="button" className="home-search-ai-row" onClick={() => void handleDeepSearch()} aria-disabled={searching} aria-keyshortcuts="Alt+Enter">
                {searching ? <LoaderCircle className="home-action-spinner" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
                <span className="home-search-ai-row__text"><strong>{searching ? "正在查找…" : "帮我找找"}</strong>{!searching && <small>用 AI 按用途查找</small>}</span>
                {!searching && <kbd>Alt + Enter</kbd>}
              </button>
              {searching && <button type="button" className="home-search-ai-stop" onClick={cancel}>停止</button>}
            </div>
            {searchError && <p className="quick-error" role="alert">{searchError} <a href={`${optionsPage}/options?tab=ai`} {...newTab}>AI 设置</a></p>}
            {current && !searchError && deep.expandedTerms.length > 0 && <p className="quick-hint">AI 联想词 {deep.expandedTerms.join("、")}</p>}
            <a href={searchUrl} {...newTab} className="home-search-more">在书签库中搜索 <ArrowRight aria-hidden="true" /></a>
          </section>}
        </div>
        {!queryText && <>
          <SaveCurrentBookmark key={currentPage?.url} page={currentPage} protection={protection} onSaved={(url, path) => {
            setCurrentPage((page) => page?.url === url ? { ...page, saved: true, savedPaths: [path] } : page);
            void loadAll();
          }} />
          <section className="quick-recent" aria-label={viewingFrequent ? "常访问书签" : "最近收藏"}>
            <div className="quick-section-title">
              <h2><Clock3 aria-hidden="true" />{viewingFrequent ? "常访问书签" : "最近收藏"}</h2>
              {historyAvailable && <button type="button" onClick={() => setShowFrequent(!showFrequent)}>{viewingFrequent ? "最近收藏" : "常访问"}</button>}
              <a href={viewingFrequent ? `${optionsPage}/history` : `${optionsPage}/workspace?view=recent`} {...newTab}>查看全部<ChevronRight aria-hidden="true" /></a>
            </div>
            {visible.map((bookmark) => <a key={bookmark.id} href={bookmark.url} {...newTab} title={bookmark.title || bookmark.url} className="home-recent-row">
              <SiteMark title={bookmark.title} url={bookmark.url} />
              <span><strong>{bookmark.title || "未命名书签"}</strong><small>{getDomain(bookmark.url) || "本地书签"}</small></span>
              <ArrowUpRight aria-hidden="true" />
            </a>)}
            {!visible.length && (loading ? <div className="home-skeleton-list" role="status">
              <span className="sr-only">正在读取书签…</span>
              {[1, 2, 3].map((index) => <span key={index} className="home-skeleton-block home-skeleton-row--compact" />)}
            </div> : <div className="quick-empty">
              <Bookmark aria-hidden="true" /><span>{viewingFrequent ? "还没有访问记录" : "收藏的网页会显示在这里"}</span>
              {!viewingFrequent && <a href={`${optionsPage}/import`} {...newTab}>导入书签</a>}
            </div>)}
          </section>
          {pendingRecommendations.length > 0 && <details className="quick-suggestions">
            <summary><FolderInput aria-hidden="true" />归档建议 <span>{pendingRecommendations.length}</span><ChevronDown aria-hidden="true" /></summary>
            <PopupQuickCard currentPage={null} bookmarks={bookmarks} pendingRecommendations={pendingRecommendations}
              hasApiKey={Boolean(settings.provider.apiKey.trim())} maxNestingLevel={settings.maxNestingLevel} onRefresh={loadAll} onCurrentPageSaved={() => {}} />
          </details>}
          {!compact && <>
            {currentPage && currentPage.related.length > 0 && <details className="quick-related">
              <summary><Folder aria-hidden="true" />同网站的书签 <span>{currentPage.related.length}</span><ChevronDown aria-hidden="true" /></summary>
              {currentPage.related.map((bookmark) => <a key={bookmark.id} href={bookmark.url} {...newTab} className="home-recent-row">
                <SiteMark title={bookmark.title} url={bookmark.url} /><span>{bookmark.title || "未命名书签"}</span><ArrowUpRight aria-hidden="true" />
              </a>)}
            </details>}
            <details className="quick-tasks">
              <summary><ListChecks aria-hidden="true" />整理待办 <span>{tasks.length}</span><ChevronDown aria-hidden="true" /></summary>
              {taskList}
              <Link to="/tasks" className="home-search-more">任务中心 <ArrowRight aria-hidden="true" /></Link>
            </details>
            <nav aria-label="整理书签" className="quick-tools">
              <Link to={action.to === "/options" ? "/options?tab=ai" : action.to}><Sparkles aria-hidden="true" />{action.label}</Link>
              <Link to="/more"><Grid2X2 aria-hidden="true" />更多工具</Link>
            </nav>
          </>}
        </>}
      </>}
      <nav className="quick-footer" aria-label="快捷入口">
        <a href={`${optionsPage}/workspace`} {...newTab}><Library aria-hidden="true" />书签库</a>
        <a href={`${optionsPage}/mcp`} {...newTab}><Plug aria-hidden="true" />MCP 连接</a>
        <a href={`${optionsPage}/options`} {...newTab}><Settings aria-hidden="true" />设置</a>
      </nav>
    </main>
  );
}
