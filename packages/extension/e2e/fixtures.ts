import { createServer, type Server } from "node:http";
import { fileURLToPath } from "node:url";
import { test as base, chromium, expect, type BrowserContext } from "@playwright/test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const EXTENSION_ID = "gffblmdfadpppiemohdncfifdjchglcg";
/**
 * Tests run their own relay on another port, so they never meet a relay an agent is running on 9333.
 * The extension is told the port through its storage once it has started.
 */
export const RELAY_PORT = 19333;
const extensionPath = fileURLToPath(new URL("../.output/chrome-mv3", import.meta.url));
const relayCli = fileURLToPath(new URL("../node_modules/@mcp-b/webmcp-local-relay/dist/cli.mjs", import.meta.url));

/** An MCP client driving the extension through a real relay, as an agent would. */
export class Agent {
  constructor(readonly client: Client) {}

  static async start(): Promise<Agent> {
    const client = new Client({ name: "friction-e2e", version: "0.0.0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [relayCli, "--port", String(RELAY_PORT), "--widget-origin", `chrome-extension://${EXTENSION_ID}`],
        stderr: "ignore",
      }),
    );
    return new Agent(client);
  }

  async toolNames(): Promise<string[]> {
    return (await this.client.listTools()).tools.map((t) => t.name);
  }

  /** Resolves once the extension has connected and registered its tools. */
  async waitForExtension(timeoutMs = 20_000): Promise<void> {
    await expect.poll(() => this.toolNames(), { timeout: timeoutMs, intervals: [100] }).toContain("friction_get_config");
  }

  /** Call a tool; resolves with its parsed JSON result or rejects with its error text. */
  async call(name: string, args: Record<string, unknown> = {}): Promise<any> {
    const result = await this.client.callTool({ name, arguments: args });
    const text = (result.content as { type: string; text: string }[])[0]?.text ?? "";
    if (result.isError) throw new Error(text);
    return JSON.parse(text);
  }

  close() {
    return this.client.close();
  }
}

/** Serves simple pages for any host; Chromium maps *.test to it. */
function startSite(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const host = (req.headers.host ?? "").split(":")[0];
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>${host}${req.url}</title>
        <h1 id="headline">Hello from ${host}</h1>
        <div class="feed">Endless feed</div>
        <script>window.loadedAt = Date.now();</script>`);
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as { port: number }).port }));
  });
}

export const test = base.extend<{ context: BrowserContext; agent: Agent; site: (host: string, path?: string) => string }>({
  site: async ({}, use) => {
    const { server, port } = await startSite();
    await use((host, path = "/") => `http://${host}:${port}${path}`);
    server.close();
  },
  // The relay starts first, like an agent that is already running when the browser opens.
  agent: async ({}, use) => {
    const agent = await Agent.start();
    await use(agent);
    await agent.close().catch(() => {});
  },
  context: async ({ agent: _agent }, use) => {
    const context = await chromium.launchPersistentContext("", {
      channel: "chromium",
      headless: true,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        "--host-resolver-rules=MAP *.test 127.0.0.1",
      ],
    });
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    await worker.evaluate((port) => chrome.storage.local.set({ relayPort: port }), RELAY_PORT);
    await use(context);
    await context.close();
  },
});

export { expect };
