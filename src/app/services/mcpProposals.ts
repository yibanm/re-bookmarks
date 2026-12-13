import { createProposalBackup } from "./backups";
import {
  createBookmarkInFolder, createFolderInFolder, getBookmarkTree, isBookmarkFolder,
  isSeparatorNode, moveBookmark, removeBookmark, updateBookmark, type BrowserBookmarkNode,
} from "./bookmarks";
import { sanitizeUrl } from "./rules";
import { setStorageValue } from "./storage";
import { withStorageMutation } from "./storageMutation";
import { getCurrentWhitelist } from "./whitelist";

export const MCP_PROPOSALS_STORAGE_KEY = "remarks.mcpProposals";
const MAX_PROPOSALS = 100;
const MAX_AGE = 30 * 24 * 60 * 60 * 1000;
const INTERRUPTED_WITHOUT_LOCK_AFTER = 5 * 60 * 1000;
const MAX_BATCH = 20;
const MAX_PAGE_BYTES = 400_000;
const encoder = new TextEncoder();

type Input = Record<string, unknown>;
type Snapshot = { id?: string; parentId: string; title: string; url?: string; path: string[] };
type Entry = { node: BrowserBookmarkNode; path: string[]; managed: boolean };
export type McpBookmarkAction = "create" | "create-folder" | "rename" | "move" | "delete";
export type McpProposalStatus = "pending" | "applying" | "rejected" | "applied" | "partial" | "failed" | "expired";
export type McpProposal = {
  id: string;
  action: McpBookmarkAction;
  status: McpProposalStatus;
  createdAt: number;
  updatedAt: number;
  source: "mcp" | "workspace";
  bookmarkIds: string[];
  items: Snapshot[];
  targetParentId?: string;
  targetParentTitle?: string;
  targetPath?: string[];
  newTitle?: string;
  newUrl?: string;
  error?: string;
  backupId?: string;
  succeededCount?: number;
  failures?: { id: string; message: string }[];
};

function text(value: unknown, field: string, maximum = 128) {
  if (typeof value !== "string" || !value.trim() || value.length > maximum || /[\u0000-\u001f]/.test(value)) {
    throw new Error(`${field} 需要 1 至 ${maximum} 个有效字符`);
  }
  return value.trim();
}

