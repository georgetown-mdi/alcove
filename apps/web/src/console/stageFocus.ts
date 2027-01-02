import { useLayoutEffect, useRef } from "react";

/** Marks what a stage with no heading element is known by: a notice's title, or
 * the line saying what is loading. */
export const STAGE_HEADING = { tabIndex: -1, "data-stage-heading": true };

/** Marks the button that reads a listing again in place. */
export const REFRESH_CONTROL = { "data-stage-refresh": true };

/** Marks a part of the element around a stage that is not of the stage: a
 * control in it keeps the focus as the stage changes. */
export const OUTSIDE_STAGE_FOCUS = { "data-stage-outside": true };

function isOutsideStage(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest("[data-stage-outside]") !== null
  );
}

/** Focus the heading of what `stage` shows. */
function focusStageHeading(stage: HTMLElement | null): void {
  const heading = stage?.querySelector<HTMLElement>(
    "h2, h3, [data-stage-heading]",
  );
  if (heading == null) return;
  heading.tabIndex = -1;
  heading.focus();
}

/**
 * Keeps the focus with a picker that replaces what it shows: where the focus
 * was in it when `stage` changed, the heading of the new stage takes the focus,
 * which the control that was pressed took off the page with it. A pressed
 * Refresh button that is still there keeps its place. Spread the result over
 * the element around the stage.
 */
export function useStageFocus(stage: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const pressed = useRef<Element | null>(null);
  // Before a pressed button that left gives the focus to the heading above it.
  useLayoutEffect(() => {
    if (!held.current) return;
    const focused = document.activeElement;
    const nowhere = focused === document.body;
    const place = nowhere ? pressed.current : focused;
    if (place?.isConnected === true && place.matches("[data-stage-refresh]"))
      return;
    if (nowhere || ref.current?.contains(focused) === true)
      focusStageHeading(ref.current);
  }, [stage]);
  return {
    ref,
    onFocus: (event: React.FocusEvent) => {
      held.current = !isOutsideStage(event.target);
    },
    // Safari gives a clicked button no focus.
    onClickCapture: (event: React.MouseEvent) => {
      if (isOutsideStage(event.target)) return;
      held.current = true;
      pressed.current =
        event.target instanceof Element ? event.target.closest("button") : null;
    },
    onBlur: (event: React.FocusEvent) => {
      if (event.relatedTarget !== null) held.current = false;
    },
  };
}

/**
 * The focus of a picker opened in place of its button: opening moves it to the
 * picker's heading, and closing back to the button.
 */
export function usePickerFocus(open: boolean) {
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);
  // Before a pressed button that left gives the focus to the heading above it.
  useLayoutEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    if (open) focusStageHeading(pickerRef.current);
    else if (document.activeElement === document.body)
      triggerRef.current?.focus();
  }, [open]);
  return { pickerRef, triggerRef };
}
