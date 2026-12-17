# @friction/relay-bridge

Serve MCP tools from a Chrome extension's service worker to local AI agents, through
[`@mcp-b/webmcp-local-relay`](https://www.npmjs.com/package/@mcp-b/webmcp-local-relay). Nothing in it is
specific to friction.

```ts
import { createRelayBridge } from "@friction/relay-bridge";
import { keepConnected, persistentSourceId } from "@friction/relay-bridge/chrome";

// At the top level of the service worker:
const bridge = createRelayBridge({
  port: 9333,
  title: "My extension",
  origin: location.origin,
  sourceId: () => persistentSourceId(),
  tools: [
    {
      name: "myext_get_settings",
      description: "Read the extension's settings.",
      inputSchema: { type: "object", properties: {} },
      execute: async () => (await chrome.storage.local.get("settings")).settings,
    },
  ],
});
keepConnected(bridge); // needs the "alarms" and "storage" permissions
```

Agents start the relay with the same port, restricted to your extension:

```bash
npx -y @mcp-b/webmcp-local-relay@7.0.0 --port 9333 --widget-origin chrome-extension://<your-extension-id>
```

Pin your extension id with a `key` in the manifest so the origin stays the same across installs.

Connection behaviour (fixed port, keepalive, backoff plus alarm, retry on tab activity, dead-socket detection) is described in
[docs/architecture.md](../../docs/architecture.md#connecting-to-agents). Requires Chrome 116+.
