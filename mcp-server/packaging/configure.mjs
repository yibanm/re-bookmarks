import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const host = join(root, "native-host", "publish");
const script = join(root, "src", "server.mjs");
const manifest = join(host, "host-manifest.json");
const previous = process.argv[2];
const name = "com.remarks.bookmarks_mcp";
const origin = "chrome-extension://bkkpcjmbhiobnamokngmiclpmfepmhom/";

function replace(path, value) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, typeof value === "string" ? value : JSON.stringify(value, null, 2), { flag: "wx" });
  renameSync(temp, path);
}

if (previous && resolve(previous).toLowerCase() !== manifest.toLowerCase()) {
  if (!isAbsolute(previous) || !existsSync(previous)) throw new Error("Previous registration unavailable");
  const existing = JSON.parse(readFileSync(previous, "utf8").replace(/^\uFEFF/, ""));
  if (existing.name !== name || existing.allowed_origins?.length !== 1 || existing.allowed_origins[0] !== origin ||
      basename(existing.path) !== "remarks-mcp-native-host.exe") throw new Error("Unexpected previous registration");
  const directory = dirname(existing.path);
  const pointer = join(directory, "profile-path.txt");
  const data = existsSync(pointer) ? readFileSync(pointer, "utf8").trim() : join(directory, "paired-profile.txt");
  if (!isAbsolute(data) || basename(data) !== "paired-profile.txt") throw new Error("Invalid profile location");
  replace(join(host, "profile-path.txt"), data);
  replace(join(root, "src", "profile-path.txt"), data);
}

replace(join(host, "local-config.json"), { command: process.execPath, args: [script] });
replace(manifest, {
  name, description: "richkobe Bookmarks MCP for Edge", type: "stdio",
  path: join(host, "remarks-mcp-native-host.exe"), allowed_origins: [origin],
});