function webUrl(value: unknown) {
  const input = text(value, "url", 2048);
  const parsed = URL.canParse(input) ? new URL(input) : null;
  if (!parsed || !["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("仅支持不含凭据的 HTTP 或 HTTPS 网址");
  }
  if (parsed.href.length > 2048) throw new Error("编码后的网址不能超过 2048 个字符");
  return parsed.href;
}

function publicUrl(url?: string) {
  if (!url || !URL.canParse(url)) return null;
  return ["http:", "https:"].includes(new URL(url).protocol) ? sanitizeUrl(url) : null;
}

function catalog(tree: BrowserBookmarkNode[]) {
  const entries = new Map<string, Entry>();
  function visit(node: BrowserBookmarkNode, path: string[], managed: boolean) {
    if (isSeparatorNode(node)) return;
    const readOnly = managed || Boolean(node.unmodifiable);
    entries.set(node.id, { node, path, managed: readOnly });
    const childPath = [...path, node.title];
    for (const child of node.children ?? []) visit(child, childPath, readOnly);
  }
  for (const root of tree) for (const child of root.children ?? []) visit(child, [], false);
  return entries;
}

async function capture(input: Input) {
  const { action } = input;
  if (action !== "create" && action !== "create-folder" && action !== "rename" && action !== "move" && action !== "delete") {
    throw new Error("不支持的提案操作");
  }
  const creating = action === "create" || action === "create-folder";
  const { tree, index } = await getCurrentWhitelist();
  const entries = catalog(tree);
  const change: Pick<McpProposal, "action" | "bookmarkIds" | "items" | "targetParentId" | "targetParentTitle" | "targetPath" | "newTitle" | "newUrl"> = {
    action, bookmarkIds: [], items: [],
  };
  if (creating || action === "move") {
    const targetId = text(creating ? input.parentId : input.targetParentId, "目标目录");
    const destination = entries.get(targetId);
    if (!destination || !isBookmarkFolder(destination.node) || destination.managed) throw new Error("目标目录不存在或不可写");
    if (index.protectedFolderIds.has(targetId)) throw new Error("目标目录受白名单保护");
    change.targetParentId = targetId;
    change.targetParentTitle = destination.node.title;
    change.targetPath = [...destination.path, destination.node.title];
  }
  if (creating) {
    const title = text(input.title, "名称", 256);
    change.newTitle = title;
    if (action === "create") change.newUrl = webUrl(input.url);
    change.items.push({ parentId: change.targetParentId!, path: change.targetPath!, title, url: change.newUrl });
    return change;
  }
  if (input.bookmarkId !== undefined && input.bookmarkIds !== undefined) throw new Error("请只指定 bookmarkId 或 bookmarkIds 其中一项");
  const rawIds = input.bookmarkIds === undefined ? [input.bookmarkId] : input.bookmarkIds;
  if (!Array.isArray(rawIds) || !rawIds.length || rawIds.length > MAX_BATCH || (action === "rename" && rawIds.length !== 1)) {
    throw new Error(`修改只接受单个书签，移动或删除可选 1 至 ${MAX_BATCH} 个书签`);
  }
  change.bookmarkIds = rawIds.map(id => text(id, "书签 ID"));
  if (new Set(change.bookmarkIds).size !== change.bookmarkIds.length) throw new Error("书签 ID 重复");
  change.items = change.bookmarkIds.map(id => {
    const entry = entries.get(id);
    if (!entry?.node.url || !entry.node.parentId || entry.managed) throw new Error("书签不存在或不可编辑");
    if (index.protectedBookmarkIds.has(id)) throw new Error("书签受白名单保护");
    if (entry.node.parentId === change.targetParentId) throw new Error("所选书签已在目标目录");
    const { title, url, parentId } = entry.node;
    return { id, title, url, parentId, path: entry.path };
  });
  if (action === "rename") {
    const original = change.items[0];
    change.newTitle = input.title === undefined || input.title === original.title ? original.title : text(input.title, "名称", 256);
    change.newUrl = input.url === undefined || input.url === original.url ? original.url : webUrl(input.url);
    if (change.newTitle === original.title && change.newUrl === original.url) throw new Error("标题和网址均未变化");
  }
  return change;
}

async function readLockedQueue(): Promise<McpProposal[]> {
  const records = await new Promise<McpProposal[]>((resolve, reject) => {
    chrome.storage.local.get(MCP_PROPOSALS_STORAGE_KEY, result => {
      const stored = result?.[MCP_PROPOSALS_STORAGE_KEY] ?? [];
      if (chrome.runtime.lastError || !Array.isArray(stored)) return reject(new Error("无法读取提案记录"));
      resolve(stored);
    });
  });
  const now = Date.now();
  const normalized = records.map((proposal): McpProposal => {
    if (proposal.status === "pending" && now - proposal.createdAt >= MAX_AGE) {
      return { ...proposal, status: "expired", updatedAt: proposal.createdAt + MAX_AGE };
    }
    if (proposal.status === "applying" && (globalThis.navigator?.locks || now - proposal.updatedAt >= INTERRUPTED_WITHOUT_LOCK_AFTER)) {
      return { ...proposal, status: "failed", updatedAt: now, error: "上次执行中断，可能已有部分更改。请核对书签和备份，勿重复提交。" };
    }
    return proposal;
  });
  if (normalized.some((proposal, index) => proposal !== records[index])) await saveQueue(normalized);
  return normalized;
}

export async function getMcpProposals(includeCompleted = true) {
  const records = await withStorageMutation(MCP_PROPOSALS_STORAGE_KEY, readLockedQueue);
  return includeCompleted ? records : records.filter(item => item.status === "pending");
}

function saveQueue(records: McpProposal[]) {
  return setStorageValue(MCP_PROPOSALS_STORAGE_KEY, records);
}

function submit(input: Input, source: McpProposal["source"]) {
  return withStorageMutation(MCP_PROPOSALS_STORAGE_KEY, async () => {
    const records = await readLockedQueue();
    const change = await capture(input);
    const now = Date.now();
    const proposal: McpProposal = { ...change, id: crypto.randomUUID(), source, status: "pending", createdAt: now, updatedAt: now };
    const active = records.filter(item => ["pending", "applying"].includes(item.status));
    if (active.length >= MAX_PROPOSALS) throw new Error("提案队列已满，请先审核现有提案");
    const history = records.filter(item => !active.includes(item) && now - item.updatedAt < MAX_AGE);
    await saveQueue([proposal, ...active, ...history.slice(0, MAX_PROPOSALS - active.length - 1)]);
    return proposal;
  });
}

export function createWorkspaceProposal(input: Input) {
  return submit(input, "workspace");
}

function pending(records: McpProposal[], id: string) {
  const proposal = records.find(item => item.id === id);
  if (!proposal || proposal.status !== "pending") throw new Error("提案不存在、已处理或已过期");
  return proposal;
}

export function cancelMcpProposal(id: string, fromAssistant = false) {
  return withStorageMutation(MCP_PROPOSALS_STORAGE_KEY, async () => {
    const records = await readLockedQueue();
    const proposal = pending(records, id);
    if (fromAssistant && proposal.source !== "mcp") throw new Error("助手只能撤回 MCP 提案");
    proposal.status = "rejected";
    proposal.updatedAt = Date.now();
    await saveQueue(records);
    return proposal;
  });
}

async function recheck(proposal: McpProposal, items: Snapshot[]) {
  if (Date.now() - proposal.createdAt >= MAX_AGE) throw new Error("提案已过期");
  const current = await capture({
    action: proposal.action, bookmarkIds: items.map(item => item.id), title: proposal.newTitle,
    url: proposal.newUrl, parentId: proposal.targetParentId, targetParentId: proposal.targetParentId,
  });
  const identity = (item: Snapshot) => [item.id, item.title, item.url, item.parentId, item.path];
  if (JSON.stringify(current.items.map(identity)) !== JSON.stringify(items.map(identity)) ||
      JSON.stringify(current.targetPath) !== JSON.stringify(proposal.targetPath)) {
    throw new Error("书签或目录已变化，请重新提交提案");
  }
}

async function executeItem(proposal: McpProposal, item: Snapshot) {
  await recheck(proposal, [item]);
  switch (proposal.action) {
    case "create": return createBookmarkInFolder(item.parentId, item.title, item.url!);
    case "create-folder": return createFolderInFolder(item.parentId, item.title);
    case "rename": return updateBookmark(item.id!, proposal.newTitle!, proposal.newUrl!, false, item);
    case "move": return moveBookmark(item.id!, proposal.targetParentId!);
    case "delete": return removeBookmark(item.id!, item.url);
  }
}

export function applyMcpProposal(id: string, sensitiveConfirmed = false) {
  return withStorageMutation(MCP_PROPOSALS_STORAGE_KEY, async () => {
    const records = await readLockedQueue();
    const proposal = pending(records, id);
    const changesUrl = proposal.action === "rename" && proposal.items[0].url !== proposal.newUrl;
    if ((proposal.action === "delete" || changesUrl) && sensitiveConfirmed !== true) throw new Error("此操作需要再次确认");
    await recheck(proposal, proposal.items);
    const backup = await createProposalBackup().catch(() => { throw new Error("无法保存备份，未更改书签。请检查本机存储空间后重试。"); });
    proposal.backupId = backup.id;
    proposal.status = "applying";
    proposal.updatedAt = Date.now();
    await saveQueue(records);
    const failures: NonNullable<McpProposal["failures"]> = [];
    for (const item of proposal.items) {
      try {
        await executeItem(proposal, item);
      } catch (error) {
        failures.push({ id: item.id ?? item.parentId, message: error instanceof Error ? error.message : "执行失败" });
      }
    }
    proposal.failures = failures;
    proposal.succeededCount = proposal.items.length - failures.length;
    proposal.status = failures.length === 0 ? "applied" : proposal.succeededCount ? "partial" : "failed";
    proposal.updatedAt = Date.now();
    if (failures.length) proposal.error = `${failures.length} 项未能执行，请核对失败原因和备份`;
    await saveQueue(records).catch(() => { throw new Error("执行结果写入失败，请先核对书签和备份，勿重复提交"); });
    return proposal;
  });
}

function page(items: unknown[], { limit = 50, offset = 0 }: Input) {
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("limit 必须为 1 至 100 的整数");
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > 1_000_000) throw new Error("offset 超出范围");
  const results: unknown[] = [];
  let bytes = 0;
  for (const item of items.slice(offset, offset + limit)) {
    bytes += encoder.encode(JSON.stringify(item)).length;
    if (bytes > MAX_PAGE_BYTES) {
      if (!results.length) throw new Error("单项数据过大，请在工作台查看");
      break;
    }
    results.push(item);
  }
  const next = offset + results.length;
  return { items: results, total: items.length, offset, limit, nextOffset: next < items.length ? next : null };
}

