import { lazy, Suspense, useEffect, useRef } from "react";
import { HashRouter, Routes, Route, useLocation, useNavigate } from "react-router";
import { SidebarHome } from "./components/SidebarHome";
import { PopupHome } from "./components/PopupHome";
import { PRODUCT_NAME } from "./components/AppBrand";
import { Options } from "./components/Options";
import { Preview } from "./components/Preview";
import { Report } from "./components/Report";
import { Recommendations } from "./components/Recommendations";
import { History } from "./components/History";
import { ManageBookmarks } from "./components/ManageBookmarks";
import { HabitPresets } from "./components/HabitPresets";
import { Backups } from "./components/Backups";
import { ImportBookmarks } from "./components/ImportBookmarks";
import { Onboarding } from "./components/Onboarding";
import { MoreTools } from "./components/MoreTools";
import {
  clearPendingSidebarRoute,
  consumePendingSidebarRoute,
  PENDING_SIDEBAR_ROUTE_STORAGE_KEY,
  readFreshPendingSidebarRoute,
} from "./services/sidePanel";
import { useAppStore } from "./store/useAppStore";

const WorkspacePage = lazy(() => import("./components/WorkspaceReview"));
const McpPage = lazy(() => import("./components/McpSettings"));

type AppProps = {
  defaultView?: "popup" | "options" | "sidebar";
};

function AppRoutes({ defaultView = "popup" }: AppProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const locationRef = useRef(`${location.pathname}${location.search}`);
  locationRef.current = `${location.pathname}${location.search}`;
  const { settings, loadSettings } = useAppStore();
  const isPopupHome = defaultView === "popup" && ["/", "/home"].includes(location.pathname);
  const isPopupWindow = defaultView === "popup";
  const isSidebarWindow = defaultView === "sidebar";

  useEffect(() => {
    const titles: Record<string, string> = {
      "/": defaultView === "options" && settings.onboardingCompleted ? "设置" : "",
      "/options": "设置",
      "/workspace": "书签库",
      "/mcp": "MCP 连接",
      "/welcome": "快速上手",
      "/workspace/review": "提案审核",
    };
    const title = titles[location.pathname];
    document.title = title ? `${PRODUCT_NAME} - ${title}` : PRODUCT_NAME;
  }, [defaultView, location.pathname, settings.onboardingCompleted]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    if (!isSidebarWindow) return;
    let active = true;
    const applyTarget = (target: string | null) => {
      if (!active || !target) return;
      if (locationRef.current !== target) {
        void navigate(target);
      }
    };
    void consumePendingSidebarRoute().then(applyTarget);

    if (typeof chrome === "undefined" || !chrome.storage?.onChanged) {
      return () => {
        active = false;
      };
    }

    const handleStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local" || !changes[PENDING_SIDEBAR_ROUTE_STORAGE_KEY]) return;
      const target = readFreshPendingSidebarRoute(changes[PENDING_SIDEBAR_ROUTE_STORAGE_KEY].newValue);
      if (!target) return;
      void clearPendingSidebarRoute().finally(() => {
        applyTarget(target);
      });
    };

    chrome.storage.onChanged.addListener(handleStorageChanged);
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(handleStorageChanged);
    };
  }, [isSidebarWindow, navigate]);

  useEffect(() => {
    // 首页记录离开时的滚动位置；返回首页时由 SidebarHome 恢复，避免打断其它页面的顶部定位
    const isHome = location.pathname === "/" || location.pathname === "/home";
    if (isHome) return;
    window.scrollTo(0, 0);
  }, [location.pathname]);

  const home = isPopupWindow ? <PopupHome /> : isSidebarWindow ? <SidebarHome />
    : settings.onboardingCompleted ? <Options /> : <Onboarding defaultView={defaultView} />;

  const workspace = <Suspense fallback={<p role="status" className="extension-empty">正在打开书签工作台…</p>}>
    <WorkspacePage />
  </Suspense>;

  return (
    <div
      className={
        isPopupWindow
          ? `remarks-app bookmark-popup-window${isPopupHome ? " bookmark-popup-window--home" : ""}`
          : isSidebarWindow
            ? "remarks-app sidebar-shell"
            : "remarks-app w-full min-h-screen"
      }
    >
      <Routes>
        <Route
          path="/"
          element={home}
        />
        <Route path="/options" element={<Options />} />
        <Route path="/welcome" element={<Onboarding defaultView={defaultView} />} />
        <Route path="/mcp" element={<Suspense fallback={<p role="status" className="extension-empty">正在读取 MCP 连接…</p>}><McpPage /></Suspense>} />
        <Route path="/home" element={isPopupWindow ? <PopupHome /> : <SidebarHome />} />
        <Route path="/preview" element={<Preview />} />
        <Route path="/report" element={<Report />} />
        <Route path="/recommendations" element={<Recommendations />} />
        <Route path="/history" element={<History />} />
        <Route path="/manage" element={<ManageBookmarks />} />
        <Route path="/workspace" element={workspace} />
        <Route path="/workspace/review" element={workspace} />
        <Route path="/habits" element={<HabitPresets />} />
        <Route path="/backups" element={<Backups />} />
        <Route path="/import" element={<ImportBookmarks />} />
        <Route path="/more" element={<MoreTools />} />
        <Route path="/tasks" element={<SidebarHome showAllTasks />} />
      </Routes>
    </div>
  );
}

export default function App(props: AppProps) {
  return (
    <HashRouter>
      <AppRoutes {...props} />
    </HashRouter>
  );
}
