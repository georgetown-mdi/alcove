/**
 * Gives a clicked button the focus where the browser did not. Safari leaves the
 * focus of a mouse click on nothing, so without this whatever hands a pressed
 * button's focus on (`focusWhenGone`, `BusyButton`, a dialog giving it back)
 * finds none to hand on there. A button that keeps the focus elsewhere, by
 * preventing its mouse press, is left alone, and so is the submit button Enter
 * in a field presses. A screen reader's press may come with no mouse press.
 * Returns what undoes it.
 */
export function focusClickedButtons(): () => void {
  let pressPrevented = false;
  const onPress = (event: MouseEvent) => {
    pressPrevented = event.defaultPrevented;
  };
  const onClick = (event: MouseEvent) => {
    const prevented = pressPrevented;
    pressPrevented = false;
    if (!event.isTrusted || prevented) return;
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest("button");
    const focused = document.activeElement;
    if (button === null || button.contains(focused)) return;
    const submittedByKey =
      event.detail === 0 &&
      button.type === "submit" &&
      button.form?.contains(focused) === true;
    if (submittedByKey) return;
    button.focus({ preventScroll: true });
  };
  // The press is read once every handler has had it, and the click before any.
  window.addEventListener("mousedown", onPress);
  window.addEventListener("click", onClick, { capture: true });
  return () => {
    window.removeEventListener("mousedown", onPress);
    window.removeEventListener("click", onClick, { capture: true });
  };
}
