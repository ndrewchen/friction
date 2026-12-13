import type { HurdleStep } from "@friction/engine";

const CSS = `
:host { all: initial; }
.backdrop {
  position: fixed; inset: 0; display: grid; place-items: center; padding: 24px;
  background: #f6f5f2; color: #1d1d1b;
  font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
}
@media (prefers-color-scheme: dark) { .backdrop { background: #1b1b1a; color: #ecebe8; } }
.card { width: min(480px, 100%); display: grid; gap: 16px; }
.label { font-size: 12px; letter-spacing: .08em; text-transform: uppercase; opacity: .6; }
h1 { font-size: 26px; line-height: 1.25; margin: 0; font-weight: 600; }
p { margin: 0; }
.big { font-size: 48px; font-variant-numeric: tabular-nums; font-weight: 600; }
.phrase { font-family: ui-monospace, monospace; padding: 10px 12px; border-radius: 8px; background: rgba(127,127,127,.15);
  user-select: none; -webkit-user-select: none; overflow-wrap: anywhere; }
textarea, input { font: inherit; padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(127,127,127,.5);
  background: transparent; color: inherit; width: 100%; box-sizing: border-box; }
textarea { min-height: 96px; resize: vertical; }
.actions { display: flex; gap: 12px; justify-content: space-between; align-items: center; }
button { font: inherit; padding: 8px 16px; border-radius: 8px; border: 1px solid transparent; cursor: pointer; }
button.primary { background: #1d1d1b; color: #f6f5f2; }
@media (prefers-color-scheme: dark) { button.primary { background: #ecebe8; color: #1b1b1a; } }
button.quiet { background: transparent; color: inherit; border-color: rgba(127,127,127,.5); }
button:disabled { opacity: .4; cursor: default; }
.progress { font-size: 13px; opacity: .6; }
`;

export interface HurdleRun {
  ruleIds: string[];
  steps: HurdleStep[];
}

export interface Overlay {
  block(key: string, message: string | undefined, ruleId: string): void;
  hurdles(key: string, run: HurdleRun, onCleared: (answers: string[]) => void | Promise<void>): void;
  clear(): void;
}

function el<T extends HTMLElement = HTMLElement>(tag: string, props: Record<string, unknown> = {}, ...children: (Node | string)[]): T {
  const node = Object.assign(document.createElement(tag), props) as T;
  node.append(...children);
  return node;
}

function leave() {
  if (history.length > 1) history.back();
  else location.replace("about:blank");
}

const RANDOM_CHARS = "abcdefghjkmnpqrstuvwxyz23456789";
function randomText(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => RANDOM_CHARS[b % RANDOM_CHARS.length]).join("");
}

export function createOverlay(): Overlay {
  let host: HTMLElement | null = null;
  let card: HTMLElement | null = null;
  let showing: string | null = null;
  let cancelRun: (() => void) | null = null;
  const scrollLock = el("style", { textContent: "html, body { overflow: hidden !important; }" });

  function mount(key: string): HTMLElement {
    cancelRun?.();
    cancelRun = null;
    showing = key;
    if (!host) {
      host = el("friction-overlay");
      host!.setAttribute("style", "all: initial; position: fixed; inset: 0; z-index: 2147483647;");
      const root = host!.attachShadow({ mode: "open" });
      card = el("main", { className: "card" });
      card.setAttribute("role", "dialog");
      card.setAttribute("aria-modal", "true");
      root.append(el("style", { textContent: CSS }), el("div", { className: "backdrop" }, card));
    }
    // Attached to <html>, outside <body>, so page styles and body filters don't reach it.
    if (!host.isConnected) document.documentElement.append(host);
    if (!scrollLock.isConnected) document.documentElement.append(scrollLock);
    for (const media of document.querySelectorAll<HTMLMediaElement>("video, audio")) media.pause();
    card!.replaceChildren();
    return card!;
  }

  function header(ruleId: string) {
    return el("div", { className: "label", textContent: `friction · ${ruleId}` });
  }

  function runStep(card: HTMLElement, step: HurdleStep, progress: string, signal: AbortSignal): Promise<string | null> {
    return new Promise((resolve) => {
      const next = el<HTMLButtonElement>("button", { className: "primary", textContent: "Continue", disabled: true });
      const actions = el("div", { className: "actions" }, el("button", { className: "quiet", textContent: "Go back", onclick: leave }), next);
      next.onclick = () => resolve(answer());
      let answer = (): string | null => null;

      if ("wait" in step) {
        // Counts down only while the tab is visible: waiting in a background tab doesn't count.
        let remaining = step.wait.seconds * 1000;
        const counter = el<HTMLDivElement>("div", { className: "big", textContent: String(step.wait.seconds) });
        card.append(el("h1", { textContent: "Take a breath." }), counter);
        let last = performance.now();
        const timer = setInterval(() => {
          const t = performance.now();
          if (document.visibilityState === "visible") remaining -= t - last;
          last = t;
          counter.textContent = String(Math.max(0, Math.ceil(remaining / 1000)));
          if (remaining <= 0) {
            clearInterval(timer);
            next.disabled = false;
            next.focus();
          }
        }, 200);
        signal.addEventListener("abort", () => clearInterval(timer));
      } else if ("ask" in step) {
        const min = step.ask.min_chars ?? 1;
        const input = el<HTMLTextAreaElement>("textarea", { placeholder: min > 1 ? `At least ${min} characters` : "" });
        input.oninput = () => (next.disabled = input.value.trim().length < min);
        answer = () => input.value.trim();
        card.append(el("h1", { textContent: step.ask.prompt }), input);
        queueMicrotask(() => input.focus());
      } else {
        const phrase = "text" in step.type ? step.type.text : randomText(step.type.random);
        const input = el<HTMLInputElement>("input", { autocomplete: "off", spellcheck: false });
        input.addEventListener("paste", (e) => e.preventDefault());
        input.addEventListener("drop", (e) => e.preventDefault());
        input.oninput = () => (next.disabled = input.value !== phrase);
        card.append(el("h1", { textContent: "Type this to continue." }), el("div", { className: "phrase", textContent: phrase }), input);
        queueMicrotask(() => input.focus());
      }
      if (progress) card.append(el("div", { className: "progress", textContent: progress }));
      card.append(actions);
    });
  }

  return {
    block(key, message, ruleId) {
      if (showing === key) return;
      const card = mount(key);
      card.append(
        header(ruleId),
        el("h1", { textContent: message || "This site is blocked right now." }),
        el("div", { className: "actions" }, el("button", { className: "quiet", textContent: "Go back", onclick: leave })),
      );
    },
    hurdles(key, run, onCleared) {
      if (showing === key) return;
      const card = mount(key);
      const controller = new AbortController();
      cancelRun = () => controller.abort();
      void (async () => {
        const answers: string[] = [];
        for (const [i, step] of run.steps.entries()) {
          if (controller.signal.aborted) return;
          card.replaceChildren(header(run.ruleIds.join(", ")));
          const progress = run.steps.length > 1 ? `Step ${i + 1} of ${run.steps.length}` : "";
          const answer = await runStep(card, step, progress, controller.signal);
          if (answer !== null) answers.push(answer);
        }
        if (!controller.signal.aborted) await onCleared(answers);
      })();
    },
    clear() {
      cancelRun?.();
      cancelRun = null;
      showing = null;
      host?.remove();
      scrollLock.remove();
    },
  };
}
