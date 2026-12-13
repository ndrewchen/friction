import { defineBackground } from "wxt/utils/define-background";
import { matches, parseDuration, parseUrl, prunePasses, validateConfig, type Config, type Pass } from "@friction/engine";
import { createRelayBridge } from "@friction/relay-bridge";
import { keepConnected, persistentSourceId } from "@friction/relay-bridge/chrome";
import { MAX_EVENTS, type FrictionEvent } from "../lib/events.ts";
import { onMessage, type SaveResult } from "../lib/messaging.ts";
import {
  configItem,
  countersItem,
  eventsItem,
  modesItem,
  readSnapshot,
  relayPortItem,
  relayStatusItem,
  trackingItem,
} from "../lib/store.ts";
import { createTools } from "../lib/tools.ts";
import { addTrackedTime, countVisit } from "../lib/tracking.ts";

const TICK_ALARM = "tick";
const IDLE_SECONDS = 60;

export default defineBackground(() => {
  // Everything below registers listeners synchronously: a listener added after an `await` can miss
  // the event that woke the worker. No state lives only in memory; the worker may stop at any time.

  // ---- serialized writes ---------------------------------------------------------------------
  let queue: Promise<unknown> = Promise.resolve();
  /** Run read-modify-write updates one at a time. */
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
  };

  const logEvent = (event: Omit<FrictionEvent, "at">) =>
    serial(async () => {
      const events = await eventsItem.getValue();
      events.push({ at: Date.now(), ...event });
      await eventsItem.setValue(events.slice(-MAX_EVENTS));
    });

  const saveConfig = (config: Config, source: "agent" | "ui") =>
    serial(async () => {
      await configItem.setValue(config);
    }).then(() => logEvent({ type: "config-changed", source }));

  const setManualMode = (name: string, until: number | null, source: "agent" | "ui") =>
    serial(async () => {
      const modes = { ...(await modesItem.getValue()) };
      if (until === null) delete modes[name];
      else modes[name] = { until };
      await modesItem.setValue(modes);
    }).then(() => logEvent({ type: until === null ? "mode-stopped" : "mode-started", mode: name, source }));

  // ---- agents: MCP tools over the local relay --------------------------------------------------
  const bridge = createRelayBridge({
    port: () => relayPortItem.getValue(),
    title: "friction",
    origin: location.origin,
    sourceId: () => persistentSourceId(),
    tools: createTools({
      now: Date.now,
      getConfig: () => configItem.getValue(),
      saveConfig: (config) => saveConfig(config, "agent"),
      getState: async () => (await readSnapshot()).state,
      setManualMode: (name, until) => setManualMode(name, until, "agent"),
      recentEvents: async (limit) => (limit ? (await eventsItem.getValue()).slice(-limit) : []),
      // Let the result reach the agent before the worker goes away.
      reload: () => void setTimeout(() => chrome.runtime.reload(), 200),
    }),
    log: (message) => console.info(`[friction] ${message}`),
    onStatus: (status) => void relayStatusItem.setValue({ status, since: Date.now() }),
  });
  keepConnected(bridge, { alarmName: "relay" });
  relayPortItem.watch(() => void bridge.reconnect());

  // ---- messages from pages and the popup -------------------------------------------------------
  onMessage("whoami", ({ sender }) => sender.tab?.id);
  onMessage("logEvent", ({ data }) => void logEvent(data));
  onMessage("setConfig", async ({ data }): Promise<SaveResult> => {
    const result = validateConfig(data.config);
    if (!result.ok) return result;
    await saveConfig(result.config, "ui");
    return { ok: true };
  });
  onMessage("startMode", async ({ data }): Promise<SaveResult> => {
    const config = await configItem.getValue();
    if (!config.modes?.[data.name]) return { ok: false, errors: [{ path: "", message: `No mode "${data.name}"` }] };
    let ms: number;
    try {
      ms = parseDuration(data.for);
    } catch {
      return { ok: false, errors: [{ path: "", message: `Invalid duration "${data.for}"` }] };
    }
    await setManualMode(data.name, Date.now() + ms, "ui");
    return { ok: true };
  });
  onMessage("stopMode", async ({ data }): Promise<SaveResult> => {
    await setManualMode(data.name, null, "ui");
    return { ok: true };
  });

  // ---- time counters: the active tab of the focused window, while the user is active --------
  async function currentlyViewed(): Promise<string | null> {
    const [win, idle] = await Promise.all([
      chrome.windows.getLastFocused().catch(() => undefined),
      chrome.idle.queryState(IDLE_SECONDS),
    ]);
    if (!win?.focused || win.state === "minimized" || idle !== "active") return null;
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    return tab?.url && /^https?:/.test(tab.url) ? tab.url : null;
  }

  /** Bank the time since the last update, then start timing whatever is being viewed now. */
  const updateTracking = (reason: "event" | "tick" | "startup") =>
    serial(async () => {
      const now = Date.now();
      const [config, counters, tracking, viewing] = await Promise.all([
        configItem.getValue(),
        countersItem.getValue(),
        trackingItem.getValue(),
        currentlyViewed(),
      ]);
      // After a browser restart the previous segment's end is unknown: drop it.
      if (reason !== "startup") {
        const next = addTrackedTime(config, counters, tracking, now);
        if (next !== counters) await countersItem.setValue(next);
      }
      const timed = viewing && Object.values(config.counters ?? {}).some((c) => c.measure === "time") ? viewing : null;
      if (timed || tracking) await trackingItem.setValue(timed ? { url: timed, since: now } : null);
    });

  chrome.tabs.onActivated.addListener(() => void updateTracking("event"));
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (tab.active && change.url) void updateTracking("event");
  });
  chrome.windows.onFocusChanged.addListener(() => void updateTracking("event"));
  chrome.idle.setDetectionInterval(IDLE_SECONDS);
  chrome.idle.onStateChanged.addListener(() => void updateTracking("event"));

  // ---- visits counters and visit-long passes ---------------------------------------------------
  const tabUrls = storageSessionMap("tabUrls");

  async function onNavigate(tabId: number, url: string) {
    const from = await serial(async () => {
      const previous = await tabUrls.get(tabId);
      await tabUrls.set(tabId, url);
      return previous;
    });
    if (!/^https?:/.test(url)) return;
    await serial(async () => {
      const [config, counters] = await Promise.all([configItem.getValue(), countersItem.getValue()]);
      const next = countVisit(config, counters, from, url, Date.now());
      if (next !== counters) await countersItem.setValue(next);
    });
    await endVisitPasses(tabId, url);
  }

  /** A visit-long pass ends when its tab leaves the pages it covers. */
  async function endVisitPasses(tabId: number, url: string | null) {
    const { config, state, passKeys } = await readSnapshot();
    const host = url ? parseUrl(url)?.host : undefined;
    const ended = state.passes.filter((p) => {
      if (p.until !== null || p.tabId !== tabId) return false;
      if (!url) return true;
      const rule = config.rules.find((r) => r.id === p.ruleId);
      return !rule || !matches(rule.match, url) || (p.scope === "site" && p.host !== host);
    });
    if (ended.length) await chrome.storage.local.remove(ended.map((p) => passKeys.get(p)!));
  }

  chrome.webNavigation.onCommitted.addListener((d) => {
    if (d.frameId === 0) void onNavigate(d.tabId, d.url);
  });
  chrome.webNavigation.onHistoryStateUpdated.addListener((d) => {
    if (d.frameId === 0) void onNavigate(d.tabId, d.url);
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    void serial(() => tabUrls.delete(tabId));
    void endVisitPasses(tabId, null);
  });

  // ---- housekeeping ----------------------------------------------------------------------------
  async function prune() {
    const now = Date.now();
    const { config, state, passKeys } = await readSnapshot();
    const keep = new Set<Pass>(prunePasses(config, state.passes, now));
    const stale = state.passes.filter((p) => !keep.has(p)).map((p) => passKeys.get(p)!);
    if (stale.length) await chrome.storage.local.remove(stale);
    await serial(async () => {
      const modes = await modesItem.getValue();
      const live = Object.fromEntries(Object.entries(modes).filter(([, m]) => m.until > now));
      if (Object.keys(live).length !== Object.keys(modes).length) await modesItem.setValue(live);
    });
  }

  async function ensureTickAlarm() {
    if (!(await chrome.alarms.get(TICK_ALARM))) await chrome.alarms.create(TICK_ALARM, { periodInMinutes: 1 });
  }

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== TICK_ALARM) return;
    void updateTracking("tick");
    void prune();
  });
  chrome.runtime.onStartup.addListener(async () => {
    // Tab ids do not survive a browser restart, so neither do visit-long passes.
    const { state, passKeys } = await readSnapshot();
    const visitPasses = state.passes.filter((p) => p.until === null).map((p) => passKeys.get(p)!);
    if (visitPasses.length) await chrome.storage.local.remove(visitPasses);
    await updateTracking("startup");
  });
  chrome.runtime.onInstalled.addListener(() => void ensureTickAlarm());
  void ensureTickAlarm();
});

/** A small number → string map in storage.session (survives worker restarts, not browser restarts). */
function storageSessionMap(key: string) {
  const read = async () => ((await chrome.storage.session.get(key))[key] as Record<string, string> | undefined) ?? {};
  return {
    get: async (id: number) => (await read())[id],
    set: async (id: number, value: string) => chrome.storage.session.set({ [key]: { ...(await read()), [id]: value } }),
    delete: async (id: number) => {
      const map = await read();
      delete map[id];
      await chrome.storage.session.set({ [key]: map });
    },
  };
}
