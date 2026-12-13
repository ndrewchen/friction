import { afterEach, describe, expect, it, vi } from "vitest";
import { keepConnected } from "../src/chrome.ts";
import type { RelayBridge } from "../src/index.ts";

type Listener = (...args: any[]) => void;

function fakeChrome(existingAlarm?: { periodInMinutes: number }) {
  const listeners: Record<string, Listener[]> = { alarm: [], installed: [], startup: [] };
  const alarms = new Map<string, { periodInMinutes: number }>();
  if (existingAlarm) alarms.set("relay-bridge", existingAlarm);
  const chrome = {
    alarms: {
      get: vi.fn(async (name: string) => alarms.get(name)),
      create: vi.fn(async (name: string, info: { periodInMinutes: number }) => void alarms.set(name, info)),
      onAlarm: { addListener: (fn: Listener) => listeners.alarm!.push(fn) },
    },
    runtime: {
      onInstalled: { addListener: (fn: Listener) => listeners.installed!.push(fn) },
      onStartup: { addListener: (fn: Listener) => listeners.startup!.push(fn) },
    },
  };
  vi.stubGlobal("chrome", chrome);
  return { chrome, listeners, alarms };
}

const fakeBridge = () =>
  ({ connect: vi.fn(async () => {}), check: vi.fn(async () => {}), setTools: vi.fn(), status: () => "disconnected", close: vi.fn() }) as unknown as RelayBridge & {
    connect: ReturnType<typeof vi.fn>;
    check: ReturnType<typeof vi.fn>;
  };

afterEach(() => vi.unstubAllGlobals());

describe("keepConnected", () => {
  it("registers its listeners synchronously and connects right away", () => {
    const { listeners } = fakeChrome();
    const bridge = fakeBridge();
    keepConnected(bridge);
    expect(listeners.alarm).toHaveLength(1);
    expect(listeners.installed).toHaveLength(1);
    expect(listeners.startup).toHaveLength(1);
    expect(bridge.connect).toHaveBeenCalledTimes(1);
  });

  it("creates the 30-second alarm if it is missing, and keeps an existing one", async () => {
    const missing = fakeChrome();
    keepConnected(fakeBridge());
    await vi.waitFor(() => expect(missing.alarms.get("relay-bridge")).toEqual({ periodInMinutes: 0.5 }));

    const present = fakeChrome({ periodInMinutes: 0.5 });
    keepConnected(fakeBridge());
    await Promise.resolve();
    await Promise.resolve();
    expect(present.chrome.alarms.create).not.toHaveBeenCalled();
  });

  it("checks the connection on its own alarm only", () => {
    const { listeners } = fakeChrome();
    const bridge = fakeBridge();
    keepConnected(bridge);
    listeners.alarm![0]!({ name: "something-else" });
    expect(bridge.check).not.toHaveBeenCalled();
    listeners.alarm![0]!({ name: "relay-bridge" });
    expect(bridge.check).toHaveBeenCalledTimes(1);
  });

  it("connects on browser startup and on install or update", () => {
    const { listeners } = fakeChrome();
    const bridge = fakeBridge();
    keepConnected(bridge);
    listeners.startup![0]!();
    listeners.installed![0]!({ reason: "update" });
    expect(bridge.connect).toHaveBeenCalledTimes(3);
  });
});
