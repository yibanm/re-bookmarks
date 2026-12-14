import { pathToFileURL } from "node:url";
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { BridgeError, NamedPipeBridgeClient } from "./protocol.mjs";

const id = z.string().trim().min(1).max(128);
const title = z.string().trim().min(1).max(256);
const url = z.string().trim().max(2048).refine((value) => {
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password && parsed.href.length <= 2048;
  } catch {
    return false;
  }
}, "Use an HTTP(S) URL without credentials, up to 2048 characters after encoding.");
const pagination = {
  offset: z.number().int().min(0).max(1_000_000).default(0),
  limit: z.number().int().min(1).max(100).default(50),
};

export function sanitizeUrl(value) {
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) return null;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

const safeUrl = z.string().nullable().transform(sanitizeUrl).optional();
const bookmark = z.object({
  id: z.string(), title: z.string(), parentId: z.string().optional(), url: safeUrl,
  path: z.array(z.string()).optional(), kind: z.string().optional(), type: z.string().optional(),
});
const proposal = z.object({
  id: z.string(), action: z.string(), status: z.string(), createdAt: z.number(), updatedAt: z.number(),
  count: z.number().int().nonnegative(), succeededCount: z.number().int().nonnegative().optional(),
});
const page = (schema) => z.object({
  items: z.array(schema).max(100), total: z.number().optional(), limit: z.number().optional(),
  offset: z.number().optional(), nextOffset: z.number().nullable().optional(),
});
const status = z.object({ connected: z.boolean(), pendingProposals: z.number(), protocolVersion: z.literal(1) });

function proposalInput(input) {
  const { action, bookmarkId, bookmarkIds, parentId, targetParentId, title, url } = input;
  if (action === "create" || action === "create-folder") {
    if (!title || !parentId || (action === "create" && !url)) {
      throw new BridgeError("INVALID_INPUT", "Provide parentId and title, plus url for a new bookmark.");
    }
    return action === "create" ? { action, parentId, title, url } : { action, parentId, title };
  }
  if (action === "rename") {
    if (!bookmarkId || bookmarkIds || (!title && !url)) throw new BridgeError("INVALID_INPUT", "For rename, provide only one bookmarkId and a new title or url. Omit bookmarkIds.");
    return { action, bookmarkId, title, url };
  }
  if (Boolean(bookmarkId) === Boolean(bookmarkIds)) throw new BridgeError("INVALID_INPUT", "Provide either bookmarkId or bookmarkIds.");
  if (action === "move" && !targetParentId) throw new BridgeError("INVALID_INPUT", "Provide targetParentId for the destination folder.");
  if (action === "delete" && !input.confirmDelete) {
    throw new BridgeError("INVALID_INPUT", "Set confirmDelete=true to submit a deletion for review in richkobe Bookmarks.");
  }
  const targets = { action, bookmarkIds: bookmarkIds ?? [bookmarkId] };
  return action === "move" ? { ...targets, targetParentId } : { ...targets, confirmDelete: true };
}

export function createMcpServer(bridge, { remote = false } = {}) {
  const server = new McpServer({ name: "remarks-bookmarks", title: "richkobe Bookmarks", version: "0.1.0" });

  function register(name, method, description, fields, result, prepare, readOnly = true) {
    server.registerTool(name, {
      description,
      inputSchema: z.strictObject(fields),
      annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: false },
    }, async (input) => {
      try {
        const payload = await bridge.request(`mcp.bookmarks.${method}`, prepare ? prepare(input) : input);
        const value = result.parse(payload);
        return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
      } catch (error) {
        const text = error instanceof BridgeError ? `${error.code}: ${error.message}` : "Invalid richkobe Bookmarks bridge response. Check the extension and retry.";
        return { isError: true, content: [{ type: "text", text }] };
      }
    });
  }

  register("remarks_status", "status", "Check the Edge profile paired with richkobe Bookmarks and count pending proposals.", {}, status);
  register("remarks_list_bookmarks", "list",
    "Search local bookmarks or folders. Use kind=folder to find destination IDs. URLs always omit credentials, query and fragment.",
    { ...pagination, kind: z.enum(["bookmark", "folder"]).default("bookmark"), parentId: id.optional(), query: z.string().max(200).optional() }, page(bookmark));
  register("remarks_get_bookmark", "get", "Read one bookmark by ID with a sanitized HTTP(S) URL.", { bookmarkId: id }, bookmark);
  register("remarks_propose_bookmark_change", "propose",
    "Submit a proposal for review in richkobe Bookmarks. Only the user can apply it. For create or create-folder use parentId and title. For rename use a single bookmarkId. For move/delete use bookmarkId or up to 20 bookmarkIds. A move needs targetParentId. A deletion proposal needs confirmDelete=true and the user must reconfirm in the extension.",
    {
      action: z.enum(["create", "create-folder", "rename", "move", "delete"]),
      bookmarkId: id.optional(), bookmarkIds: z.array(id).min(1).max(20).optional(),
      parentId: id.optional(), targetParentId: id.optional(), title: title.optional(), url: url.optional(),
      confirmDelete: z.boolean().optional(),
    }, proposal, proposalInput, false);
  if (remote) return server;
  register("remarks_list_proposals", "proposals.list", "List pending MCP proposals or view their review history.",
    { ...pagination, status: z.enum(["pending", "all"]).default("pending") }, page(proposal));
  register("remarks_cancel_proposal", "proposals.cancel", "Withdraw a pending MCP proposal. Browser bookmarks stay unchanged.",
    { proposalId: id }, proposal, undefined, false);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const bridge = new NamedPipeBridgeClient();
  serveStdio(() => createMcpServer(process.env.REMARKS_MCP_TEST_PROBE === "1" ? {
    request(method, input) {
      if (method !== "mcp.bookmarks.status") throw new Error("Only status is available in a connection test.");
      return bridge.request(method, { ...input, testProbe: true });
    },
  } : bridge));
}
