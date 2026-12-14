import { cpSync, realpathSync } from "node:fs";
import { join } from "node:path";

const options = { recursive: true, errorOnExist: true, force: false };
const include = (name, source) => cpSync(realpathSync(source), join(process.argv[2], "node_modules", name), options);
const sdk = realpathSync(new URL("../node_modules/@modelcontextprotocol/server", import.meta.url));
include("@modelcontextprotocol/server", sdk);
for (const name of ["@modelcontextprotocol/core", "@opentelemetry/api", "zod"]) {
  include(name, join(sdk, "..", "..", name));
}
