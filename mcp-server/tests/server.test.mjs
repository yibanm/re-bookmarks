import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { BridgeError } from "../src/protocol.mjs";
import { createMcpServer, sanitizeUrl } from "../src/server.mjs";

test("MCP server exposes read tools and proposal-only write surface through MCP protocol", async () => {
  const calls = [];
  const receipt = { id: "p1", action: "delete", status: "pending", createdAt: 123, updatedAt: 123, count: 1 };
  const bridge = {
    async request(method, payload) {
      calls.push({ method, payload });
      if (method === "mcp.bookmarks.status") return { connected: true, protocolVersion: 1, pendingProposals: 0 };
      if (method === "mcp.bookmarks.list") return {
        items: [{ id: "b1", title: "Example", url: "https://fixture@example.test/path?q=private#note" }],
        total: 1,
        offset: payload.offset,
        limit: payload.limit,
        nextOffset: null,
      };
      if (method === "mcp.bookmarks.get") return { id: "b1", title: "Example", url: "https://example.test/path?q=private#note" };
      if (method === "mcp.bookmarks.propose") return { ...receipt, action: payload.action, newUrl: "https://example.test/private" };
      if (method === "mcp.bookmarks.proposals.list") return { items: [{ ...receipt, items: [{ title: "Private" }] }] };
      if (method === "mcp.bookmarks.proposals.cancel") return { ...receipt, id: payload.proposalId, status: "rejected", backupId: "private" };
      throw new Error(`unexpected method ${method}`);
    },
  };
  const client = await connectTestClient(createMcpServer(bridge));
  try {
    const tools = await client.request("tools/list", {});
    assert.deepEqual(tools.tools.map((tool) => tool.name), [
      "remarks_status",
      "remarks_list_bookmarks",
      "remarks_get_bookmark",
      "remarks_propose_bookmark_change",
      "remarks_list_proposals",
      "remarks_cancel_proposal",
    ]);
    assert.equal(tools.tools.some((tool) => /approve|apply/i.test(tool.name)), false);

    const list = await client.callTool("remarks_list_bookmarks", { limit: 10 });
    assert.match(list.content[0].text, /https:\/\/example\.test\/path/);
    assert.doesNotMatch(list.content[0].text, /private|note|secret/);

    const alwaysSanitized = await client.callTool("remarks_get_bookmark", { bookmarkId: "b1" });
    assert.equal(alwaysSanitized.structuredContent.url, "https://example.test/path");
    assert.equal((await client.callTool("remarks_list_bookmarks", { limit: 101 })).isError, true);
    assert.equal((await client.callTool("remarks_get_bookmark", { bookmarkId: "b1", includeFullUrl: true })).isError, true);
    await client.callTool("remarks_list_bookmarks", { kind: "folder", limit: 3, offset: 4 });
    assert.deepEqual(calls.at(-1).payload, { kind: "folder", limit: 3, offset: 4 });

    const deleteWithoutConfirmation = await client.callTool("remarks_propose_bookmark_change", {
      action: "delete",
      bookmarkId: "b1",
    });
    assert.equal(deleteWithoutConfirmation.isError, true);
    assert.equal(calls.some((call) => call.method === "mcp.bookmarks.propose"), false);

    const proposal = await client.callTool("remarks_propose_bookmark_change", {
      action: "delete",
      bookmarkId: "b1",
      confirmDelete: true,
    });
    assert.deepEqual(proposal.structuredContent, receipt);
    assert.deepEqual(calls.at(-1), {
      method: "mcp.bookmarks.propose",
      payload: { action: "delete", bookmarkIds: ["b1"], confirmDelete: true },
    });

    for (const change of [
      { action: "create-folder", parentId: "1", title: "待审目录" },
      { action: "create", parentId: "1", title: "待审网页", url: "https://example.test/?id=42" },
      { action: "move", bookmarkIds: ["1", "2"], targetParentId: "3" },
    ]) {
      const result = await client.callTool("remarks_propose_bookmark_change", change);
      assert.equal(result.structuredContent.status, "pending");
      assert.deepEqual(calls.at(-1).payload, change);
    }

    const listedProposals = await client.callTool("remarks_list_proposals", {});
    assert.deepEqual(listedProposals.structuredContent, { items: [receipt] });
    const cancelled = await client.callTool("remarks_cancel_proposal", { proposalId: "p1" });
    assert.deepEqual(cancelled.structuredContent, { ...receipt, status: "rejected" });
    assert.equal(calls.at(-1).method, "mcp.bookmarks.proposals.cancel");
  } finally {
    await client.close();
  }
});

