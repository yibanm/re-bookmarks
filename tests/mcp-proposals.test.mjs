import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadService } from "./load-service.mjs";
import { setupBrowser } from "./browser-mock.mjs";

const servicePath = fileURLToPath(new URL("../src/app/services/mcpProposals.ts", import.meta.url));

test("MCP reads strip query and fragment data from bookmark URLs", async () => {
  setupBrowser({ tree: [{ id: "0", title: "", children: [{ id: "root", parentId: "0", title: "书签栏", children: [
    { id: "private", parentId: "root", title: "资料", url: "https://example.test/path?token=secret#private", index: 0 },
  ] }] }] });
  const service = await loadService(servicePath, "mcp-list-redaction");

  const result = await service.handleMcpRequest("mcp.bookmarks.list", { limit: 10 });

  assert.equal(result.items[0].url, "https://example.test/path");
  assert.equal(JSON.stringify(result).includes("secret"), false);
  assert.equal(JSON.stringify(result).includes("#private"), false);
  assert.equal((await service.handleMcpRequest("mcp.bookmarks.list", { query: "secret" })).total, 0);
});

test("proposed deletion remains unapplied until the local review flow approves it", async () => {
  const { find } = setupBrowser();
  const service = await loadService(servicePath, "mcp-proposal-review");

  await assert.rejects(service.handleMcpRequest("mcp.bookmarks.propose", {
    action: "delete", bookmarkId: "a", confirmDelete: false,
  }), /confirmDelete/);

  const proposal = await service.handleMcpRequest("mcp.bookmarks.propose", {
    action: "delete",
    confirmDelete: true,
    bookmarkIds: ["a"],
  });

  assert.ok(proposal.id);
  assert.equal(find("a")?.title, "中文资料");
  const pending = await service.getMcpProposals();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].status, "pending");
});

test("approved bookmark deletion creates a backup before applying", async () => {
  const { find, values } = setupBrowser();
  const service = await loadService(servicePath, "mcp-proposal-approve");
  const proposal = await service.handleMcpRequest("mcp.bookmarks.propose", {
    action: "delete",
    confirmDelete: true,
    bookmarkIds: ["a"],
  });

  await assert.rejects(service.applyMcpProposal(proposal.id), /再次确认/);
  assert.ok(find("a"));
  await service.applyMcpProposal(proposal.id, true);

  assert.equal(find("a"), undefined);
  assert.ok((await service.getMcpProposals()).find((item) => item.id === proposal.id)?.status === "applied");
  assert.equal(values["remarks.backupHistory"][0].bookmarkCount, 2);
});

test("an unavailable backup blocks approved writes without deleting bookmarks", async () => {
  const { find } = setupBrowser({ failStorageKey: "remarks.backupHistory" });
  const service = await loadService(servicePath, "mcp-proposal-backup-failure");
  const proposal = await service.handleMcpRequest("mcp.bookmarks.propose", {
    action: "delete",
    confirmDelete: true,
    bookmarkIds: ["a"],
  });

  await assert.rejects(service.applyMcpProposal(proposal.id, true), /备份|backup/i);

  assert.equal(find("a")?.title, "中文资料");
  assert.equal((await service.getMcpProposals()).find((item) => item.id === proposal.id)?.status, "pending");
});

test("folder discovery and concurrent proposals allow a single application per ID", async () => {
  const { find } = setupBrowser();
  const service = await loadService(servicePath, "create");
  const folders = await service.handleMcpRequest("mcp.bookmarks.list", { kind: "folder" });
  assert.ok(folders.items.some(item => item.id === "target"));
  assert.ok(folders.items.some(item => item.id === "root"));
  const [bookmark, folder] = await Promise.all([
    service.handleMcpRequest("mcp.bookmarks.propose", { action: "create", title: "新建", parentId: "target", url: "https://test.example/?user=x#secret" }),
    service.createWorkspaceProposal({ action: "create-folder", title: "项目", parentId: "target" }),
  ]);
  assert.equal((await service.getMcpProposals(false)).length, 2);
  assert.equal(find("target").children.length, 0);
  assert.ok(!JSON.stringify(bookmark).includes("user="));
  const result = await Promise.allSettled([service.applyMcpProposal(bookmark.id), service.applyMcpProposal(bookmark.id)]);
  assert.equal(result.filter(item => item.status === "fulfilled").length, 1);
  await assert.rejects(service.handleMcpRequest("mcp.bookmarks.proposals.cancel", { proposalId: folder.id }));
  await service.applyMcpProposal(folder.id);
  assert.deepEqual(find("target").children.map(node => node.title), ["新建", "项目"]);
});

test("proposals refuse protected bookmarks", async () => {
  setupBrowser();
  await globalThis.chrome.storage.local.set({ "remarks.bookmarkWhitelist": [{ type: "bookmark", id: "a" }] });
  const service = await loadService(servicePath, "mcp-proposal-protected");

  await assert.rejects(service.handleMcpRequest("mcp.bookmarks.propose", {
    action: "delete",
    confirmDelete: true,
    bookmarkIds: ["a"],
  }), /保护|白名单/);
});

