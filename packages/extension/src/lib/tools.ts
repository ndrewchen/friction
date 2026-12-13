import {
  configSchema,
  counterValue,
  evaluate,
  modeActive,
  nextChange,
  parseDuration,
  passValid,
  ruleKind,
  validateConfig,
  type Config,
  type Counter,
  type Mode,
  type Rule,
  type State,
  type ValidationError,
} from "@friction/engine";
import type { Tool } from "@friction/relay-bridge";
import type { FrictionEvent } from "./events.ts";

export interface ToolDeps {
  now(): number;
  getConfig(): Promise<Config>;
  /** Persist a config that already passed validation. */
  saveConfig(config: Config): Promise<void>;
  getState(): Promise<State>;
  /** Start (until = epoch ms) or stop (null) a manual mode activation. */
  setManualMode(name: string, until: number | null): Promise<void>;
  recentEvents(limit: number): Promise<FrictionEvent[]>;
  /** Restart the extension from its files on disk. */
  reload(): void;
}

export class ToolError extends Error {}

function formatErrors(errors: ValidationError[]): string {
  return `Invalid config:\n${errors.map((e) => `  ${e.path || "/"}: ${e.message}`).join("\n")}`;
}

/** Validate, then save unless dry_run. Returns what an agent needs to see. */
async function commit(deps: ToolDeps, next: unknown, dryRun: unknown) {
  const result = validateConfig(next);
  if (!result.ok) throw new ToolError(formatErrors(result.errors));
  if (dryRun !== true) await deps.saveConfig(result.config);
  return { saved: dryRun !== true, config: result.config };
}

const str = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !v) throw new ToolError(`"${name}" is required`);
  return v;
};

const dryRunProp = { type: "boolean", description: "Validate and return the result without saving." };
const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

function describeUnit(counter: Counter): string {
  return counter.measure === "time" ? "seconds" : "visits";
}

