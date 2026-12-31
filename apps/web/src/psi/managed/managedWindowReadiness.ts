/**
 * Whether a saved exchange can run a scheduled window with nobody present: the
 * one reading of it, by the scheduled runner and by the text that says whether
 * a scheduled run follows.
 */

import { managedScheduledRunHold } from "./managedRunHold";
import { runnableManagedExchange } from "./managedExchangeRecord";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";

/** Whether a record can run a window unattended: the first blocker, or the
 * runnable record and its working folder. */
export type ManagedWindowReadiness =
  | {
      blocker: "configuration-only" | "setting-held" | "no-working-folder";
    }
  | {
      blocker?: undefined;
      record: RunnableManagedExchangeRecord;
      directory: FileSystemDirectoryHandle;
    };

/**
 * What keeps `record` from running a window unattended, in this order: no
 * shared secret, since such a record runs from the command line and nowhere
 * else (the record schema keeps a schedule and a handle off one, so this
 * reports a store hand-edited past that rule); what holds its scheduled runs
 * ({@link managedScheduledRunHold}); and no working folder, without which the
 * input cannot be read with nobody present (re-selecting it needs an operator).
 */
export function managedWindowReadiness(
  record: ManagedExchangeRecord,
): ManagedWindowReadiness {
  if (!runnableManagedExchange(record))
    return { blocker: "configuration-only" };
  if (managedScheduledRunHold(record) !== undefined)
    return { blocker: "setting-held" };
  const directory = record.workingDirectoryHandle;
  if (directory === undefined) return { blocker: "no-working-folder" };
  return { record, directory };
}
