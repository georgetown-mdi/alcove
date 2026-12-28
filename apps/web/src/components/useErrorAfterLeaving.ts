import { useEffect, useRef, useState } from "react";

/** What a field with {@link useErrorAfterLeaving} takes. */
interface ErrorAfterLeaving {
  /** The error to show, undefined while it waits. */
  error: string | undefined;
  /** Call as the person changes the value. */
  onType: () => void;
  /** Call as the focus leaves the field. */
  onLeave: () => void;
}

/**
 * {@link ErrorAfterLeavingField} is this for one field; call it directly only
 * where leaving one field marks another.
 *
 * When to show the error of a field that is checked as the person types. An
 * empty field shows none until the focus has left it, and a value being typed
 * shows a new one only once the focus leaves. An error already shown follows
 * the typing. A value put in the field any other way shows its error at once.
 *
 * A press of the mouse elsewhere leaves the field before the button is
 * released, so the error waits for the release: shown sooner, it can move what
 * was pressed from under the pointer, and the click is lost.
 *
 * The caller states elsewhere why a next step is held, since the field may not
 * say so yet.
 */
export function useErrorAfterLeaving(
  value: string,
  error: string | undefined,
  {
    waits = true,
    emptied = false,
  }: {
    /** False for an error a press of Save raised, returned as it is. */
    waits?: boolean;
    /** Whether a field that is empty when it first appears was emptied by the
     * person, so that its error shows. */
    emptied?: boolean;
  } = {},
): ErrorAfterLeaving {
  const [typing, setTyping] = useState(false);
  const [left, setLeft] = useState(emptied);
  const afterMousePress = useAfterMousePress();
  const shown =
    !waits || (!typing && (left || value !== "")) ? error : undefined;
  return {
    error: shown,
    onType: () => {
      if (shown === undefined) setTyping(true);
    },
    onLeave: () =>
      afterMousePress(() => {
        setTyping(false);
        setLeft(true);
      }),
  };
}

/**
 * Runs a callback at once, or while a mouse button is held, after the click its
 * release makes. A drag ends without a release, and the page is not told of
 * every release, as where a context menu takes it, so the next key press or the
 * release of the next mouse press ends the one before.
 */
function useAfterMousePress(): (callback: () => void) => void {
  const pressed = useRef(false);
  const waiting = useRef<Array<() => void>>([]);
  useEffect(() => {
    // The browser sends the click after this event, in the same task.
    const release = () => {
      pressed.current = false;
      const callbacks = waiting.current;
      waiting.current = [];
      if (callbacks.length > 0)
        setTimeout(() => callbacks.forEach((callback) => callback()));
    };
    const press = () => {
      pressed.current = true;
    };
    window.addEventListener("mousedown", press, true);
    window.addEventListener("mouseup", release, true);
    window.addEventListener("dragend", release, true);
    window.addEventListener("keydown", release, true);
    return () => {
      window.removeEventListener("mousedown", press, true);
      window.removeEventListener("mouseup", release, true);
      window.removeEventListener("dragend", release, true);
      window.removeEventListener("keydown", release, true);
    };
  }, []);
  return (callback) => {
    if (pressed.current) waiting.current.push(callback);
    else callback();
  };
}
