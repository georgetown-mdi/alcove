import { useRef } from "react";

import { Alert } from "@mantine/core";

import { SpokenText } from "./SpokenText";

import type { AlertProps } from "@mantine/core";
import type { ReactNode } from "react";
import type { StatusColour } from "@theme";

/**
 * An Alert that appears without taking the focus. The box is no live region: as
 * one, VoiceOver spoke its title and not the text below. A hidden status region
 * beside it speaks the title, where there is one, and the text. One that takes
 * the focus is a `FocusedAlert`.
 */
export function SpokenAlert({
  color,
  title,
  children,
  controls,
  retrying = false,
  ...others
}: Omit<AlertProps, "color" | "role" | "title" | "children"> & {
  color: StatusColour;
  title?: ReactNode;
  children: ReactNode;
  /** Buttons inside the box, below its text. They are not spoken with it. */
  controls?: ReactNode;
  /** Whether what failed is being tried again with the box still shown, so
   * that the same answer is spoken again. */
  retrying?: boolean;
}) {
  const titleRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  return (
    <>
      <Alert
        {...others}
        color={color}
        role="presentation"
        title={
          title === undefined ? undefined : <span ref={titleRef}>{title}</span>
        }
      >
        <div ref={bodyRef}>{children}</div>
        {controls}
      </Alert>
      <SpokenText parts={[titleRef, bodyRef]} held={retrying} />
    </>
  );
}
