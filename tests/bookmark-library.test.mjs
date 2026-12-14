import test from "node:test";
import assert from "node:assert/strict";
import { loadService } from "./load-service.mjs";

const { indexLibrary, findLibraryEntries, getWebsite } = await loadService("src/app/services/bookmarkLibrary.ts");

function createLibrary() {
  const bookmark = (id, parentId, title, dateAdded) => ({ id, parentId, title, url: `https://${id}.test/`, dateAdded });
  const tree = [{ id: "0", children: [{ id: "root", title: "书签栏", children: [
    bookmark("docs", "root", "资料 10", 10),
    { id: "dev", title: "前端", children: [bookmark("tools", "dev", "资料 2", 25)] },
    { id: "managed", title: "组织共享", unmodifiable: "managed", children: [bookmark("alpha", "managed", "资料 9", 30)] },
  ] }] }];
  return indexLibrary(tree, { reasonById: new Map([["docs", "受白名单保护"]]) });
}

test("catalog preserves bookmark order while sorting, filtering, and searching nested directories", () => {
  const library = createLibrary();
  const folder = library.folders.get("root");
  const result = settings => findLibraryEntries(library, folder, { query: "", filter: "all", sort: "latest", recent: false, ...settings }).map(entry => entry.id);
  assert.deepEqual(result({}), ["alpha", "tools", "docs"]);
  assert.deepEqual(result({ sort: "title" }), ["tools", "alpha", "docs"]);
  assert.deepEqual(result({ sort: "site" }), ["alpha", "docs", "tools"]);
  assert.deepEqual(result({ filter: "direct" }), ["docs"]);
  assert.deepEqual(result({ filter: "protected" }), ["alpha", "docs"]);
  assert.deepEqual(result({ filter: "editable" }), ["tools"]);
  assert.deepEqual(result({ query: " 前端   ToOLs " }), ["tools"]);
  assert.deepEqual(result({ sort: "browser" }), ["docs", "tools", "alpha"]);
});

test("the recent view filters only its 100 newest bookmarks and does not modify the full library", () => {
  const entries = Array.from({ length: 250 }, (_, dateAdded) => ({ id: String(dateAdded), dateAdded, title: `item#${dateAdded}#` }));
  const options = { query: "", filter: "all", sort: "oldest", recent: true };
  const matches = findLibraryEntries({ entries }, undefined, options);
  assert.equal(matches.length, 100);
  assert.equal(matches[0].dateAdded, 150);
  assert.equal(entries[0].dateAdded, 0);
  assert.equal(findLibraryEntries({ entries }, undefined, { ...options, query: "item#10#" }).length, 0);
});

test("the library only links to HTTP(S) pages without embedded credentials", () => {
  assert.equal(getWebsite("https://example.test/path?query=1#section").href, "https://example.test/path?query=1#section");
  for (const value of ["javascript:alert(1)", "file:///test.html", "https://name@example.test/", "chrome://history", "broken"]) {
    assert.equal(getWebsite(value), null);
  }
});
