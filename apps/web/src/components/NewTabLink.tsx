import { Anchor, VisuallyHidden } from "@mantine/core";

import { SpokenSpace } from "./SpokenSpace";

import type { AnchorProps } from "@mantine/core";
import type { ReactNode } from "react";

/** The end of the accessible name of a link that opens a new tab. */
export function NewTabNote() {
  return (
    <>
      <SpokenSpace />
      <VisuallyHidden>(opens in a new tab)</VisuallyHidden>
    </>
  );
}

/** A text link to an address that opens in a new tab, and says so. A link drawn
 * by another element takes {@link NewTabNote} as its last child. */
export function NewTabLink({
  children,
  ...props
}: AnchorProps & { href: string; children: ReactNode }) {
  return (
    <Anchor {...props} target="_blank" rel="noreferrer">
      {children}
      <NewTabNote />
    </Anchor>
  );
}
