/// <reference types="chrome" />
import type { RelayBridge } from "./bridge.ts";

export interface KeepConnectedOptions {
  /** Alarm name; must not clash with the extension's other alarms. */
  alarmName?: string;
  /** Chrome's minimum is 0.5 (30s), which bounds reconnect time after the worker has stopped. */
  periodInMinutes?: number;
}

/**
 * Keep the bridge connected across service worker restarts, using Chrome's documented patterns:
 * listeners registered synchronously, an alarm (re-created if missing on every start) that wakes a
 * stopped worker to reconnect, and connect attempts on install, browser startup and worker start.
 *
 * While disconnected, tab activity (switching tabs, a page starting to load) also tries at once.
 * Those events wake a stopped worker, so a relay that starts while the user is browsing is found
 * within moments instead of at the next alarm, up to 30 seconds later.
 *
 * Call it synchronously at the top level of the service worker, before any `await`.
 */
export function keepConnected(bridge: RelayBridge, options: KeepConnectedOptions = {}): void {
  const alarmName = options.alarmName ?? "relay-bridge";
  const periodInMinutes = options.periodInMinutes ?? 0.5;

  const ensureAlarm = async () => {
    const existing = await chrome.alarms.get(alarmName);
    if (!existing || existing.periodInMinutes !== periodInMinutes) {
      await chrome.alarms.create(alarmName, { periodInMinutes });
    }
  };

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === alarmName) void bridge.check();
  });
  chrome.runtime.onInstalled.addListener(() => {
    void ensureAlarm();
    void bridge.connect();
  });
  chrome.runtime.onStartup.addListener(() => {
    void ensureAlarm();
    void bridge.connect();
  });
  const retryIfDisconnected = () => {
    if (bridge.status() === "disconnected") void bridge.check();
  };
  chrome.tabs.onActivated.addListener(retryIfDisconnected);
  chrome.tabs.onUpdated.addListener((_tabId, change) => {
    if (change.status === "loading") retryIfDisconnected();
  });

  void ensureAlarm();
  void bridge.connect();
}

/** A random id kept in storage.local, so the relay sees the same source across reconnects. */
export async function persistentSourceId(key = "relayBridgeSourceId"): Promise<string> {
  const stored = (await chrome.storage.local.get(key))[key];
  if (typeof stored === "string") return stored;
  const id = `ext-${crypto.randomUUID()}`;
  await chrome.storage.local.set({ [key]: id });
  return id;
}
