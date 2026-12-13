export type FrictionEventType =
  | "config-changed"
  | "mode-started"
  | "mode-stopped"
  | "blocked"
  | "hurdle-shown"
  | "hurdle-passed"
  | "hurdle-abandoned";

export interface FrictionEvent {
  at: number;
  type: FrictionEventType;
  ruleId?: string;
  url?: string;
  /** Who changed the config or mode. */
  source?: "agent" | "ui";
  /** Answers given to `ask` steps. */
  answers?: string[];
  mode?: string;
}

export const MAX_EVENTS = 1000;
