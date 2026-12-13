// Connects a browser extension's service worker to @mcp-b/webmcp-local-relay and serves its tools.
//
// Protocol (JSON over one WebSocket):
//   relay → source: server-hello, hello/accepted, hello/rejected, ping, invoke, cancel, reload
//   source → relay: hello, tools/list, tools/changed, result, pong
//
// Connection policy:
// - One fixed port. No port scanning: Chrome throttles WebSocket connection attempts after repeated
//   failures, so probing a range makes every attempt slow, including the one to the live port.
// - The extension dials out; the relay cannot wake a stopped worker. While the worker runs, failed
//   attempts retry with backoff. Once it has stopped, timers are gone: call check() from a
//   chrome.alarms alarm (see ./chrome.ts) to reconnect.
// - Traffic at least every 20s keeps the worker alive while connected (Chrome 116+), so an
//   unsolicited pong is sent on a timer; the relay accepts it and only records the time.
// - A socket that has heard nothing for silenceLimitMs is dead (the relay pings every 15s). It is
//   abandoned immediately: close() on a socket whose peer is frozen can stay "closing" indefinitely.

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface Tool extends ToolDefinition {
  /** The return value is sent as JSON text (strings as-is). Throw to report an error to the agent. */
  execute(args: Record<string, unknown>, context: { signal: AbortSignal }): unknown;
}

export type BridgeStatus = "disconnected" | "connecting" | "connected";

export interface RelayBridgeOptions {
  /**
   * The relay's port; start the relay with the same `--port`. A function is read on every connection
   * attempt, so the port can change at runtime (call reconnect() after changing it).
   */
  port: number | (() => number | Promise<number>);
  host?: string;
  /** Shown to agents as the source name. */
  title: string;
  /** Stable identity of this source across reconnects, e.g. a random id kept in storage. */
  sourceId: () => string | Promise<string>;
  /** Sent in hello; the relay checks it against `--widget-origin` when the socket has no Origin header. */
  origin: string;
  url?: string;
  tools: Tool[];
  log?: (message: string) => void;
  onStatus?: (status: BridgeStatus) => void;
  WebSocket?: typeof globalThis.WebSocket;
  now?: () => number;
  connectTimeoutMs?: number;
  keepaliveMs?: number;
  silenceLimitMs?: number;
  backoffMs?: number[];
}

export interface RelayBridge {
  /** Connect if not connected. Concurrent calls share one attempt, so only one socket is ever open. */
  connect(): Promise<void>;
  /** For a periodic alarm: drop a silent socket, and connect if not connected. */
  check(): Promise<void>;
  /** Drop the current connection (if any) and connect again now, e.g. after the port changed. */
  reconnect(): Promise<void>;
  /** Replace the tool list; connected relays are told immediately. */
  setTools(tools: Tool[]): void;
  status(): BridgeStatus;
  /** Disconnect and stop retrying. */
  close(): void;
}

export const DEFAULTS = {
  host: "127.0.0.1",
  connectTimeoutMs: 10_000,
  keepaliveMs: 20_000,
  silenceLimitMs: 60_000,
  backoffMs: [1000, 2000, 3000, 5000, 10_000, 15_000],
} as const;

const OPEN = 1;

type RelayMessage =
  | { type: "server-hello"; service?: string; version?: number }
  | { type: "hello/accepted" }
  | { type: "hello/rejected"; reason?: string; message?: string }
  | { type: "ping" }
  | { type: "invoke"; callId: string; toolName: string; args?: Record<string, unknown> }
  | { type: "cancel"; callId: string }
  | { type: "reload" };

function parse(data: unknown): RelayMessage | null {
  if (typeof data !== "string") return null;
  try {
    const msg = JSON.parse(data);
    return msg && typeof msg.type === "string" ? msg : null;
  } catch {
    return null;
  }
}

function toResult(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);
  return { content: [{ type: "text", text }] };
}

