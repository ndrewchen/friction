import { defineContentScript } from "wxt/utils/define-content-script";
import { counterValue, evaluate, grantPass, nextChange, ruleVersion, type Config, type State } from "@friction/engine";
import { sendMessage } from "../../lib/messaging.ts";
import { addPass, affectsDecisions, readSnapshot } from "../../lib/store.ts";
import { createModifiers, formatSeconds } from "./modifiers.ts";
import { createOverlay } from "./overlay.ts";

export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_start",
  async main(ctx) {
    // Hide the page until the first decision, so blocked content never flashes on screen.
    const cloak = document.createElement("style");
    cloak.textContent = "html { visibility: hidden !important; }";
    document.documentElement.append(cloak);

    const overlay = createOverlay();
    const modifiers = createModifiers();
    const visitStart = Date.now();
    let config: Config | null = null;
    let state: State | null = null;
    let tabId: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lastTitle = "";
    let lastUrl = "";
    const logged = new Set<string>();

    const logOnce = (key: string, event: Parameters<typeof sendMessage<"logEvent">>[1]) => {
      if (logged.has(key)) return;
      logged.add(key);
      void sendMessage("logEvent", event).catch(() => {});
    };

    /** This tab's id, from the service worker. Undefined if it doesn't answer within a second. */
    function whoami(): Promise<number | undefined> {
      const timeout = new Promise<undefined>((r) => setTimeout(r, 1000, undefined));
      return Promise.race([sendMessage("whoami", undefined).catch(() => undefined), timeout]);
    }

    function apply() {
      if (!config || !state || ctx.isInvalid) return;
      const now = Date.now();
      lastTitle = document.title;
      lastUrl = location.href;
      const page = { url: location.href, title: document.title, ...(tabId === undefined ? {} : { tabId }) };
      const decision = evaluate(config, state, page, now);

      if (decision.blocked) {
        const { ruleId, message } = decision.blocked;
        overlay.block(`block:${ruleId}`, message, ruleId);
        logOnce(`blocked:${ruleId}:${page.url}`, { type: "blocked", ruleId, url: page.url });
      } else if (decision.hurdles.length) {
        const rules = decision.hurdles.map((h) => h.rule);
        const key = `hurdles:${rules.map((r) => `${r.id}@${ruleVersion(r)}`).join(",")}`;
        const shownKey = `${key}:${page.url}`;
        overlay.hurdles(key, { ruleIds: rules.map((r) => r.id), steps: decision.hurdles.flatMap((h) => h.steps) }, async (answers) => {
          // The overlay outlives this evaluation (it keeps running while the same rules apply), so
          // describe the page as it is now: the URL may have changed and the tab id may have arrived.
          tabId ??= await whoami();
          const cleared = { url: location.href, title: document.title, ...(tabId === undefined ? {} : { tabId }) };
          const at = Date.now();
          // Each pass is its own storage key: no read-modify-write, so tabs can't overwrite each other.
          await Promise.all(rules.map((r) => addPass(grantPass(r, cleared, at))));
          for (const r of rules)
            void sendMessage("logEvent", { type: "hurdle-passed", ruleId: r.id, url: cleared.url, answers }).catch(() => {});
        });
        for (const r of rules) logOnce(`${shownKey}:${r.id}`, { type: "hurdle-shown", ruleId: r.id, url: page.url });
      } else {
        overlay.clear();
      }

      const cfg = config;
      const st = state;
      modifiers.apply(
        decision.modifiers.map((m) => m.step),
        (name) => formatSeconds(name === "visit" ? (Date.now() - visitStart) / 1000 : counterValue(cfg, st, name, Date.now())),
      );

      clearTimeout(timer);
      const next = nextChange(config, state, page, now);
      if (next !== null) timer = setTimeout(apply, Math.min(Math.max(next - Date.now(), 50), 2 ** 31 - 1));
    }

    async function refresh() {
      ({ config, state } = await readSnapshot());
      apply();
    }

    const onStorage = (changes: Record<string, unknown>, area: string) => {
      if (area === "local" && Object.keys(changes).some(affectsDecisions)) void refresh();
    };
    chrome.storage.onChanged.addListener(onStorage);
    ctx.onInvalidated(() => {
      chrome.storage.onChanged.removeListener(onStorage);
      clearTimeout(timer);
    });
    // Single-page apps change the address and title without loading a new page (keyword rules match
    // titles too). Listen for both instead of polling.
    const recheck = () => (location.href !== lastUrl || document.title !== lastTitle) && apply();
    const nav = (window as unknown as { navigation?: EventTarget }).navigation;
    if (nav) ctx.addEventListener(nav as unknown as Window, "currententrychange" as keyof WindowEventMap, recheck);
    ctx.addEventListener(window, "popstate", recheck);
    const titleWatcher = new MutationObserver(recheck);
    const watchTitle = () => {
      const head = document.head ?? document.documentElement;
      titleWatcher.observe(head, { subtree: true, childList: true, characterData: true });
    };
    if (document.head) watchTitle();
    else ctx.addEventListener(document, "DOMContentLoaded", watchTitle);
    ctx.onInvalidated(() => titleWatcher.disconnect());

    try {
      [tabId] = await Promise.all([whoami(), refresh()]);
      apply();
    } finally {
      cloak.remove();
    }
  },
});
