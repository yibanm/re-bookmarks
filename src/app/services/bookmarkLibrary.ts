import { getBookmarkFaviconUrl, getDefaultBookmarkParentIdFromTree, isBookmarkFolder, type BrowserBookmarkNode } from "./bookmarks";
import type { WhitelistIndex } from "./whitelist";

export type Directory = { id: string; label: string; path: string; start: number; end: number; children: Directory[]; protectedReason?: string };
export type LibraryEntry = { id: string; title: string; url: string; parentId: string; path: string; dateAdded?: number; protectedReason?: string };
export type Library = ReturnType<typeof indexLibrary>;

export function indexLibrary(tree: BrowserBookmarkNode[], index: WhitelistIndex) {
  const folders = new Map<string, Directory>();
  const entries: LibraryEntry[] = [];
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

export function getWebsite(url: string) {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed : null;
}

let defaultFavicon: Promise<Uint8ClampedArray> | undefined;
let iconCanvas: CanvasRenderingContext2D | null;

function pixels(image: HTMLImageElement) {
  if (!iconCanvas) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 12;
    iconCanvas = canvas.getContext("2d", { willReadFrequently: true });
  }
  if (!iconCanvas) throw new Error("无法读取图标");
  iconCanvas.clearRect(0, 0, 12, 12);
  iconCanvas.drawImage(image, 0, 0, 12, 12);
  return iconCanvas.getImageData(0, 0, 12, 12).data;
}

async function readDefaultFavicon() {
  const fallback = new Image();
  fallback.src = getBookmarkFaviconUrl("https://missing-favicon.invalid/", 32);
  await fallback.decode();
  return pixels(fallback);
}

export async function isDefaultFavicon(image: HTMLImageElement) {
  try {
    const reference = await (defaultFavicon ??= readDefaultFavicon());
    const actual = pixels(image);
    return reference.every((value, index) => value === actual[index]);
  } catch {
    return false;
  }
}

export type LibraryFilter = "all" | "editable" | "protected" | "direct";
export type LibrarySort = "browser" | "latest" | "oldest" | "title" | "site";

export function findLibraryEntries(library: Library, folder: Directory | undefined, options: {
  query: string; filter: LibraryFilter; sort: LibrarySort; recent: boolean;
}) {
  const { query, filter, sort, recent } = options;
  const entries = folder ? library.entries.slice(folder.start, folder.end) : library.entries.slice();
  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const latest = (left: LibraryEntry, right: LibraryEntry) => (right.dateAdded ?? 0) - (left.dateAdded ?? 0);
  const range = recent ? entries.sort(latest).slice(0, 100) : entries;
  const matches = range.filter(entry => {
    if (filter === "direct" && folder && entry.parentId !== folder.id) return false;
    if (filter === "editable" && entry.protectedReason) return false;
    if (filter === "protected" && !entry.protectedReason) return false;
    if (!terms.length) return true;
    const label = `${entry.title} ${entry.url} ${entry.path}`.toLocaleLowerCase();
    return terms.every(term => label.includes(term));
  });
  if (sort === "latest" && !recent) matches.sort(latest);
  if (sort === "oldest") matches.sort((left, right) => latest(right, left));
  if (sort === "title" || sort === "site") {
    const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
    const labels = new Map(matches.map(entry => [entry.id, sort === "site" ? getWebsite(entry.url)?.hostname ?? entry.url : entry.title]));
    matches.sort((left, right) => collator.compare(labels.get(left.id)!, labels.get(right.id)!));
  }
  return matches;
}
