# Architecture

How the extension enforces the config described in [`primitives.md`](primitives.md), and how a local AI agent
configures it over MCP.

```
Claude Code / Cursor / any MCP client
   │ MCP over stdio (the agent starts the relay)
   ▼
@mcp-b/webmcp-local-relay  --port 9333 --widget-origin chrome-extension://<id>
   ▲ WebSocket on 127.0.0.1:9333, opened by the extension
   │
service worker ─ packages/extension/src/entrypoints/background.ts
   ├─ relay bridge (packages/relay-bridge): serves the friction_* tools
   ├─ the only writer of config, counters, modes and the event log (writes run one at a time)
   └─ counts time and visits (tab, window, idle and navigation events + a 1-minute alarm)
        │ chrome.storage.local + storage.onChanged
        ▼
content script in every page ─ packages/extension/src/entrypoints/content/
   └─ engine.evaluate → block or hurdle overlay (writes passes itself) · hide / style / show
```

## Packages

| Package | What it is | Depends on browser APIs |
|---|---|---|
| [`engine`](../packages/engine) | Pure decision logic: site matching, schedules, modes, counters, passes, `evaluate`, `nextChange`, validation | No |
| [`relay-bridge`](../packages/relay-bridge) | Serves MCP tools from an extension's service worker through `@mcp-b/webmcp-local-relay`. Generic: knows nothing about friction | WebSocket; `./chrome` uses `chrome.alarms` and `chrome.runtime` |
| [`extension`](../packages/extension) | The MV3 extension, built with WXT | Yes |

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Where the config lives | `chrome.storage.local` | Agents edit it through tools; every open tab sees changes through `storage.onChanged` |
| Enforcement | Content script on every page, injected at `document_start` | Chrome injects it whether or not the service worker is running; it can show overlays and re-check without reloading |
| Decisions | One pure function, `evaluate(config, state, page, now)` | Unit-testable; the same code enforces and answers `friction_test` |
| Agent connection | The extension dials a fixed localhost port served by `@mcp-b/webmcp-local-relay` | The relay already is an MCP server, shares one port between several agents, and updates tool lists live |
| Validation | `@cfworker/json-schema` plus cross-reference checks | Validates without generating code, so it runs under the extension's Content Security Policy |
| Libraries | WXT, `@wxt-dev/storage`, `@webext-core/messaging` | Maintained building blocks instead of hand-rolled plumbing |

## Connecting to agents

The relay cannot wake a stopped service worker, so the extension keeps the connection up itself, using only
patterns Chrome documents:

| Concern | Behaviour |
|---|---|
| Relay lifetime | A relay normally runs only while an agent does. `packages/extension/scripts/relay-service.mjs` runs one on its own (no MCP side, so it doesn't exit when its input closes or its parent goes); agents' relays find the port taken and join it as clients, and the first client takes over if it stops |
| Port | One fixed port (9333 by default, stored as `relayPort`; changing it reconnects at once), no discovery. Chrome throttles WebSocket attempts after repeated failures, so probing a range of ports makes every attempt slow, including the one to the live port. A second agent's relay finds the first on 9333 and shares it |
| Identity check | The relay must answer with `server-hello` from `webmcp-local-relay`; anything else on the port is refused |
| Handshake | `hello` with a stable source id (random, kept in storage) and the extension's origin → `hello/accepted` → `tools/list` |
| Staying alive | A message at least every 20 seconds while connected (Chrome 116+ keeps a worker with recent WebSocket traffic running): an unsolicited `pong` on a timer, plus answers to the relay's pings |
| Reconnecting | Retries after 1, 2, 3, 5, 10, then every 15 seconds while the worker runs. Timers die with the worker, so a 30-second `chrome.alarms` alarm (re-created on every start if missing) wakes a stopped worker to reconnect. Also on install, browser startup and every worker start. While disconnected, switching tabs or a page starting to load tries at once (these events wake a stopped worker), since the relay usually starts with an agent session while the worker sleeps |
| Dead connections | A socket that has heard nothing for 60 seconds (the relay pings every 15) is abandoned at once and replaced. Closing it politely is not enough: with a frozen peer, `close()` can stay in "closing" indefinitely |
| Rejection | If the relay rejects the source (origin not allowed), retry only at the slowest interval |
| Listeners | Registered synchronously at the top level of the worker, so the event that woke it is never missed |

`--widget-origin` restricts sources to the extension's origin. It stops web pages from posing as the
extension (browsers set `Origin` and pages cannot change it); it does not stop other local programs, which can
already act as the user.

## Storage

| Key | Contents | Written by |
|---|---|---|
| `config` | The config document | Worker (tools, popup) |
| `pass:<random id>` | One pass each: rule id + version, scope, host, expiry or tab | Content scripts create; worker prunes |
| `counters` | Value and period per counter | Worker |
| `modes` | Manual activations: end time per mode | Worker |
| `tracking` | Page being timed and when the segment started | Worker |
| `events` | Last 1000 events: blocks, hurdles shown and passed, `ask` answers, config and mode changes and who made them | Worker |
| `relayStatus` | Connection status, for the popup | Worker |
| `relayPort` | The relay's port, if not 9333 (tests use another port so they never meet a running agent's relay) | Set by hand or by tests |

