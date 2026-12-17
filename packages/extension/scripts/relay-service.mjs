#!/usr/bin/env node
// Keeps a relay running on its own, e.g. as a login service, so the extension stays connected and an
// agent has the friction tools from its first message. Agents keep their usual relay command: started
// while this one runs, theirs joins it; if this one stops, theirs takes over.
//
// Unlike the relay's CLI this has no agent side, so it doesn't quit when its input closes or its
// parent exits, which a login service always looks like.
//
//   node scripts/relay-service.mjs [--port 9333]
import { parseCliOptions, RelayBridgeServer } from "@mcp-b/webmcp-local-relay";

const EXTENSION_ORIGIN = "chrome-extension://gffblmdfadpppiemohdncfifdjchglcg";
const args = process.argv.slice(2);
const options = parseCliOptions(["--port", "9333", "--widget-origin", EXTENSION_ORIGIN, ...args]);
const relay = new RelayBridgeServer(options);
await relay.start();
console.error(`[friction relay] ${relay.mode} mode on ${options.host}:${relay.port}`);

const stop = async () => {
  await relay.stop().catch(() => {});
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
