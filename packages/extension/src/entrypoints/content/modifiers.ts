import type { ModifierStep } from "@friction/engine";

const BADGE_CSS = `
:host { all: initial; }
.badge { position: fixed; right: 16px; bottom: 16px; max-width: 320px; padding: 8px 12px; border-radius: 10px;
  background: rgba(29,29,27,.88); color: #f6f5f2; font: 13px/1.4 system-ui, -apple-system, sans-serif;
  box-shadow: 0 4px 16px rgba(0,0,0,.2); pointer-events: none; display: grid; gap: 2px; }
.timer { font-variant-numeric: tabular-nums; font-weight: 600; }
`;

export function formatSeconds(total: number): string {
  const s = Math.max(0, Math.floor(total));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export interface Modifiers {
  /** `timerValue(name)` gives the current value of a timer: "visit" or a counter name. */
  apply(steps: ModifierStep[], timerValue: (timer: string) => string): void;
}

export function createModifiers(): Modifiers {
  // CSS rules also cover elements the page adds later, so no DOM watching is needed for `hide`.
  const style = document.createElement("style");
  let badgeHost: HTMLElement | null = null;
  let badge: HTMLElement | null = null;
  let tick: ReturnType<typeof setInterval> | undefined;
  let lastCss = "";

  return {
    apply(steps, timerValue) {
      const hide = steps.flatMap((s) => ("hide" in s ? s.hide.selectors : []));
      const grayscale = Math.max(0, ...steps.map((s) => ("style" in s ? (s.style.grayscale ?? 0) : 0)));
      const blur = Math.max(0, ...steps.map((s) => ("style" in s ? (s.style.blur ?? 0) : 0)));
      const rules: string[] = [];
      // One rule per selector: an invalid selector then only drops its own rule.
      for (const sel of hide) rules.push(`${sel} { display: none !important; }`);
      if (grayscale || blur) rules.push(`body { filter: grayscale(${grayscale}) blur(${blur}px) !important; }`);
      const css = rules.join("\n");
      if (css !== lastCss) {
        style.textContent = css;
        lastCss = css;
      }
      if (css && !style.isConnected) document.documentElement.append(style);
      if (!css) style.remove();

      const shows = steps.flatMap((s) => ("show" in s ? [s.show] : []));
      clearInterval(tick);
      if (!shows.length) {
        badgeHost?.remove();
        return;
      }
      if (!badgeHost) {
        badgeHost = document.createElement("friction-badge");
        const root = badgeHost.attachShadow({ mode: "open" });
        badge = document.createElement("div");
        badge.className = "badge";
        root.append(Object.assign(document.createElement("style"), { textContent: BADGE_CSS }), badge);
      }
      if (!badgeHost.isConnected) document.documentElement.append(badgeHost);
      const render = () => {
        badge!.replaceChildren(
          ...shows.flatMap((s) => [
            ...(s.banner ? [Object.assign(document.createElement("div"), { textContent: s.banner })] : []),
            ...(s.timer ? [Object.assign(document.createElement("div"), { className: "timer", textContent: timerValue(s.timer) })] : []),
          ]),
        );
      };
      render();
      if (shows.some((s) => s.timer)) tick = setInterval(render, 1000);
    },
  };
}
