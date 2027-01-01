import { useEffect, useRef, useState } from "react";

import { Alert } from "@mantine/core";
import { useMergedRef } from "@mantine/hooks";

import { ARRIVAL_DELAY_MS } from "./useDeferredAnnouncement";
import { SpokenText } from "./SpokenText";

import type { AlertProps } from "@mantine/core";
import type { Ref } from "react";
import type { StatusColour } from "@theme";

/**
 * An Alert the page gives the focus as it appears. The focus is what speaks it:
 * a group is read with its title as the name and its body as the description. A
 * live role as well had VoiceOver say the title alone, and says it twice in
 * other screen readers. Where the page leaves the focus with a person who has
 * moved on, a hidden status region speaks it instead.
 */
export function FocusedAlert({
  color,
  ref,
  focusWaitMs = 0,
  ...others
}: Omit<AlertProps, "color" | "role" | "tabIndex"> & {
  color: StatusColour;
  ref: Ref<HTMLDivElement>;
  /** How long after the box appears the page gives it the focus. Where the
   * focus is, is looked at after that. */
  focusWaitMs?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const node = useMergedRef(box, ref);
  const [focusElsewhere, setFocusElsewhere] = useState(false);
  useEffect(() => {
    const timer = setTimeout(
      () => setFocusElsewhere(!box.current?.contains(document.activeElement)),
      focusWaitMs + ARRIVAL_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      <Alert {...others} ref={node} color={color} role="group" tabIndex={-1} />
      {focusElsewhere && <SpokenText parts={[box]} />}
    </>
  );
}
