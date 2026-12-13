import { storage } from "@wxt-dev/storage";
import { emptyState, type Config, type Pass, type State, type Tracking } from "@friction/engine";
import type { BridgeStatus } from "@friction/relay-bridge";
import type { FrictionEvent } from "./events.ts";

// Storage layout (chrome.storage.local). Each key has a single writer, or is written whole and
// never read-modify-written, so concurrent writers cannot lose each other's updates:
//   config, counters, modes, tracking, events, relayStatus  service worker only (serialized)
//   pass:<uuid>                                               one key per pass; content scripts create them

export const DEFAULT_CONFIG: Config = { version: 1, rules: [] };

export const configItem = storage.defineItem<Config>("local:config", { fallback: DEFAULT_CONFIG });
export const countersItem = storage.defineItem<State["counters"]>("local:counters", { fallback: {} });
export const modesItem = storage.defineItem<State["modes"]>("local:modes", { fallback: {} });
export const trackingItem = storage.defineItem<Tracking | null>("local:tracking", { fallback: null });
export const eventsItem = storage.defineItem<FrictionEvent[]>("local:events", { fallback: [] });
export const relayStatusItem = storage.defineItem<{ status: BridgeStatus; since: number }>("local:relayStatus", {
  fallback: { status: "disconnected", since: 0 },
});

/** The relay's port. Fixed and known in advance (start the relay with the same --port); changeable for tests or clashes. */
export const DEFAULT_RELAY_PORT = 9333;
export const relayPortItem = storage.defineItem<number>("local:relayPort", { fallback: DEFAULT_RELAY_PORT });

export const PASS_PREFIX = "pass:";

/** Config and state from one storage read, so they are consistent with each other. */
export async function readSnapshot(): Promise<{ config: Config; state: State; passKeys: Map<Pass, string> }> {
  const all = await chrome.storage.local.get(null);
  const state = emptyState();
  const passKeys = new Map<Pass, string>();
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith(PASS_PREFIX)) {
      state.passes.push(value as Pass);
      passKeys.set(value as Pass, key);
    }
  }
  state.counters = (all.counters as State["counters"]) ?? {};
  state.modes = (all.modes as State["modes"]) ?? {};
  state.tracking = (all.tracking as Tracking | null) ?? null;
  return { config: (all.config as Config) ?? DEFAULT_CONFIG, state, passKeys };
}

/** A random key. Not crypto.randomUUID(): content scripts on http:// pages are not a secure context. */
export function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function addPass(pass: Pass): Promise<void> {
  await chrome.storage.local.set({ [`${PASS_PREFIX}${randomId()}`]: pass });
}

/** True for keys whose change can alter a page's decision. */
export const affectsDecisions = (key: string) =>
  key === "config" || key === "counters" || key === "modes" || key === "tracking" || key.startsWith(PASS_PREFIX);
