import { useEffect, useRef, useState } from "react";

const COPY_STATUS_CLEAR_MS = 2000;

/** The text of the status region beside a copy button: set by
 * `announceCopied`, then cleared, so a second copy is announced too. */
export function useCopyStatus(): {
  copyStatus: string;
  announceCopied: () => void;
} {
  const [copyStatus, setCopyStatus] = useState("");
  const statusTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(statusTimer.current), []);
  function announceCopied() {
    setCopyStatus("Copied to clipboard");
    window.clearTimeout(statusTimer.current);
    statusTimer.current = window.setTimeout(
      () => setCopyStatus(""),
      COPY_STATUS_CLEAR_MS,
    );
  }
  return { copyStatus, announceCopied };
}
