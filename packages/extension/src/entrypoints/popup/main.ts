import { counterValue, modeActive, ruleKind } from "@friction/engine";
import { formatSeconds } from "../content/modifiers.ts";
import { sendMessage } from "../../lib/messaging.ts";
import { readSnapshot, relayStatusItem } from "../../lib/store.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const li = (...children: (Node | string)[]) => {
  const item = document.createElement("li");
  item.append(...children);
  return item;
};
const span = (text: string, className = "") => Object.assign(document.createElement("span"), { textContent: text, className });
const empty = (text: string) => Object.assign(li(text), { className: "empty" });

let editorDirty = false;

async function render() {
  const [{ config, state }, relay] = await Promise.all([readSnapshot(), relayStatusItem.getValue()]);
  const now = Date.now();

  const pill = $("relay");
  pill.textContent = relay.status === "connected" ? "agent connected" : "no agent connected";
  pill.className = `pill ${relay.status}`;

  const modes = Object.entries(config.modes ?? {});
  $("modes").replaceChildren(
    ...(modes.length
      ? modes.map(([name, mode]) => {
          const active = modeActive(config, state, name, now);
          const manualUntil = state.modes[name]?.until;
          const meta = active ? (manualUntil && manualUntil > now ? `on until ${new Date(manualUntil).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "on (scheduled)") : "off";
          const control = document.createElement("span");
          if (manualUntil && manualUntil > now) {
            const stop = Object.assign(document.createElement("button"), { textContent: "Stop" });
            stop.onclick = () => void sendMessage("stopMode", { name }).then(render);
            control.append(stop);
          } else {
            const select = document.createElement("select");
            for (const d of ["30m", "1h", "2h", "4h"]) select.append(new Option(`for ${d}`, d));
            const start = Object.assign(document.createElement("button"), { textContent: "Start" });
            start.onclick = () => void sendMessage("startMode", { name, for: select.value }).then(render);
            control.append(select, " ", start);
          }
          return li(span(name), span(mode.description ? `${meta} · ${mode.description}` : meta, "meta"), control);
        })
      : [empty("No modes")]),
  );

  const counters = Object.entries(config.counters ?? {});
  $("counters").replaceChildren(
    ...(counters.length
      ? counters.map(([name, c]) => {
          const v = counterValue(config, state, name, now);
          return li(span(name), span(`${c.measure === "time" ? formatSeconds(v) : `${Math.floor(v)} visits`} · resets ${c.reset}`, "meta"));
        })
      : [empty("No counters")]),
  );

  $("rules").replaceChildren(
    ...(config.rules.length
      ? config.rules.map((r) => li(span(r.id), span(`${ruleKind(r)}${r.enabled === false ? " · disabled" : ""}`, "meta")))
      : [empty("No rules yet. Ask your agent to add some.")]),
  );

  if (!editorDirty) $<HTMLTextAreaElement>("editor").value = JSON.stringify(config, null, 2);
}

$("editor").addEventListener("input", () => (editorDirty = true));
$("save").addEventListener("click", async () => {
  const message = $("message");
  let parsed: unknown;
  try {
    parsed = JSON.parse($<HTMLTextAreaElement>("editor").value);
  } catch (err) {
    message.className = "error";
    message.textContent = `Not valid JSON: ${(err as Error).message}`;
    return;
  }
  const result = await sendMessage("setConfig", { config: parsed });
  if (result.ok) {
    editorDirty = false;
    message.className = "";
    message.textContent = "Saved.";
  } else {
    message.className = "error";
    message.textContent = result.errors.map((e) => `${e.path || "/"}: ${e.message}`).join("\n");
  }
  await render();
});

chrome.storage.onChanged.addListener(() => void render());
setInterval(() => void render(), 1000);
void render();
