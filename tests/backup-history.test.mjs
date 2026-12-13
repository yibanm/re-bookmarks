import test from "node:test";
import assert from "node:assert/strict";
import { setupBrowser } from "./browser-mock.mjs";
import { loadService } from "./load-service.mjs";

const backups = await loadService("src/app/services/backups.ts", "backup-tab");
const review = await loadService("src/app/services/mcpProposals.ts", "review-tab");
const historyKey = "remarks.backupHistory";

function shareLocks(context) {
  if (navigator.locks?.request) return;
  const queues = new Map();
  Object.defineProperty(navigator, "locks", { configurable: true, value: {
    request(name, callback) {
      const queued = (queues.get(name) ?? Promise.resolve()).then(callback);
      queues.set(name, queued.catch(() => undefined));
      return queued;
    },
  } });
  context.after(() => { delete navigator.locks; });
}

test("在另一个页面删除旧备份时批准提案，执行前备份仍可恢复", async (context) => {
  shareLocks(context);
  const { find } = setupBrowser();
  const old = await backups.createManualBackup();
  const proposal = await review.createWorkspaceProposal({ action: "delete", bookmarkId: "a" });
  const read = chrome.storage.local.get;
  const snapshot = Promise.withResolvers();
  chrome.storage.local.get = (key, callback) => {
    if (key !== historyKey) return read(key, callback);
    chrome.storage.local.get = read;
    read(key, result => snapshot.resolve(() => callback(result)));
  };
  const deletion = backups.deleteBackup(old.id);
  const finishRead = await snapshot.promise;
  const approval = review.applyMcpProposal(proposal.id, true);
  await new Promise(setImmediate);
  finishRead();
  const [result] = await Promise.all([approval, deletion]);
  assert.equal(result.status, "applied");
  assert.equal(find("a"), undefined);
  assert.deepEqual((await backups.getBackupHistory()).map(item => item.id), [result.backupId]);
  assert.equal((await backups.restoreBackup(result.backupId)).recreatedCount, 1);
});

test("同一毫秒建立的两个保护点彼此独立", async (context) => {
  setupBrowser();
  context.mock.method(Date, "now", () => 1700000000000);
  const [first, second] = await Promise.all([backups.createProposalBackup(), backups.createProposalBackup()]);
  assert.notEqual(first.id, second.id);
  await backups.deleteBackup(first.id);
  assert.deepEqual((await backups.getBackupHistory()).map(item => item.id), [second.id]);
});

for (const key of [historyKey, "remarks.lastBackup"]) {
  test(`读取 ${key} 失败时，保留旧备份及待审核提案且不删除书签`, async () => {
    const { find, values } = setupBrowser();
    const old = await backups.createManualBackup();
    if (key !== historyKey) {
      values[key] = old;
      delete values[historyKey];
    }
    const proposal = await review.createWorkspaceProposal({ action: "delete", bookmarkId: "a" });
    const read = chrome.storage.local.get;
    chrome.storage.local.get = (requestedKey, callback) => {
      if (requestedKey !== key) return read(requestedKey, callback);
      chrome.runtime.lastError = { message: "模拟本地存储读取失败" };
      callback({});
      chrome.runtime.lastError = undefined;
    };
    await assert.rejects(review.applyMcpProposal(proposal.id, true), /备份/);
    assert.ok(find("a"));
    assert.equal((await review.getMcpProposals())[0].status, "pending");
    chrome.storage.local.get = read;
    assert.deepEqual((await backups.getBackupHistory()).map(item => item.id), [old.id]);
  });
}