test("MCP writes reject unsupported URL schemes", async () => {
  setupBrowser();
  const service = await loadService(servicePath, "mcp-proposal-invalid-url");

  await assert.rejects(service.handleMcpRequest("mcp.bookmarks.propose", {
    action: "create", title: "过长地址", parentId: "target", url: "https://example.test/" + "中".repeat(250),
  }), /2048/);

  await assert.rejects(service.handleMcpRequest("mcp.bookmarks.propose", {
    action: "create",
    parentId: "target",
    title: "Bad link",
    url: "javascript:alert(1)",
  }), /HTTP|HTTPS/i);
});

test("editing only the URL of an untitled bookmark preserves the empty title and requires reconfirmation", async () => {
  const { find, values } = setupBrowser();
  find("a").title = "";
  const service = await loadService(servicePath, "untitled-url-change");
  const url = "https://changed.test/path?q=private#section";
  const receipt = await service.handleMcpRequest("mcp.bookmarks.propose", { action: "rename", bookmarkId: "a", url });
  await assert.rejects(service.applyMcpProposal(receipt.id), /再次确认/);
  assert.equal(find("a").url, "https://a.test/");
  assert.equal(values["remarks.backupHistory"], undefined);

  const result = await service.applyMcpProposal(receipt.id, true);
  assert.equal(result.status, "applied");
  assert.equal(find("a").title, "");
  assert.equal(find("a").url, url);
  assert.equal((await service.handleMcpRequest("mcp.bookmarks.get", { bookmarkId: "a" })).url, "https://changed.test/path");
});

test("renaming a bookmark keeps the original URL including private parameters", async () => {
  const { find } = setupBrowser();
  const url = "https://a.test/private?ref=original#hidden";
  find("a").url = url;
  const service = await loadService(servicePath, "rename-retains-url");
  const proposal = await service.handleMcpRequest("mcp.bookmarks.propose", { action: "rename", bookmarkId: "a", title: "新标题" });
  await service.applyMcpProposal(proposal.id);
  assert.equal(find("a").url, url);
  assert.equal(find("a").title, "新标题");
  const history = await service.handleMcpRequest("mcp.bookmarks.proposals.list", { status: "all" });
  assert.deepEqual(Object.keys(history.items[0]).sort(), ["action", "count", "createdAt", "id", "status", "succeededCount", "updatedAt"]);
  assert.equal(history.items[0].succeededCount, 1);
});

test("approval stops if the bookmark, destination path or protection changed after submission", async () => {
  const { find, values, moves } = setupBrowser();
  const service = await loadService(servicePath, "recheck-before-backup");
  const proposal = await service.createWorkspaceProposal({ action: "move", bookmarkIds: ["a", "b"], targetParentId: "target" });
  find("a").url += "?changed=1";
  await assert.rejects(service.applyMcpProposal(proposal.id), /已变化/);
  find("a").url = "https://a.test/";
  find("target").title = "新目录名";
  await assert.rejects(service.applyMcpProposal(proposal.id), /已变化/);
  find("target").title = "工具";
  values["remarks.bookmarkWhitelist"] = [{ type: "folder", id: "target" }];
  await assert.rejects(service.applyMcpProposal(proposal.id), /白名单/);
  values["remarks.bookmarkWhitelist"] = [{ type: "folder", id: "source" }];
  await assert.rejects(service.applyMcpProposal(proposal.id), /白名单/);
  values["remarks.bookmarkWhitelist"] = [];
  find("dev").unmodifiable = "managed";
  await assert.rejects(service.applyMcpProposal(proposal.id), /不可写/);
  assert.deepEqual(moves, []);
  assert.equal(values["remarks.backupHistory"], undefined);
});

test("a failed move records its ID and leaves successful items moved with a single backup", async () => {
  const { values, find, moves } = setupBrowser({ failMoveId: "a" });
  const service = await loadService(servicePath, "partial-move");
  const proposal = await service.handleMcpRequest("mcp.bookmarks.propose", { action: "move", bookmarkIds: ["a", "b"], targetParentId: "target" });
  const result = await service.applyMcpProposal(proposal.id);
  assert.equal(result.status, "partial");
  assert.equal(result.succeededCount, 1);
  assert.deepEqual(result.failures.map(item => item.id), ["a"]);
  assert.equal(find("a").parentId, "source");
  assert.deepEqual(moves, ["b"]);
  assert.equal(values["remarks.backupHistory"].length, 1);
  assert.equal(values["remarks.backupHistory"][0].kind, "pre-proposal");
  assert.equal(result.backupId, values["remarks.backupHistory"][0].id);
  await assert.rejects(service.applyMcpProposal(proposal.id), /已处理/);
});

