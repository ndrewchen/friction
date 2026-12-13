import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRelayBridge, type RelayBridgeOptions, type Tool } from "../src/index.ts";

/** A WebSocket double the test drives from the relay's side. */
class FakeSocket {
  static all: FakeSocket[] = [];
  static latest = () => FakeSocket.all[FakeSocket.all.length - 1]!;
  readyState = 0;
  sent: { type: string; [k: string]: unknown }[] = [];
  closeCalls = 0;
  /** A frozen peer never completes the closing handshake. */
  frozen = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closeCalls++;
    if (this.frozen) {
      this.readyState = 2;
      return;
    }
    this.readyState = 3;
    this.onclose?.();
  }
  // relay side
  accept(service = "webmcp-local-relay") {
    this.readyState = 1;
    this.onopen?.();
    this.receive({ type: "server-hello", service, version: 1 });
  }
  refuse() {
    this.readyState = 3;
    this.onerror?.();
    this.onclose?.();
  }
  receive(msg: object) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop() {
    this.readyState = 3;
    this.onclose?.();
  }
  sentOfType(type: string) {
    return this.sent.filter((m) => m.type === type);
  }
}

const echo: Tool = {
  name: "echo",
  description: "Echo the input",
  inputSchema: { type: "object" },
  execute: (args) => ({ echoed: args }),
};

const flush = () => vi.advanceTimersByTimeAsync(0);

function setup(overrides: Partial<RelayBridgeOptions> = {}) {
  const statuses: string[] = [];
  const bridge = createRelayBridge({
    port: 9333,
    title: "Test source",
    origin: "chrome-extension://abc",
    sourceId: () => "ext-1",
    tools: [echo],
    WebSocket: FakeSocket as unknown as typeof WebSocket,
    onStatus: (s) => statuses.push(s),
    ...overrides,
  });
  return { bridge, statuses };
}

/** Connect and complete the handshake. */
async function connected(overrides: Partial<RelayBridgeOptions> = {}) {
  const t = setup(overrides);
  const done = t.bridge.connect();
  FakeSocket.latest().accept();
  await done;
  FakeSocket.latest().receive({ type: "hello/accepted" });
  await flush();
  return { ...t, sock: FakeSocket.latest() };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("handshake", () => {
  it("says hello with a stable identity and origin, then lists tools once accepted", async () => {
    const { sock, bridge, statuses } = await connected();
    expect(sock.url).toBe("ws://127.0.0.1:9333");
    expect(sock.sentOfType("hello")[0]).toEqual({
      type: "hello",
      tabId: "ext-1",
      origin: "chrome-extension://abc",
      url: "chrome-extension://abc",
      title: "Test source",
    });
    expect(sock.sentOfType("tools/list")[0]?.tools).toEqual([
      { name: "echo", description: "Echo the input", inputSchema: { type: "object" } },
    ]);
    expect(bridge.status()).toBe("connected");
    expect(statuses).toEqual(["connecting", "connected"]);
  });

  it("refuses a server that is not the relay", async () => {
    const { bridge } = setup();
    const done = bridge.connect();
    FakeSocket.latest().accept("something-else");
    await done;
    expect(FakeSocket.latest().closeCalls).toBe(1);
    expect(FakeSocket.latest().sentOfType("hello")).toEqual([]);
    expect(bridge.status()).toBe("disconnected");
  });

  it("gives up on an attempt that never opens", async () => {
    const { bridge } = setup({ connectTimeoutMs: 10_000 });
    void bridge.connect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeSocket.all[0]!.closeCalls).toBe(1);
    expect(bridge.status()).toBe("disconnected");
  });

  it("tells the relay when the tool list changes", async () => {
    const { sock, bridge } = await connected();
    bridge.setTools([echo, { ...echo, name: "echo2" }]);
    expect(sock.sentOfType("tools/changed")[0]?.tools).toHaveLength(2);
  });
});