function project({ node, path }: Entry) {
  return { id: node.id, parentId: node.parentId, title: node.title, url: publicUrl(node.url), path };
}

function proposalReceipt({ id, action, status, createdAt, updatedAt, items, succeededCount }: McpProposal) {
  return { id, action, status, createdAt, updatedAt, count: items.length, succeededCount };
}

export async function handleMcpRequest(method: string, input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("请求参数必须为对象");
  const request = input as Input;
  switch (method) {
    case "mcp.bookmarks.status": {
      const pendingProposals = (await getMcpProposals(false)).filter(item => item.source === "mcp").length;
      return { connected: true, protocolVersion: 1, pendingProposals };
    }
    case "mcp.bookmarks.list": {
      const { kind = "bookmark", query = "" } = request;
      if (kind !== "bookmark" && kind !== "folder") throw new Error("未知书签类型");
      if (typeof query !== "string" || query.length > 200) throw new Error("搜索词最长为 200 字符");
      const parent = request.parentId === undefined ? null : text(request.parentId, "parentId");
      const keyword = query.trim().toLocaleLowerCase();
      const entries = catalog(await getBookmarkTree());
      const matches = [...entries.values()].filter(({ node }) => isBookmarkFolder(node) === (kind === "folder") &&
        (!parent || node.parentId === parent)).map(project).filter(item => !keyword ||
        [item.title, item.url, ...item.path].join("\n").toLocaleLowerCase().includes(keyword));
      return page(matches, request);
    }
    case "mcp.bookmarks.get": {
      const id = text(request.bookmarkId, "bookmarkId");
      const entry = catalog(await getBookmarkTree()).get(id);
      if (!entry) throw new Error("未找到书签");
      return project(entry);
    }
    case "mcp.bookmarks.propose": {
      if (request.action === "delete" && request.confirmDelete !== true) throw new Error("删除提案需明确设置 confirmDelete");
      return proposalReceipt(await submit(request, "mcp"));
    }
    case "mcp.bookmarks.proposals.list": {
      if (request.status !== undefined && request.status !== "pending" && request.status !== "all") throw new Error("提案状态参数无效");
      const records = await getMcpProposals(request.status === "all");
      return page(records.filter(item => item.source === "mcp").map(proposalReceipt), request);
    }
    case "mcp.bookmarks.proposals.cancel": return proposalReceipt(await cancelMcpProposal(text(request.proposalId, "proposalId"), true));
    default: throw new Error("MCP 方法不可用");
  }
}
