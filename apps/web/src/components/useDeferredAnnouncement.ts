import { useEffect, useRef, useState } from "react";

/** How long the text of a live region that arrives with it waits: a screen
 * reader has then met the empty region and the heading the host focuses. */
export const ARRIVAL_DELAY_MS = 250;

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
