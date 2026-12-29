import type { EventType } from "@alcove/cli-contract";

/**
 * A relayed CLI event after validation against the fd-3 schema
 * (`@alcove/cli-contract`, docs/spec/CLI_EVENTS.md) and field sanitization. A
 * malformed or unknown line is a degradation notice, never a crash.
 */
export interface RelayEvent {
  v: number;
  type: EventType;
  [key: string]: unknown;
}

/**
 * The field a relayed `warning` event holds its `message` in parts, each saying
 * whether this party chose its bytes, so the page shows its own paths as typed.
 * The relay alone writes it (`validateAndSanitizeEvent` in the console's
 * `cliDriver`), and an event whose message the console replaces holds none.
 */
export const WARNING_MESSAGE_SPANS_FIELD = "messageSpans";