test("MCP can cancel its pending proposals but cannot approve, list or cancel workspace changes", async () => {
  const { find, values } = setupBrowser();
  const service = await loadService(servicePath, "source-isolation");
  const workspace = await service.createWorkspaceProposal({ action: "delete", bookmarkId: "b" });
  const proposed = await service.handleMcpRequest("mcp.bookmarks.propose", { action: "delete", bookmarkId: "a", confirmDelete: true });
  const pending = await service.handleMcpRequest("mcp.bookmarks.proposals.list", {});
  assert.deepEqual(pending.items.map(item => item.id), [proposed.id]);
  assert.equal((await service.handleMcpRequest("mcp.bookmarks.status", {})).pendingProposals, 1);
  for (const method of ["approve", "apply", "execute"]) {
    await assert.rejects(service.handleMcpRequest(`mcp.bookmarks.proposals.${method}`, { proposalId: proposed.id }), /不可用/);
  }
  await assert.rejects(service.handleMcpRequest("mcp.bookmarks.proposals.cancel", { proposalId: workspace.id }), /只能撤回/);
  const rejected = await service.handleMcpRequest("mcp.bookmarks.proposals.cancel", { proposalId: proposed.id });
  assert.equal(rejected.status, "rejected");
  assert.equal((await service.handleMcpRequest("mcp.bookmarks.status", {})).pendingProposals, 0);
  await assert.rejects(service.applyMcpProposal(proposed.id, true), /已处理/);
  assert.ok(find("a") && find("b"));
  assert.equal(values["remarks.backupHistory"], undefined);
});

test("pagination and batch inputs reject invalid bounds and ambiguous targets", async () => {
  setupBrowser();
  const service = await loadService(servicePath, "validate-pagination");
  const first = await service.handleMcpRequest("mcp.bookmarks.list", { parentId: "source", limit: 1 });
  const second = await service.handleMcpRequest("mcp.bookmarks.list", { parentId: "source", offset: first.nextOffset, limit: 1 });
  assert.equal(first.total, 2);
  assert.equal(first.items[0].id, "a");
  assert.equal(second.items[0].id, "b");
  assert.equal(second.nextOffset, null);
  for (const invalid of [{ limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: 0.5 }]) {
    await assert.rejects(service.handleMcpRequest("mcp.bookmarks.list", invalid), /limit|offset/);
  }
  for (const bookmarkIds of [[], ["a", "a"], Array(21).fill("a")]) {
    await assert.rejects(service.handleMcpRequest("mcp.bookmarks.propose", { action: "delete", bookmarkIds, confirmDelete: true }), /重复|20/);
  }
  await assert.rejects(service.handleMcpRequest("mcp.bookmarks.propose", { action: "delete", bookmarkId: "a", bookmarkIds: ["b"], confirmDelete: true }));
  await assert.rejects(service.handleMcpRequest("mcp.bookmarks.proposals.list", { status: "invalid" }));
  assert.equal((await service.getMcpProposals()).length, 0);
});

test("expired and interrupted proposals leave the queue without replaying writes or losing their backup reference", async () => {
  const { values, find } = setupBrowser();
  const service = await loadService(servicePath, "recover-queue");
  const first = await service.createWorkspaceProposal({ action: "delete", bookmarkId: "a" });
  const second = await service.createWorkspaceProposal({ action: "delete", bookmarkId: "b" });
  const then = Date.now() - 31 * 24 * 60 * 60 * 1000;
  values[service.MCP_PROPOSALS_STORAGE_KEY] = [
    { ...first, createdAt: then },
    { ...second, updatedAt: then, status: "applying", backupId: "existing-backup" },
  ];

  const [expired, interrupted] = await service.getMcpProposals();
  assert.equal(expired.status, "expired");
  assert.equal(interrupted.status, "failed");
  assert.equal(interrupted.backupId, "existing-backup");
  assert.match(interrupted.error, /中断.*备份/);
  assert.equal(interrupted.succeededCount, undefined);
  assert.equal(values[service.MCP_PROPOSALS_STORAGE_KEY][1].status, "failed");
  await assert.rejects(service.applyMcpProposal(first.id, true), /过期/);
  await assert.rejects(service.applyMcpProposal(second.id, true), /已处理/);
  assert.ok(find("a") && find("b"));
  assert.equal(values["remarks.backupHistory"], undefined);
});

test("a refresh during an active write waits for the outcome instead of marking it interrupted", async () => {
  const { moves } = setupBrowser();
  const service = await loadService(servicePath, "refresh-during-approval");
  const proposal = await service.createWorkspaceProposal({ action: "move", bookmarkId: "a", targetParentId: "target" });
  const move = globalThis.chrome.bookmarks.move;
  let refresh;
  globalThis.chrome.bookmarks.move = (...args) => {
    refresh = service.getMcpProposals();
    move(...args);
  };

  await service.applyMcpProposal(proposal.id);
  assert.equal((await refresh)[0].status, "applied");
  assert.deepEqual(moves, ["a"]);
});
