// End to end against the real relay: an MCP client starts @mcp-b/webmcp-local-relay over stdio, and
// the bridge connects to it the way an extension's worker does.
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { createRelayBridge, type RelayBridge, type Tool } from "../src/index.ts";

const relayCli = fileURLToPath(new URL("../node_modules/@mcp-b/webmcp-local-relay/dist/cli.mjs", import.meta.url));
const ORIGIN = "chrome-extension://integration-test";

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = createServer().listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

async function startRelay(port: number, allowedOrigin = ORIGIN): Promise<Client> {
  const client = new Client({ name: "relay-bridge-test", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [relayCli, "--port", String(port), "--widget-origin", allowedOrigin],
      stderr: "ignore",
    }),
  );
  return client;
}

async function waitFor<T>(fn: () => Promise<T | undefined>, timeoutMs = 20_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = await fn().catch(() => undefined);
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 100));
  }
}

const toolNamed = (client: Client, name: string) => async () =>
  (await client.listTools()).tools.find((t) => t.name === name);

const echo: Tool = {
  name: "test_echo",
  description: "Echo the input",
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
  execute: (args) => ({ echoed: args.text }),
};

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn().catch(() => {});
  cleanup = [];
});

function bridgeFor(port: number, origin = ORIGIN): RelayBridge {
  const bridge = createRelayBridge({ port, title: "integration", origin, sourceId: () => "ext-test", tools: [echo] });
  cleanup.push(async () => bridge.close());
  return bridge;
}

describe("with the real relay", () => {
  it("exposes the bridge's tools to MCP clients and runs calls", async () => {
    const port = await freePort();
    const client = await startRelay(port);
    cleanup.push(() => client.close());
    const bridge = bridgeFor(port);
    await bridge.connect();

    await waitFor(toolNamed(client, "test_echo"));
    const result = await client.callTool({ name: "test_echo", arguments: { text: "hi" } });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toEqual({ echoed: "hi" });
  });

  it("is rejected when its origin is not allowed", async () => {
    const port = await freePort();
    const client = await startRelay(port, "chrome-extension://someone-else");
    cleanup.push(() => client.close());
    const logs: string[] = [];
    const bridge = createRelayBridge({
      port,
      title: "integration",
      origin: ORIGIN,
      sourceId: () => "ext-test",
      tools: [echo],
      log: (m) => logs.push(m),
    });
    cleanup.push(async () => bridge.close());
    await bridge.connect();
    await waitFor(async () => (logs.some((l) => l.includes("rejected")) ? true : undefined));
    expect((await client.listTools()).tools.some((t) => t.name === "test_echo")).toBe(false);
  });

  it("reconnects on its own when the relay restarts", async () => {
    const port = await freePort();
    const first = await startRelay(port);
    const bridge = bridgeFor(port);
    await bridge.connect();
    await waitFor(toolNamed(first, "test_echo"));

    await first.close();
    await waitFor(async () => (bridge.status() === "disconnected" ? true : undefined));

    const second = await startRelay(port);
    cleanup.push(() => second.close());
    const started = Date.now();
    await waitFor(toolNamed(second, "test_echo"));
    expect(Date.now() - started).toBeLessThan(10_000);
    const result = await second.callTool({ name: "test_echo", arguments: { text: "again" } });
    expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toEqual({ echoed: "again" });
  });
});
