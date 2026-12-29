import { Alert } from "@mantine/core";

import type { AlertProps } from "@mantine/core";
import type { Ref } from "react";
import type { StatusColour } from "@theme";

/**
 * An Alert the page gives the focus as it appears. The focus is what speaks it:
 * a group is read with its title as the name and its body as the description. A
 * live role as well had VoiceOver say the title alone, and says it twice in
 * other screen readers.
 */
export function FocusedAlert({
  color,
  ...others
}: Omit<AlertProps, "color" | "role" | "tabIndex"> & {
  color: StatusColour;
  ref: Ref<HTMLDivElement>;
}) {
  return <Alert {...others} color={color} role="group" tabIndex={-1} />;
}
