import { useState } from "react";

import { Button, VisuallyHidden } from "@mantine/core";
import { useMergedRef } from "@mantine/hooks";

import { SpokenSpace } from "./SpokenSpace";
import { focusHeadingWhenGone } from "./focusWhenGone";

import type { ComponentPropsWithoutRef, Ref } from "react";
import type { ButtonProps } from "@mantine/core";

/**
 * The button element a {@link BusyButton} renders. The browser drops the focus
 * of a button that becomes disabled, so while it has the focus it is held
 * instead: it states that it is unavailable and refuses the press.
 */
function FocusKeepingButton({
  disabled = false,
  type = "button",
  onClick,
  onFocus,
  onBlur,
  "aria-disabled": ariaDisabled,
  ref = null,
  ...others
}: ComponentPropsWithoutRef<"button"> & {
  ref?: Ref<HTMLButtonElement>;
}) {
  const [focused, setFocused] = useState(false);
  const node = useMergedRef(focusHeadingWhenGone, ref);
  const held = disabled && focused;
  return (
    <button
      {...others}
      ref={node}
      type={type}
      disabled={disabled && !focused}
      aria-disabled={held || ariaDisabled}
      onClick={(event) => {
        // The default action of a submit button's press is the submit.
        if (held) event.preventDefault();
        else onClick?.(event);
      }}
      onFocus={(event) => {
        setFocused(true);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        // A window losing the focus, as to a file chooser, leaves the button
        // the page's focused element.
        setFocused(document.activeElement === event.currentTarget);
        onBlur?.(event);
      }}
    />
  );
}

/**
 * A button whose action takes a moment, or leaves the button disabled or gone.
 * It looks as a loading or disabled Button does. While `busy` it says that it
 * is working and refuses a second press. It keeps the focus for as long as it
 * is on the page, and gives it to the heading above it when it leaves.
 */
export function BusyButton({
  busy = false,
  children,
  ...others
}: Omit<ButtonProps, "loading"> &
  Omit<ComponentPropsWithoutRef<"button">, keyof ButtonProps> & {
    /** Whether the action this button started is under way. */
    busy?: boolean;
    ref?: Ref<HTMLButtonElement>;
  }) {
  return (
    <Button {...others} component={FocusKeepingButton} loading={busy}>
      {children}
      {busy && (
        <>
          <SpokenSpace />
          <VisuallyHidden>(working)</VisuallyHidden>
        </>
      )}
    </Button>
  );
}
