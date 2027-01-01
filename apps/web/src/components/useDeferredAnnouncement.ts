import { useEffect, useRef, useState } from "react";

/** How long the text of a live region that arrives with it waits: a screen
 * reader has then met the empty region and the heading the host focuses. */
export const ARRIVAL_DELAY_MS = 250;

/** How long after a file is chosen the page speaks of it: the file dialog has
 * closed by then, and the button the focus is back on has been read. */
export const AFTER_FILE_DIALOG_MS = 1000;

/** How much of {@link AFTER_FILE_DIALOG_MS} is left at `askedAt` for a file
 * chosen in a file dialog at `chosenAt`, both on the `performance.now()` clock:
 * none where no dialog was open. */
export function fileDialogWaitMs(
  chosenAt: number | undefined,
  askedAt: number = performance.now(),
): number {
  return chosenAt === undefined
    ? 0
    : Math.max(0, chosenAt + AFTER_FILE_DIALOG_MS - askedAt);
}

/** How long after a file is chosen the page speaks of what the choice made
 * ready: the file's name is spoken first. */
export const AFTER_FILE_NAMED_MS = 2 * AFTER_FILE_DIALOG_MS;

/** How long what follows the name of a file chosen at `chosenAt` waits, asked
 * as the file's read ends: the name is spoken {@link fileDialogWaitMs} from
 * then, and has its time. */
export function fileNamedWaitMs(chosenAt: number, readAt?: number): number {
  return (
    fileDialogWaitMs(chosenAt, readAt) +
    AFTER_FILE_NAMED_MS -
    AFTER_FILE_DIALOG_MS
  );
}

/** How long a line that must be heard waits for the others of its page: the
 * columns a page sends are spoken 600 ms after it arrives. */
export const AFTER_OTHER_LINES_MS = 1000;

/** How long a line waits that says what can only be done now: the lines that
 * wait {@link AFTER_OTHER_LINES_MS} are spoken first, and do not cut it off. */
export const AFTER_EVERY_LINE_MS = AFTER_OTHER_LINES_MS + ARRIVAL_DELAY_MS;

/**
 * Defer a polite live-region message so a value already present on MOUNT is
 * still announced. A live region that arrives with its text is treated by
 * assistive tech as page content and is NOT voiced, and so is one filled in the
 * commit after its mount; returning "" for {@link ARRIVAL_DELAY_MS} and then the
 * real `message` makes it the empty -> non-empty transition screen readers do
 * announce. A later change is returned at once.
 *
 * The caller renders the returned string in a visually-hidden POLITE region; the
 * VISIBLE UI for the same condition is rendered separately and immediately.
 * Polite, never assertive, so the announcement queues behind the host editor's
 * initial heading focus. An empty message clears the region silently.
 */
export function useDeferredAnnouncement(message: string): string {
  const [announced, setAnnounced] = useState("");
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) {
      setAnnounced(message);
      return;
    }
    const timer = setTimeout(() => {
      arrived.current = true;
      setAnnounced(message);
    }, ARRIVAL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [message]);
  return announced;
}

/**
 * `message` for a region that changes in the same commit as another region of
 * the page, such as the line saying what holds a step: a new text comes
 * `delayMs` later, so that the other one is not what cuts it off. An empty
 * message clears the region at once.
 */
export function useSpokenAfterOthers(
  message: string,
  delayMs: number = ARRIVAL_DELAY_MS,
): string {
  const [spoken, setSpoken] = useState("");
  useEffect(() => {
    if (message === "") {
      setSpoken("");
      return;
    }
    const timer = setTimeout(() => setSpoken(message), delayMs);
    return () => clearTimeout(timer);
  }, [message, delayMs]);
  return message === "" ? "" : spoken;
}

/**
 * `answer`, held back until {@link ARRIVAL_DELAY_MS} have passed. A press that
 * empties its region and awaits this is answered by a change even where the
 * answer comes at once and is the same as the last one.
 */
export async function afterRegionEmptied<TAnswer>(
  answer: Promise<TAnswer>,
): Promise<TAnswer> {
  const [settled] = await Promise.all([
    answer,
    new Promise((resolve) => setTimeout(resolve, ARRIVAL_DELAY_MS)),
  ]);
  return settled;
}