describe("connecting", () => {
  it("only ever dials the configured port", async () => {
    const { bridge } = setup();
    void bridge.connect();
    for (let i = 0; i < 8; i++) {
      FakeSocket.latest().refuse();
      await vi.advanceTimersByTimeAsync(15_000);
    }
    expect(new Set(FakeSocket.all.map((s) => s.url))).toEqual(new Set(["ws://127.0.0.1:9333"]));
  });

  it("concurrent connect calls share one attempt and one socket", async () => {
    const { bridge } = setup();
    const calls = [bridge.connect(), bridge.connect(), bridge.check(), bridge.connect()];
    FakeSocket.latest().accept();
    await Promise.all(calls);
    expect(FakeSocket.all).toHaveLength(1);
    await bridge.connect();
    expect(FakeSocket.all).toHaveLength(1);
  });

  it("retries with backoff 1s, 2s, 3s, 5s, 10s, then every 15s", async () => {
    const { bridge } = setup();
    void bridge.connect();
    FakeSocket.latest().refuse();
    await flush();
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      const before = FakeSocket.all.length;
      let waited = 0;
      while (FakeSocket.all.length === before) {
        await vi.advanceTimersByTimeAsync(500);
        waited += 500;
      }
      delays.push(waited);
      FakeSocket.latest().refuse();
      await flush();
    }
    expect(delays).toEqual([1000, 2000, 3000, 5000, 10_000, 15_000, 15_000]);
  });

  it("resets the backoff after a successful connection, and reconnects when the relay goes away", async () => {
    const { sock, bridge } = await connected();
    sock.drop();
    expect(bridge.status()).toBe("disconnected");
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.latest().accept();
    await flush();
    FakeSocket.latest().receive({ type: "hello/accepted" });
    await flush();
    expect(bridge.status()).toBe("connected");
  });

  it("backs off fully when the relay rejects this source", async () => {
    const { bridge } = setup();
    void bridge.connect();
    FakeSocket.latest().accept();
    await flush();
    FakeSocket.latest().receive({ type: "hello/rejected", reason: "host-origin-not-allowed" });
    await vi.advanceTimersByTimeAsync(14_000);
    expect(FakeSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.all).toHaveLength(2);
  });

  it("close() disconnects and stops retrying", async () => {
    const { sock, bridge } = await connected();
    bridge.close();
    expect(sock.closeCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await bridge.check();
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe("changing the port", () => {
  it("reads the port on every attempt, and reconnect() switches to a new one at once", async () => {
    let port = 9333;
    const { bridge } = setup({ port: () => port });
    const first = bridge.connect();
    await flush();
    const sock = FakeSocket.latest();
    expect(sock.url).toBe("ws://127.0.0.1:9333");
    sock.accept();
    await first;
    sock.receive({ type: "hello/accepted" });
    await flush();

    port = 19333;
    const switching = bridge.reconnect();
    await flush();
    expect(sock.closeCalls).toBe(1);
    expect(FakeSocket.latest().url).toBe("ws://127.0.0.1:19333");
    FakeSocket.latest().accept();
    await switching;
    expect(FakeSocket.all).toHaveLength(2);
  });
});

describe("staying alive", () => {
  it("sends traffic every 20s while connected, even if the relay never pings", async () => {
    const { sock } = await connected();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sock.sentOfType("pong")).toHaveLength(3);
  });

  it("answers pings", async () => {
    const { sock } = await connected();
    sock.receive({ type: "ping" });
    expect(sock.sentOfType("pong")).toHaveLength(1);
  });

  it("stops the keepalive once disconnected", async () => {
    const { sock } = await connected();
    sock.drop();
    const before = sock.sent.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sock.sent.length).toBe(before);
  });

  it("check() leaves a healthy connection alone", async () => {
    const { sock, bridge } = await connected();
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(15_000);
      sock.receive({ type: "ping" });
      await bridge.check();
    }
    expect(FakeSocket.all).toHaveLength(1);
    expect(bridge.status()).toBe("connected");
  });

  it("check() abandons a silent socket at once, without waiting for it to finish closing", async () => {
    const { sock, bridge } = await connected();
    sock.frozen = true; // open, but the relay process is stopped: no pings, no close handshake
    await vi.advanceTimersByTimeAsync(59_000);
    await bridge.check();
    expect(FakeSocket.all).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(2000);
    const reconnecting = bridge.check();
    expect(sock.closeCalls).toBe(1);
    expect(sock.readyState).toBe(2); // still "closing"
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.latest().accept();
    await reconnecting;
    FakeSocket.latest().receive({ type: "hello/accepted" });
    await flush();
    expect(bridge.status()).toBe("connected");

    // The abandoned socket finishing its close later must not disturb the new connection.
    sock.onclose?.();
    expect(bridge.status()).toBe("connected");
  });
});

describe("tool calls", () => {
  it("runs the tool and returns its value as JSON text", async () => {
    const { sock } = await connected();
    sock.receive({ type: "invoke", callId: "c1", toolName: "echo", args: { a: 1 } });
    await flush();
    expect(sock.sentOfType("result")[0]).toEqual({
      type: "result",
      callId: "c1",
      result: { content: [{ type: "text", text: JSON.stringify({ echoed: { a: 1 } }, null, 2) }] },
    });
  });

  it("reports thrown errors and unknown tools as errors", async () => {
    const failing: Tool = { ...echo, name: "fail", execute: () => Promise.reject(new Error("nope")) };
    const { sock } = await connected({ tools: [failing] });
    sock.receive({ type: "invoke", callId: "c1", toolName: "fail" });
    sock.receive({ type: "invoke", callId: "c2", toolName: "missing" });
    await flush();
    const resultOf = (id: string) => sock.sentOfType("result").find((m) => m.callId === id)?.result;
    const [r1, r2] = [resultOf("c1"), resultOf("c2")];
    expect(r1).toMatchObject({ isError: true, content: [{ text: "nope" }] });
    expect(r2).toMatchObject({ isError: true, content: [{ text: "Unknown tool: missing" }] });
  });

  it("aborts a call the relay cancels, and sends no result for it", async () => {
    let signal: AbortSignal | undefined;
    const slow: Tool = {
      ...echo,
      name: "slow",
      execute: (_, ctx) => {
        signal = ctx.signal;
        return new Promise((resolve) => setTimeout(() => resolve("late"), 5000));
      },
    };
    const { sock } = await connected({ tools: [slow] });
    sock.receive({ type: "invoke", callId: "c1", toolName: "slow" });
    sock.receive({ type: "cancel", callId: "c1" });
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sock.sentOfType("result")).toEqual([]);
  });
});
