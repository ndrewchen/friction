import { defineExtensionMessaging } from "@webext-core/messaging";
import type { ValidationError } from "@friction/engine";
import type { FrictionEvent } from "./events.ts";

export type SaveResult = { ok: true } | { ok: false; errors: ValidationError[] };

/** Messages to the service worker. All writes go through it, so they are applied one at a time. */
interface ProtocolMap {
  /** The sender's tab id, for passes that last as long as the visit. */
  whoami(): number | undefined;
  logEvent(event: Omit<FrictionEvent, "at">): void;
  setConfig(data: { config: unknown }): SaveResult;
  startMode(data: { name: string; for: string }): SaveResult;
  stopMode(data: { name: string }): SaveResult;
}

export const { sendMessage, onMessage } = defineExtensionMessaging<ProtocolMap>();
