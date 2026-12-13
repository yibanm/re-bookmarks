import assert from "node:assert/strict";
import test from "node:test";
import { setupBrowser } from "./browser-mock.mjs";
import { loadService } from "./load-service.mjs";

const proposals = await loadService("src/app/services/mcpProposals.ts");
const bookmarks = await loadService("src/app/services/bookmarks.ts");

function setupEdit() {
  const { values, find } = setupBrowser();
  const writes = [];
  const update = chrome.bookmarks.update;
  chrome.bookmarks.update = (id, changes, done) => {
    writes.push({ id, changes });
    update(id, changes, done);
  };
  return { writes, values, bookmark: find("a") };
}

function changeDuringFinalWhitelistRead(values, change) {
  const read = chrome.storage.local.get;
  let checks = 0;
  chrome.storage.local.get = (key, done) => {
    if (key === "remarks.bookmarkWhitelist" && values["remarks.backupHistory"] && ++checks === 2) change();
    read(key, done);
  };
}

for (const source of ["workspace", "mcp"]) {
  const submit = fields => {
    const input = { action: "rename", bookmarkId: "a", ...fields };
    return source === "workspace"
      ? proposals.createWorkspaceProposal(input)
      : proposals.handleMcpRequest("mcp.bookmarks.propose", input);
  };

  test(`${source} title approval preserves another page's URL edit during the final whitelist check`, async () => {
    const { writes, values, bookmark } = setupEdit();
    const proposal = await submit({ title: "新标题" });
    const otherUrl = "https://other.test/new?ref=external#anchor";
    changeDuringFinalWhitelistRead(values, () => { bookmark.url = otherUrl; });

    const result = await proposals.applyMcpProposal(proposal.id);
    assert.equal(bookmark.url, otherUrl);
    assert.equal(bookmark.title, "中文资料");
    assert.deepEqual(writes, []);
    assert.equal(result.status, "failed");
    assert.equal(result.succeededCount, 0);
    assert.match(result.failures[0].message, /已变化/);
    assert.equal(result.backupId, values["remarks.backupHistory"][0].id);
  });

  test(`${source} URL approval stops when another page changes the title`, async () => {
    const { writes, values, bookmark } = setupEdit();
    const proposal = await submit({ url: "https://new.test/" });
    changeDuringFinalWhitelistRead(values, () => { bookmark.title = "另一页的标题"; });

    const result = await proposals.applyMcpProposal(proposal.id, true);
    assert.equal(bookmark.title, "另一页的标题");
    assert.equal(bookmark.url, "https://a.test/");
    assert.equal(result.status, "failed");
    assert.deepEqual(writes, []);
  });

  test(`${source} forwards only the fields changed by the approved edit`, async () => {
    const { writes, bookmark } = setupEdit();
    const titleOnly = await submit({ title: "新标题" });
    await proposals.applyMcpProposal(titleOnly.id);
    const urlOnly = await submit({ title: bookmark.title, url: "https://new.test/" });
    await proposals.applyMcpProposal(urlOnly.id, true);
    const both = await submit({ title: "再次修改", url: "https://both.test/" });
    await proposals.applyMcpProposal(both.id, true);

    assert.deepEqual(writes, [
      { id: "a", changes: { title: "新标题" } },
      { id: "a", changes: { url: "https://new.test/" } },
      { id: "a", changes: { title: "再次修改", url: "https://both.test/" } },
    ]);
  });
}

test("ordinary edits and protected backup restores keep their existing update contract", async () => {
  const { writes, values } = setupEdit();
  await bookmarks.updateBookmark("a", "手动编辑", "https://manual.test/");
  values["remarks.bookmarkWhitelist"] = [{ type: "bookmark", id: "a" }];
  await assert.rejects(bookmarks.updateBookmark("a", "受保护", "https://protected.test/"), /白名单/);
  await bookmarks.updateBookmark("a", "备份标题", "https://restored.test/", true);
  assert.deepEqual(writes, [
    { id: "a", changes: { title: "手动编辑", url: "https://manual.test/" } },
    { id: "a", changes: { title: "备份标题", url: "https://restored.test/" } },
  ]);
});
