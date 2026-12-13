# Config primitives

friction blocks sites or adds friction to them, and is fully configurable by an AI agent over MCP.
This document defines the configuration model. The machine-readable version is
[`schema/config.schema.json`](../schema/config.schema.json); a worked example is
[`examples/example.config.json`](../examples/example.config.json).

## Design principles

1. **Few primitives, many uses.** A handful of concepts cover hard blocks, delays, budgets, focus sessions and feed-hiding.
2. **Rules only add friction.** There are no "allow" rules, no global exceptions and no negation in conditions.
   Adding a rule can never make anything looser, so rules compose predictably.
3. **One document.** The whole config is a single JSON document. Every change applies instantly.
4. **Checkable.** Agents use `friction_test` (`url`, optional `at`) to see exactly what would happen on a page and which rules cause it.

## Overview

```
config
├── rules[]      match + when + do + pass
├── counters{}   usage tracking (time or visits) referenced by rules
└── modes{}      named on/off states referenced by rules
```

```json
{
  "version": 1,
  "rules": [ { "id": "...", "match": {}, "when": {}, "do": [], "pass": {} } ],
  "counters": { "<name>": { "match": {}, "measure": "time", "reset": "daily" } },
  "modes": { "<name>": { "schedule": [] } }
}
```

## Common value formats

| Format | Syntax | Examples |
|---|---|---|
| Duration | integer + unit `s`, `m`, `h` | `"30s"`, `"10m"`, `"2h"` |
| Day | `mon` `tue` `wed` `thu` `fri` `sat` `sun`, or `weekdays`, `weekends`, `daily` | `["weekdays"]`, `["sat", "sun"]` |
| Time range | `HH:MM-HH:MM`, 24-hour, local time. End before start wraps past midnight | `"09:00-17:00"`, `"22:00-06:00"` |
| Name / id | lowercase letters, digits, `-` | `"no-social-workday"` |

---

## ① Rule

```json
{
  "id": "reddit-friction",
  "description": "Slow down reddit visits",
  "enabled": true,
  "match": { "sites": ["reddit.com"] },
  "when":  { "schedule": [{ "days": ["weekdays"], "time": "09:00-17:00" }] },
  "do":    [{ "wait": { "seconds": 10 } }, { "ask": { "prompt": "What are you looking for?" } }],
  "pass":  { "for": "10m" }
}
```

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Unique, stable identifier |
| `description` | no | Human/agent-readable intent |
| `enabled` | no (default `true`) | Disabled rules are ignored |
| `match` | yes | Which pages the rule applies to |
| `when` | no | Conditions; omitted means always |
| `do` | yes | Ordered steps |
| `pass` | no | What clearing the rule's hurdles grants |

