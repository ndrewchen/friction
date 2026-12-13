import { Validator, type Schema } from "@cfworker/json-schema";
import schemaJson from "../../../schema/config.schema.json" with { type: "json" };
import type { Config } from "./types.ts";

export const configSchema = schemaJson as unknown as Schema;

export interface ValidationError {
  /** JSON pointer into the config, e.g. "/rules/2/do/0". */
  path: string;
  message: string;
}

export type ValidationResult = { ok: true; config: Config } | { ok: false; errors: ValidationError[] };

// @cfworker/json-schema validates without generating code (no eval / new Function),
// so it runs under the extension's default Content Security Policy.
const validator = new Validator(configSchema, "2020-12", false);

/** Schema validation plus the cross-references the schema cannot express. */
export function validateConfig(input: unknown): ValidationResult {
  const result = validator.validate(input);
  if (!result.valid) {
    // Report the most specific errors: drop wrapper errors whose location has a deeper error.
    const errors = result.errors.map((e) => ({ path: e.instanceLocation.replace(/^#/, ""), message: e.error }));
    const specific = errors.filter((e) => !errors.some((o) => o !== e && o.path.startsWith(`${e.path}/`)));
    return { ok: false, errors: dedupe(specific.length ? specific : errors) };
  }
  const config = input as Config;
  const errors: ValidationError[] = [];
  const counters = config.counters ?? {};
  const modes = config.modes ?? {};
  const seen = new Set<string>();

  config.rules.forEach((rule, i) => {
    const at = `/rules/${i}`;
    if (seen.has(rule.id)) errors.push({ path: `${at}/id`, message: `duplicate rule id "${rule.id}"` });
    seen.add(rule.id);

    const mode = rule.when?.mode;
    if (mode && !modes[mode]) errors.push({ path: `${at}/when/mode`, message: `unknown mode "${mode}"` });

    const c = rule.when?.counter;
    if (c) {
      const counter = counters[c.name];
      if (!counter) errors.push({ path: `${at}/when/counter/name`, message: `unknown counter "${c.name}"` });
      else if (counter.measure === "time" && typeof c.reached !== "string")
        errors.push({ path: `${at}/when/counter/reached`, message: `"${c.name}" measures time: use a duration like "20m"` });
      else if (counter.measure === "visits" && typeof c.reached !== "number")
        errors.push({ path: `${at}/when/counter/reached`, message: `"${c.name}" counts visits: use an integer` });
    }

    rule.do.forEach((step, j) => {
      const sat = `${at}/do/${j}`;
      if ("wait" in step && step.wait.grow?.counter) {
        const name = step.wait.grow.counter;
        if (counters[name]?.measure !== "visits")
          errors.push({ path: `${sat}/wait/grow/counter`, message: `"${name}" must be a visits counter` });
      }
      if ("show" in step && step.show.timer && step.show.timer !== "visit" && !counters[step.show.timer])
        errors.push({ path: `${sat}/show/timer`, message: `"${step.show.timer}" is neither "visit" nor a counter` });
    });

    const hasHurdle = rule.do.some((s) => "wait" in s || "ask" in s || "type" in s);
    if (rule.pass && !hasHurdle)
      errors.push({ path: `${at}/pass`, message: "pass only applies to rules with wait, ask or type steps" });
  });

  return errors.length ? { ok: false, errors } : { ok: true, config };
}

function dedupe(errors: ValidationError[]): ValidationError[] {
  const seen = new Set<string>();
  return errors.filter((e) => {
    const key = `${e.path}\n${e.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