export function createTools(deps: ToolDeps): Tool[] {
  return [
    {
      name: "friction_get_schema",
      description:
        "JSON Schema of the friction config. Rules match pages (sites, keywords) under conditions (schedule, mode, counter) and apply steps: block; hurdles wait/ask/type; modifiers hide/style/show.",
      inputSchema: object({}),
      execute: () => configSchema,
    },
    {
      name: "friction_get_config",
      description: "The current config, plus each rule's kind (gate, hurdle or modifier).",
      inputSchema: object({}),
      execute: async () => {
        const config = await deps.getConfig();
        return { config, ruleKinds: Object.fromEntries(config.rules.map((r) => [r.id, ruleKind(r)])) };
      },
    },
    {
      name: "friction_set_config",
      description: "Replace the whole config. Validated first; nothing is saved if it is invalid.",
      inputSchema: object({ config: { type: "object" }, dry_run: dryRunProp }, ["config"]),
      execute: (args) => commit(deps, args.config, args.dry_run),
    },
    {
      name: "friction_upsert_rule",
      description:
        "Add a rule, or replace the rule with the same id in place. New rules go last, or before the rule named in `before` (order decides which hurdles run first).",
      inputSchema: object({ rule: { type: "object" }, before: { type: "string" }, dry_run: dryRunProp }, ["rule"]),
      execute: async (args) => {
        const rule = args.rule as Rule;
        const config = await deps.getConfig();
        const rules = config.rules.filter((r) => r.id !== rule?.id);
        const existing = config.rules.findIndex((r) => r.id === rule?.id);
        if (existing !== -1 && args.before === undefined) rules.splice(existing, 0, rule);
        else {
          const at = typeof args.before === "string" ? rules.findIndex((r) => r.id === args.before) : -1;
          if (typeof args.before === "string" && at === -1) throw new ToolError(`No rule "${args.before}"`);
          rules.splice(at === -1 ? rules.length : at, 0, rule);
        }
        return commit(deps, { ...config, rules }, args.dry_run);
      },
    },
    {
      name: "friction_delete_rule",
      description: "Delete a rule by id. Use enabled: false via friction_upsert_rule to pause one instead.",
      inputSchema: object({ id: { type: "string" }, dry_run: dryRunProp }, ["id"]),
      execute: async (args) => {
        const id = str(args.id, "id");
        const config = await deps.getConfig();
        if (!config.rules.some((r) => r.id === id)) throw new ToolError(`No rule "${id}"`);
        return commit(deps, { ...config, rules: config.rules.filter((r) => r.id !== id) }, args.dry_run);
      },
    },
    {
      name: "friction_set_counter",
      description: "Define or replace a counter (time or visits on matching sites), or delete it with counter: null.",
      inputSchema: object({ name: { type: "string" }, counter: { type: ["object", "null"] }, dry_run: dryRunProp }, ["name", "counter"]),
      execute: async (args) => {
        const name = str(args.name, "name");
        const config = await deps.getConfig();
        const counters = { ...config.counters };
        if (args.counter === null) delete counters[name];
        else counters[name] = args.counter as Counter;
        return commit(deps, { ...config, counters }, args.dry_run);
      },
    },
    {
      name: "friction_set_mode",
      description: "Define or replace a mode (optionally with a schedule), or delete it with mode: null.",
      inputSchema: object({ name: { type: "string" }, mode: { type: ["object", "null"] }, dry_run: dryRunProp }, ["name", "mode"]),
      execute: async (args) => {
        const name = str(args.name, "name");
        const config = await deps.getConfig();
        const modes = { ...config.modes };
        if (args.mode === null) delete modes[name];
        else modes[name] = args.mode as Mode;
        return commit(deps, { ...config, modes }, args.dry_run);
      },
    },
    {
      name: "friction_start_mode",
      description: "Turn a mode on for a while, e.g. for: \"2h\". Restarting replaces the end time.",
      inputSchema: object({ name: { type: "string" }, for: { type: "string", pattern: "^[0-9]+(s|m|h)$" } }, ["name", "for"]),
      execute: async (args) => {
        const name = str(args.name, "name");
        if (!(await deps.getConfig()).modes?.[name]) throw new ToolError(`No mode "${name}"; define it with friction_set_mode`);
        let ms: number;
        try {
          ms = parseDuration(str(args.for, "for"));
        } catch {
          throw new ToolError(`"for" must be a duration like "30m" or "2h"`);
        }
        const until = deps.now() + ms;
        await deps.setManualMode(name, until);
        return { mode: name, activeUntil: new Date(until).toISOString() };
      },
    },
    {
      name: "friction_stop_mode",
      description: "End a manual mode activation. A mode's own schedule still applies.",
      inputSchema: object({ name: { type: "string" } }, ["name"]),
      execute: async (args) => {
        const name = str(args.name, "name");
        await deps.setManualMode(name, null);
        const [config, state] = await Promise.all([deps.getConfig(), deps.getState()]);
        return { mode: name, stillActive: modeActive(config, state, name, deps.now()) };
      },
    },
    {
      name: "friction_test",
      description:
        "What would happen on a page, and which rules cause it. Optionally at another time (ISO 8601, local time if no offset).",
      inputSchema: object({ url: { type: "string" }, title: { type: "string" }, at: { type: "string" } }, ["url"]),
      execute: async (args) => {
        const url = str(args.url, "url");
        const now = args.at === undefined ? deps.now() : Date.parse(str(args.at, "at"));
        if (Number.isNaN(now)) throw new ToolError(`"at" is not a date: ${String(args.at)}`);
        const [config, state] = await Promise.all([deps.getConfig(), deps.getState()]);
        const page = { url, ...(typeof args.title === "string" ? { title: args.title } : {}) };
        const d = evaluate(config, state, page, now);
        const next = nextChange(config, state, page, now);
        return {
          at: new Date(now).toISOString(),
          outcome: d.blocked ? "blocked" : d.hurdles.length ? "hurdles" : d.modifiers.length ? "modified" : "allowed",
          blocked: d.blocked,
          hurdles: d.hurdles.map((h) => ({ ruleId: h.rule.id, steps: h.steps })),
          modifiers: d.modifiers,
          rules: d.rules,
          nextChange: next === null ? null : new Date(next).toISOString(),
        };
      },
    },
    {
      name: "friction_reload",
      description:
        "Restart the extension, loading its files from disk again. Use after rebuilding an unpacked install; it reconnects within seconds. Config and state are kept.",
      inputSchema: object({}),
      execute: () => {
        deps.reload();
        return { reloading: true };
      },
    },
    {
      name: "friction_get_stats",
      description: "Counter values, active modes and passes, and recent events (visits blocked, hurdles passed, ask answers, config changes).",
      inputSchema: object({ events: { type: "integer", minimum: 0, maximum: 1000, description: "How many recent events (default 50)." } }),
      execute: async (args) => {
        const now = deps.now();
        const [config, state] = await Promise.all([deps.getConfig(), deps.getState()]);
        const limit = typeof args.events === "number" ? args.events : 50;
        return {
          at: new Date(now).toISOString(),
          counters: Object.fromEntries(
            Object.entries(config.counters ?? {}).map(([name, c]) => [
              name,
              { value: Math.floor(counterValue(config, state, name, now)), unit: describeUnit(c), reset: c.reset },
            ]),
          ),
          activeModes: Object.keys(config.modes ?? {}).filter((m) => modeActive(config, state, m, now)),
          activePasses: config.rules.flatMap((rule) =>
            state.passes
              .filter((p) => p.ruleId === rule.id && passValid(p, rule, { url: `https://${p.host}/`, ...(p.tabId === undefined ? {} : { tabId: p.tabId }) }, now))
              .map((p) => ({
                ruleId: p.ruleId,
                scope: p.scope,
                host: p.host,
                until: p.until === null ? "end of visit" : new Date(p.until).toISOString(),
              })),
          ),
          recentEvents: (await deps.recentEvents(limit)).map((e) => ({ ...e, at: new Date(e.at).toISOString() })),
        };
      },
    },
  ];
}