Rule **order matters** only for running hurdles (earlier rules' hurdles run first).

### Rule kinds (derived, never stored)

A rule's kind follows from its steps. `friction_get_config` reports it alongside the config.

| Kind | Contains | Effect |
|---|---|---|
| Gate | `block` | Stops the visit |
| Hurdle | `wait`, `ask`, `type` | Visit continues after the hurdles are cleared |
| Modifier | only `hide`, `style`, `show` | Changes the page, never stops it |

---

## ② `match`: which pages

```json
{
  "sites": ["reddit.com", "youtube.com/shorts/*"],
  "except": ["reddit.com/r/learnprogramming/*"],
  "keywords": ["breaking news"]
}
```

| Field | Meaning |
|---|---|
| `sites` | Site patterns (below) |
| `except` | Site patterns excluded from this rule. Always wins over `sites` and `keywords` |
| `keywords` | Case-insensitive substrings matched against the page URL or title |

A page matches when (**any `sites` pattern matches** or **any keyword matches**) and **no `except` pattern matches**.
At least one of `sites` or `keywords` is required.

**Site pattern rules**

- `domain` matches that domain **and all its subdomains**: `reddit.com` matches `www.reddit.com` and `old.reddit.com`.
- An optional path is a **prefix**: `youtube.com/shorts` matches `youtube.com/shorts/abc`.
- `*` matches any run of characters, in the domain or the path: `youtube.com/*/community`.
- `*` alone matches every page.
- Scheme (`http`/`https`), query string and fragment are ignored.

---

## ③ `when`: conditions

All listed conditions must hold. Omit `when` for an always-on rule.

```json
{
  "schedule": [{ "days": ["weekdays"], "time": "09:00-17:00" }],
  "mode": "focus",
  "counter": { "name": "news", "reached": "20m" }
}
```

| Field | Holds when |
|---|---|
| `schedule` | The current local time is inside **any** of the listed windows. A window with no `time` covers the whole day; with no `days` it covers every day |
| `mode` | The named mode is active |
| `counter` | The named counter's current value is **at least** `reached`. Use a duration for `time` counters and an integer for `visits` counters |

---

## ④ `do`: steps

An ordered list. Each step is an object with exactly one key.

| Kind | Step | Parameters | Effect |
|---|---|---|---|
| Gate | `block` | `message?` | Shows the block page instead of the site |
| Hurdle | `wait` | `seconds`, `grow?` | Countdown before continuing |
| Hurdle | `ask` | `prompt`, `min_chars?` (default 1) | User types a reason; it is logged |
| Hurdle | `type` | `text` **or** `random` | User types an exact phrase, or `random` N generated characters |
| Modifier | `hide` | `selectors` | Removes elements matching CSS selectors, continuously (including content loaded later) |
| Modifier | `style` | `grayscale?` (0-1), `blur?` (px) | Visual degradation of the page |
| Modifier | `show` | `timer?`, `banner?` | Overlay while browsing: `timer` is `"visit"` (time on this visit) or a counter name; `banner` is text |

**`wait.grow`**: makes the wait longer each time.

```json
{ "wait": { "seconds": 5, "grow": { "add": 5, "max": 60, "counter": "reddit-visits" } } }
```

Effective wait = `seconds + add × value`, capped at `max`. `value` is the named counter's current value if
`counter` is given (it must be a `visits` counter), otherwise the number of times this rule has been passed since local midnight.

Examples:

```json
[{ "block": { "message": "Back to work." } }]
[{ "wait": { "seconds": 15 } }, { "type": { "random": 30 } }]
[{ "hide": { "selectors": ["ytd-reel-shelf-renderer", "#related"] } }, { "style": { "grayscale": 1 } }]
[{ "show": { "timer": "news", "banner": "You set a 20 minute news budget" } }]
```

---

## ⑤ `pass`: what clearing hurdles grants

```json
{ "for": "10m", "scope": "site" }
```

| Field | Default | Meaning |
|---|---|---|
| `for` | until the visit ends | How long access lasts before the rule's hurdles run again |
| `scope` | `site` | `site`: the pass covers the hostname that was visited. `rule`: it covers every page the rule matches |

Only allowed on rules with hurdles. Without `for`, the pass lasts for the visit: it covers only the tab it was
granted in, and ends when that tab leaves the pages it covers, closes, or the browser restarts.

---

## ⑥ Counters

Track usage across one or more sites. Defined once, referenced by any number of rules.

```json
"counters": {
  "news": {
    "match": { "sites": ["nytimes.com", "cnn.com"] },
    "measure": "time",
    "reset": "daily"
  }
}
```

| Field | Values | Meaning |
|---|---|---|
| `match` | same as rule `match` | Which pages count |
| `measure` | `time`, `visits` | `time`: seconds a matching page is the active tab of the focused window while the user is active (not idle for 60s; a stretch over 2 minutes without a check-in counts as 2 minutes, so a sleeping computer doesn't spend the budget). `visits`: number of visits, where a visit starts when a tab arrives at a matching page from a non-matching one (reloads and in-site navigation don't count) |
| `reset` | `hourly`, `daily`, `weekly` | When the value returns to zero (local time; weeks start Monday) |

---

## ⑦ Modes

Named on/off states, for focus sessions and lockdowns.

```json
"modes": {
  "focus":    { "description": "Morning deep work", "schedule": [{ "days": ["weekdays"], "time": "09:00-12:00" }] },
  "lockdown": { "description": "Started manually" }
}
```

A mode is active while its `schedule` says so, **or** while a manual activation (`friction_start_mode` with a name and duration) is running.
`friction_stop_mode` ends a manual activation; it does not override the schedule.

---

## Evaluation: several rules on one page

For each page, collect every enabled rule whose `match` and `when` both hold. Then:

1. **Any `block` → the page is blocked.** Nothing else runs.
2. Otherwise **hurdles run in rule order**, skipping rules that have a valid pass. After all are cleared, each rule's pass is granted; the page stays open until the **shortest** pass expires, then the expired rules' hurdles run again.
3. **All modifiers apply together**, from every matching rule, regardless of passes.

## Live behavior

- Every config change applies **immediately**.
- Open tabs are **re-evaluated** whenever anything changes: a config edit, a mode starting or stopping, a counter
  reaching a threshold, a schedule boundary, a pass expiring. A tab that becomes gated gets an **overlay**; it is not reloaded.
- A pass belongs to a rule **and its version**. Editing a rule's `match`, `when`, `do` or `pass` cancels its passes. Editing `description` does not.
- Editing a counter's `match` keeps its current value; changing `measure` or `reset` resets it to zero.

## MCP tools

The tool list (all prefixed `friction_`) and how agents reach them are in [`architecture.md`](architecture.md#mcp-tools).
All writes are validated against the schema plus cross-references (unknown modes or counters, duplicate ids,
a `reached` value of the wrong kind), and errors come back with a JSON pointer to the problem.