No key is read-modify-written by more than one context: passes get one key each, and the worker runs its own
updates one at a time. Concurrent writers cannot lose each other's updates.

Content scripts see the live timed segment through `tracking`, so a time budget blocks the moment it runs out,
without waiting for the worker.

## Flows

**Opening a page:** Chrome injects the content script → the page stays hidden until the first decision →
`evaluate` → block overlay, hurdle overlay, or modifiers. A timer re-evaluates at `nextChange` (schedule
boundary, pass or mode expiry, counter reset, budget running out).

**Clearing hurdles:** the overlay runs `wait` (counting only while the tab is visible), `ask` and `type` (paste
disabled) in rule order → the content script writes one `pass:` key per rule → every tab re-evaluates.

**Agent changes a rule:** agent → relay → `invoke friction_upsert_rule` → the worker validates and writes
`config` → every open tab re-evaluates and shows or removes overlays without reloading.

## MCP tools

| Tool | Does |
|---|---|
| `friction_get_schema` | The config JSON Schema |
| `friction_get_config` | The config, plus each rule's kind |
| `friction_set_config` | Replace the whole config |
| `friction_upsert_rule` / `friction_delete_rule` | Change one rule; `before` controls order |
| `friction_set_counter` / `friction_set_mode` | Define, replace or delete (`null`) a counter or mode |
| `friction_start_mode` / `friction_stop_mode` | Manual mode control |
| `friction_test` | `{ url, title?, at? }` → outcome, the rules behind it, and when it next changes |
| `friction_get_stats` | Counter values, active modes and passes, recent events |
| `friction_reload` | Restart the extension from its files on disk, e.g. after a rebuild; config and state are kept |

Every write is validated first and accepts `dry_run`; nothing is saved when validation fails.

## Permissions

`storage`, `unlimitedStorage`, `alarms`, `tabs`, `webNavigation`, `idle`, and host access to all sites (for the
content script). No `nativeMessaging`, `debugger` or `management`.

## Tests

| Suite | Covers |
|---|---|
| `packages/engine` (vitest) | Matching, schedules (including midnight wrap and DST), counters, passes and rule versions, evaluation order, `nextChange`, validation |
| `packages/relay-bridge` (vitest) | Protocol and connection policy against a scripted socket (fixed port, one socket at a time, backoff, keepalive, abandoning silent sockets, cancellation); then against the real relay: tool calls, origin rejection, reconnecting after a relay restart |
| `packages/extension` (vitest) | MCP tools against in-memory storage; time and visit counting |
| `packages/extension/e2e` (Playwright) | The built extension in Chromium with a real relay, driven over MCP: live blocking without reloads, hurdles and passes, modifiers, budgets, modes, relay restarts, a stopped service worker |