export function createRelayBridge(options: RelayBridgeOptions): RelayBridge {
  const WS = options.WebSocket ?? globalThis.WebSocket;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const host = options.host ?? DEFAULTS.host;
  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULTS.connectTimeoutMs;
  const keepaliveMs = options.keepaliveMs ?? DEFAULTS.keepaliveMs;
  const silenceLimitMs = options.silenceLimitMs ?? DEFAULTS.silenceLimitMs;
  const backoffMs = options.backoffMs ?? [...DEFAULTS.backoffMs];
  let port = typeof options.port === "number" ? options.port : 0;

  let tools = options.tools;
  let socket: WebSocket | null = null;
  let accepted = false;
  let connecting: Promise<void> | null = null;
  let keepalive: ReturnType<typeof setInterval> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let lastHeard = 0;
  let closed = false;
  let current: BridgeStatus = "disconnected";
  const calls = new Map<string, AbortController>();

  const setStatus = (s: BridgeStatus) => {
    if (s !== current) {
      current = s;
      options.onStatus?.(s);
    }
  };
  const send = (sock: WebSocket, msg: object) => {
    if (sock.readyState === OPEN) sock.send(JSON.stringify(msg));
  };
  const definitions = () => tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

  function scheduleRetry(delay = backoffMs[Math.min(attempt, backoffMs.length - 1)]!) {
    clearTimeout(retryTimer);
    if (closed) return;
    attempt++;
    // Lost if the worker stops; check() from an alarm takes over then.
    retryTimer = setTimeout(() => void connect(), delay);
  }

  function detach(sock: WebSocket) {
    sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null;
    if (socket === sock) {
      socket = null;
      accepted = false;
      clearInterval(keepalive);
      for (const c of calls.values()) c.abort();
      calls.clear();
      setStatus("disconnected");
    }
  }

  /** Open a socket and resolve once the relay identifies itself. */
  function open(): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const sock = new WS(`ws://${host}:${port}`);
      const fail = (reason: string) => {
        clearTimeout(timer);
        sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null;
        try {
          sock.close();
        } catch {
          /* already closed */
        }
        reject(new Error(reason));
      };
      const timer = setTimeout(() => fail(`timed out after ${connectTimeoutMs}ms`), connectTimeoutMs);
      sock.onerror = () => fail("connection failed");
      sock.onclose = () => fail("connection closed");
      sock.onmessage = (ev) => {
        const msg = parse(ev.data);
        if (msg?.type !== "server-hello" || msg.service !== "webmcp-local-relay") {
          return fail(`port ${port} is not a webmcp-local-relay`);
        }
        clearTimeout(timer);
        sock.onmessage = sock.onclose = sock.onerror = null;
        resolve(sock);
      };
    });
  }

  async function attach(sock: WebSocket) {
    socket = sock;
    lastHeard = now();
    attempt = 0;
    clearTimeout(retryTimer);

    sock.onmessage = (ev) => {
      lastHeard = now();
      const msg = parse(ev.data);
      if (msg) void handle(sock, msg);
    };
    sock.onclose = () => {
      log("relay connection closed");
      detach(sock);
      scheduleRetry();
    };
    sock.onerror = null;

    clearInterval(keepalive);
    keepalive = setInterval(() => send(sock, { type: "pong" }), keepaliveMs);

    send(sock, {
      type: "hello",
      tabId: await options.sourceId(),
      origin: options.origin,
      url: options.url ?? options.origin,
      title: options.title,
    });
  }

  async function handle(sock: WebSocket, msg: RelayMessage) {
    switch (msg.type) {
      case "hello/accepted":
        accepted = true;
        setStatus("connected");
        log(`connected to relay on port ${port}; serving ${tools.length} tools`);
        send(sock, { type: "tools/list", tools: definitions() });
        return;
      case "hello/rejected":
        log(`relay rejected this source: ${msg.reason ?? ""} ${msg.message ?? ""}`.trim());
        detach(sock);
        sock.close();
        scheduleRetry(backoffMs[backoffMs.length - 1]);
        return;
      case "ping":
        send(sock, { type: "pong" });
        return;
      case "cancel":
        calls.get(msg.callId)?.abort();
        return;
      case "invoke": {
        const controller = new AbortController();
        calls.set(msg.callId, controller);
        let result: object;
        try {
          const tool = tools.find((t) => t.name === msg.toolName);
          if (!tool) throw new Error(`Unknown tool: ${msg.toolName}`);
          result = toResult(await tool.execute(msg.args ?? {}, { signal: controller.signal }));
        } catch (err) {
          result = { ...toResult(err instanceof Error ? err.message : String(err)), isError: true };
        } finally {
          calls.delete(msg.callId);
        }
        if (!controller.signal.aborted) send(sock, { type: "result", callId: msg.callId, result });
        return;
      }
      default:
        return; // server-hello repeats, reload: nothing to do for an extension source
    }
  }

  /** Abandon the current socket without waiting for it to finish closing. */
  function drop() {
    const sock = socket;
    if (!sock) return;
    detach(sock);
    try {
      sock.close();
    } catch {
      /* already closed */
    }
  }

  function connect(): Promise<void> {
    if (closed) return Promise.resolve();
    if (socket) return Promise.resolve();
    connecting ??= (async () => {
      setStatus("connecting");
      const started = now();
      try {
        if (typeof options.port === "function") port = await options.port();
        await attach(await open());
      } catch (err) {
        setStatus("disconnected");
        log(`no relay on port ${port} (${(err as Error).message}, ${now() - started}ms); retrying`);
        scheduleRetry();
      }
    })().finally(() => {
      connecting = null;
    });
    return connecting;
  }

  return {
    connect,
    async check() {
      if (socket && (socket.readyState !== OPEN || now() - lastHeard > silenceLimitMs)) {
        log(`relay silent for ${Math.round((now() - lastHeard) / 1000)}s; reconnecting`);
        drop();
      }
      clearTimeout(retryTimer);
      await connect();
    },
    async reconnect() {
      await connecting;
      drop();
      clearTimeout(retryTimer);
      attempt = 0;
      await connect();
    },
    setTools(next) {
      tools = next;
      if (socket && accepted) send(socket, { type: "tools/changed", tools: definitions() });
    },
    status: () => current,
    close() {
      closed = true;
      clearTimeout(retryTimer);
      if (socket) {
        const sock = socket;
        detach(sock);
        sock.close();
      }
    },
  };
}
