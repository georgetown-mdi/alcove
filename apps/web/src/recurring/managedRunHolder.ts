/**
 * Which run holds a saved exchange's run+rotate lock, as the page reads it, and
 * what a re-invite or a relay registration change says while one does. Both
 * operations take that lock and are refused while a run holds it
 * (docs/spec/MANAGED_EXCHANGE_CUSTODY.md, Single-owner invariant). No React and
 * no I/O: {@link ./useManagedRunInFlight.ts} reads the lock and this window's
 * runs ({@link ../psi/managed/managedWindowRuns.ts}) and passes them here.
 */

import type { ManagedWindowRunStage } from "@psi/managed/managedWindowRuns";

/**
 * Where the run holding the lock is. `"here-waiting"`: a run in this app
 * window, still waiting for the partner, which an operation that waits on the
 * lock can stop. `"here-exchanging"`: a run in this app window past that point,
 * which no operation stops, though Stop this run cuts one the operator started.
 * `"elsewhere"`: a run another window or tab of this app, or the installed app,
 * holds.
 */
export type ManagedRunHolder = "here-waiting" | "here-exchanging" | "elsewhere";

/**
 * The holder of the lock from one reading: whether it reads as held, the
 * stage this window's run of the exchange stands at, and whether this page
 * started a run that has not settled. A page run not listed in this window
 * is between its click and the lock, or past the lock's release, and reads as
 * exchanging until the next reading.
 */
export function managedRunHolder(
  lockHeld: boolean,
  windowStage: ManagedWindowRunStage | undefined,
  runningHere: boolean,
): ManagedRunHolder | undefined {
  if (windowStage === "waiting") return "here-waiting";
  if (windowStage === "exchanging" || runningHere) return "here-exchanging";
  return lockHeld ? "elsewhere" : undefined;
}

/**
 * The run of the exchange its page did not start, which the top of that page
 * states. Unlike {@link managedRunHolder}, `undefined` for a run the page
 * started and where the lock is held by this window for something other than a
 * run (`heldHere`), such as a re-invite. `readDuringOwnRun`: the reading was
 * taken while the page's own run went on, so what it saw is that run.
 */
export function runNotStartedHere(
  reading: {
    lockHeld: boolean;
    windowStage: ManagedWindowRunStage | undefined;
    heldHere: boolean;
    readDuringOwnRun: boolean;
  },
  runningHere: boolean,
): ManagedRunHolder | undefined {
  if (runningHere || reading.readDuringOwnRun) return undefined;
  if (reading.windowStage === undefined && reading.heldHere) return undefined;
  return managedRunHolder(reading.lockHeld, reading.windowStage, false);
}

/** What the top of the page says of {@link runNotStartedHere}, where
 * **Run exchange** is held. In this window only the schedule starts such a run,
 * and stopping its attempt alone would have the schedule start the next one. */
export function runNotStartedHereText(
  holder: ManagedRunHolder,
  scheduleOn: boolean,
): string {
  switch (holder) {
    case "here-waiting":
      return (
        "A scheduled run of this exchange is waiting for your partner in " +
        "this window. " +
        (scheduleOn
          ? "You can stop it here: turn off the schedule under Local " +
            "settings and save. It then ends within about 10 minutes."
          : "Its schedule is off, so it ends within about 10 minutes.")
      );
    case "here-exchanging":
      return (
        "A scheduled run of this exchange has reached your partner and is " +
        "going on in this window. It cannot be stopped here."
      );
    case "elsewhere":
      return (
        "This exchange is running in another window or tab of this app, or " +
        "in the installed app."
      );
  }
}

/** Whether a control that waits on the lock offers to stop the holder beside
 * its note. */
export function managedRunHolderCanBeStopped(
  holder: ManagedRunHolder,
): boolean {
  return holder === "here-waiting";
}

/** How a run in another window ends sooner, said after each operation's own
 * wait. A scheduled run's attempt waits up to 10 minutes for the partner, and
 * a schedule turned off ends its window at the attempt after it. */
const ELSEWHERE_ENDS_SOONER =
  "To end it sooner, close that window or tab. For a scheduled run, turn " +
  "off the schedule under Local settings and save; it ends within about 10 " +
  "minutes.";

/** What the re-invite controls say while a run holds the exchange. */
export const REINVITE_HELD_BY_RUN_TEXT: Readonly<
  Record<ManagedRunHolder, string>
> = {
  "here-waiting":
    "A run of this exchange in this window is waiting for your partner. " +
    "Stop it to create a fresh invitation now, or create one once the run " +
    "ends.",
  "here-exchanging":
    "A run of this exchange in this window is exchanging data with your " +
    "partner. Create a fresh invitation once it ends.",
  elsewhere:
    "A run of this exchange is in progress in another window or tab of " +
    "this app, or in the installed app. Create a fresh invitation once it " +
    `ends. ${ELSEWHERE_ENDS_SOONER}`,
};

/** The control that stops this window's waiting run and re-invites. */
export const STOP_RUN_AND_REINVITE_LABEL = "Stop the waiting run and re-invite";

/** What the relay registration form says while a run holds the exchange. */
export const RELAY_REGISTRATION_HELD_BY_RUN_TEXT: Readonly<
  Record<ManagedRunHolder, string>
> = {
  "here-waiting":
    "A run of this exchange in this window is waiting for your partner. " +
    "Stop it to enroll now, or change the relay registration once the run " +
    "ends.",
  "here-exchanging":
    "A run of this exchange in this window is exchanging data with your " +
    "partner. Change the relay registration once it ends.",
  elsewhere:
    "A run of this exchange is in progress in another window or tab of " +
    "this app, or in the installed app. Change the relay registration once " +
    `it ends. ${ELSEWHERE_ENDS_SOONER}`,
};

/** The control that stops this window's waiting run and enrolls. */
export const STOP_RUN_AND_ENROLL_LABEL = "Stop the waiting run and enroll";

/** What the section taking a partner's fresh invitation says while a run
 * holds the exchange. */
export const PARTNER_REINVITE_HELD_BY_RUN_TEXT: Readonly<
  Record<ManagedRunHolder, string>
> = {
  "here-waiting":
    "A run of this exchange in this window is waiting for your partner. " +
    "Stop it to use the invitation now, or use it once the run ends.",
  "here-exchanging":
    "A run of this exchange in this window is exchanging data with your " +
    "partner. Use the invitation once it ends.",
  elsewhere:
    "A run of this exchange is in progress in another window or tab of " +
    "this app, or in the installed app. Use the invitation once it ends. " +
    ELSEWHERE_ENDS_SOONER,
};

/** The control that stops this window's waiting run and takes the partner's
 * fresh invitation. */
export const STOP_RUN_AND_TAKE_REINVITE_LABEL =
  "Stop the waiting run and use the invitation";

/** The same control while the invitation awaiting use names another signing
 * fingerprint for the partner, which using it replaces. */
export const STOP_RUN_AND_REPLACE_FINGERPRINT_LABEL =
  "Stop the waiting run and replace the fingerprint";
