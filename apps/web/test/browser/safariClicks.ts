import { focusClickedButtons } from "@utils/focusClickedButton";

/**
 * Has a click leave the pressed button without the focus, as Safari does, with
 * the page's own {@link focusClickedButtons} in place. Returns what undoes it.
 */
export function clickAsSafari(): () => void {
  const dropFocus = () => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
  };
  window.addEventListener("mouseup", dropFocus, { capture: true });
  const undo = focusClickedButtons();
  return () => {
    window.removeEventListener("mouseup", dropFocus, { capture: true });
    undo();
  };
}
