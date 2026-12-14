import { randomUUID } from "node:crypto";
import { once, EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import net from "node:net";
import { basename, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const MAX_FRAME_BYTES = 1_048_576;
const PIPE_NAME = "ReMarks.Bookmarks.MCP.v1";
const DEFAULT_PROFILE_FILE = new URL("../native-host/publish/paired-profile.txt", import.meta.url);
async function profileLocation() {
  const file = await readFile(new URL("./profile-path.txt", import.meta.url), "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (file === undefined) return DEFAULT_PROFILE_FILE;
  const path = file.trim();
  if (!isAbsolute(path) || basename(path) !== "paired-profile.txt") throw new Error("Invalid pairing path.");
  return path;
}
const ALLOWED_METHODS = new Set([
  "mcp.bookmarks.status", "mcp.bookmarks.list", "mcp.bookmarks.get", "mcp.bookmarks.propose",
  "mcp.bookmarks.proposals.list", "mcp.bookmarks.proposals.cancel",
]);
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

export class BridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function validateEnvelope(message) {
  if (!isRecord(message) || typeof message.id !== "string" || !/^[\w.:-]{1,128}$/.test(message.id)) {
    throw new Error("Invalid bridge message id.");
  }
  if (!["request", "response"].includes(message.type) || typeof message.method !== "string" ||
      !message.method.trim() || message.method.length > 128) throw new Error("Invalid bridge message type or method.");
  if (message.error != null) {
    const { code, message: reason } = message.error;
    if (message.type !== "response" || message.payload != null || typeof code !== "string" ||
        !code || code.length > 96 || typeof reason !== "string" || !reason || reason.length > 512) {
      throw new Error("Invalid bridge error.");
    }
  } else if (!isRecord(message.payload)) throw new Error("Invalid bridge payload.");
}

export function encodeFrame(message) {
  validateEnvelope(message);
  const body = Buffer.from(JSON.stringify(message));
  if (body.length > MAX_FRAME_BYTES) throw new Error("Outgoing bridge frame exceeds 1 MiB.");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
}

export class FrameDecoder extends EventEmitter {
  #buffer = Buffer.alloc(0);
  #failed = false;

  push(chunk) {
    if (this.#failed) return;
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    while (this.#buffer.length >= 4) {
      let message;
      try {
        const size = this.#buffer.readUInt32LE();
        if (size === 0 || size > MAX_FRAME_BYTES) throw new Error("Bridge frame size out of range.");
        if (this.#buffer.length < size + 4) return;
        const bytes = this.#buffer.subarray(4, size + 4);
        this.#buffer = this.#buffer.subarray(size + 4);
        message = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        validateEnvelope(message);
      } catch (error) {
        this.#failed = true;
        this.emit("error", error);
        return;
      }
      this.emit("message", message);
    }
  }
}

async function openPipe(name, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const socket = net.createConnection(`\\\\.\\pipe\\${name}`);
    try {
      await once(socket, "connect", { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
      return socket;
    } catch (error) {
      socket.destroy();
      if (!["ENOENT", "EBUSY", "ECONNREFUSED"].includes(error.code)) break;
      await delay(Math.min(100, Math.max(0, deadline - Date.now())));
    }
  }
  throw new BridgeError("EXTENSION_DISCONNECTED", "Start Edge with the paired richkobe Bookmarks extension enabled, then retry.");
}

async function exchange(socket, method, payload, timeoutMs) {
  const id = randomUUID();
  const frame = encodeFrame({ type: "request", id, method, payload });
  const decoder = new FrameDecoder();
  const onData = (bytes) => decoder.push(bytes);
  const controller = new AbortController();
  const onDisconnect = () => controller.abort(new BridgeError("EXTENSION_DISCONNECTED",
    "richkobe Bookmarks disconnected. Check pending proposals before retrying."));
  const timer = setTimeout(() => controller.abort(new BridgeError("REQUEST_TIMEOUT",
    "richkobe Bookmarks timed out. Check pending proposals before retrying.")), timeoutMs);
  const reply = once(decoder, "message", { signal: controller.signal });
  socket.on("data", onData).on("error", onDisconnect).on("close", onDisconnect);
  try {
    socket.write(frame);
    const [response] = await reply;
    if (response.type !== "response" || response.id !== id || response.method !== method) {
      throw new BridgeError("INVALID_RESPONSE", "The response does not match the pending request.");
    }
    if (response.error) throw new BridgeError(response.error.code, response.error.message);
    return response.payload;
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
    socket.off("data", onData).off("error", onDisconnect).off("close", onDisconnect);
  }
}

export class NamedPipeBridgeClient {
  constructor({
    profileId = process.env.REMARKS_PROFILE_ID,
    profileFile,
    pipeName = process.env.REMARKS_MCP_PIPE_NAME ?? PIPE_NAME,
    lanSession,
    timeoutMs = 1500,
  } = {}) {
    if (!/^[\w.-]{1,200}$/.test(pipeName)) throw new Error("Invalid pipe name.");
    Object.assign(this, { profileId, profileFile, pipeName, timeoutMs, lanSession });
  }

  async request(method, payload = {}) {
    if (!ALLOWED_METHODS.has(method)) throw new Error("Bridge method not allowed.");
    const profileId = this.profileId ?? await readFile(this.profileFile ?? await profileLocation(), "utf8").then((value) => value.trim()).catch(() => "");
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(profileId)) {
      throw new BridgeError("NOT_PAIRED", "Open richkobe Bookmarks in Edge and enable MCP to pair this Windows user.");
    }
    const socket = await openPipe(this.pipeName, this.timeoutMs);
    try {
      const hello = await exchange(socket, "mcp.pipe.hello", { profileId, protocolVersion: 1, lanSession: this.lanSession }, this.timeoutMs);
      if (hello.profileId !== profileId.toLowerCase() || hello.protocolVersion !== 1 || hello.extensionConnected !== true) {
        throw new BridgeError("PROFILE_MISMATCH", "The connected richkobe Bookmarks profile does not match this client.");
      }
      return await exchange(socket, method, payload, 32_000);
    } finally {
      socket.destroy();
    }
  }
}