test("URL output defaults to HTTP(S) origin/path only and removes URL credentials", () => {
  assert.equal(sanitizeUrl("https://fixture@example.test/a?q=private#section"), "https://example.test/a");
  assert.equal(sanitizeUrl("http://example.test/?search=private#fragment"), "http://example.test/");
  assert.equal(sanitizeUrl("javascript:alert(1)"), null);
  assert.equal(sanitizeUrl("file:///C:/private.txt"), null);
});

test("renaming requires a single unambiguous bookmarkId before forwarding", async () => {
  const calls = [];
  const client = await connectTestClient(createMcpServer({ async request(method, payload) {
    calls.push({ method, payload });
    return { id: "p1", action: "rename", status: "pending", createdAt: 123, updatedAt: 123, count: 1 };
  } }));
  try {
    const change = { action: "rename", title: "新标题", bookmarkId: "one" };
    for (const bookmarkIds of [["two"], ["one"]]) {
      const result = await client.callTool("remarks_propose_bookmark_change", { ...change, bookmarkIds });
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /INVALID_INPUT.*bookmarkId/);
    }
    assert.equal(calls.length, 0);
    const result = await client.callTool("remarks_propose_bookmark_change", change);
    assert.equal(result.structuredContent.status, "pending");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].payload.bookmarkId, "one");
  } finally {
    await client.close();
  }
});

test("the MCP display name preserves the existing server identifier", async () => {
  const client = await connectTestClient(createMcpServer({}));
  try {
    assert.equal(client.initialize.serverInfo.name, "remarks-bookmarks");
    assert.equal(client.initialize.serverInfo.title, "richkobe Bookmarks");
  } finally {
    await client.close();
  }
});

test("the URL limit includes percent-encoded characters for new bookmarks and URL edits", async () => {
  const calls = [];
  const client = await connectTestClient(createMcpServer({ async request(method, payload) {
    calls.push({ method, payload });
    return { id: "p1", action: payload.action, status: "pending", createdAt: 123, updatedAt: 123, count: 1 };
  } }));
  try {
    const url = `https://example.test/${"中".repeat(225)}ab`;
    assert.equal(new URL(url).href.length, 2048);
    for (const change of [{ action: "create", title: "示例", parentId: "1" }, { action: "rename", bookmarkId: "one" }]) {
      const tooLong = await client.callTool("remarks_propose_bookmark_change", { ...change, url: `${url}x` });
      assert.equal(tooLong.isError, true);
      const allowed = await client.callTool("remarks_propose_bookmark_change", { ...change, url });
      assert.equal(allowed.structuredContent.status, "pending");
    }
    assert.equal(calls.length, 2);
  } finally {
    await client.close();
  }
});

test("disconnected extension errors remain explicit in MCP tool results", async () => {
  const bridge = { async request() { throw new BridgeError("EXTENSION_DISCONNECTED", "Start Edge with the paired richkobe Bookmarks extension enabled."); } };
  const client = await connectTestClient(createMcpServer(bridge));
  try {
    const result = await client.callTool("remarks_status", {});
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /Start Edge.*richkobe Bookmarks extension enabled/i);
  } finally {
    await client.close();
  }
});

async function connectTestClient(server) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await clientTransport.start();
  let nextId = 1;
  const pending = new Map();
  clientTransport.onmessage = (message) => {
    if (message.id !== undefined && pending.has(message.id)) {
      pending.get(message.id).resolve(message.result ?? message.error);
      pending.delete(message.id);
    }
  };
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    void clientTransport.send({ jsonrpc: "2.0", id, method, params });
  });
  const initialize = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0.0" },
  });
  await clientTransport.send({ jsonrpc: "2.0", method: "notifications/initialized" });

  return {
    request,
    async callTool(name, args) {
      return request("tools/call", { name, arguments: args });
    },
    async close() {
      await clientTransport.close();
      await server.close();
    },
    initialize,
  };
}
