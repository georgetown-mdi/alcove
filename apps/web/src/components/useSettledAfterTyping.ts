import { useEffect, useState } from "react";

/** The fields a person types in, as opposed to checking or choosing: the input
 * of a menu that takes no typing is read-only. */
const TEXT_ENTRY =
  "textarea, input:not([type=checkbox], [type=radio], [type=file], [type=button], [readonly])";

/**
 * `message`, held while the person types: a change made with the focus in a
 * text field arrives as the focus leaves that field. For a live region stating
 * what the typed text decides, which would otherwise speak over the typing at
 * each half-typed value.
 */
export function useSettledAfterTyping(message: string): string {
  const [settled, setSettled] = useState(message);
  useEffect(() => {
    const settle = () => setSettled(message);
    if (document.activeElement?.matches(TEXT_ENTRY) !== true) {
      settle();
      return;
    }
    document.addEventListener("focusout", settle);
    return () => document.removeEventListener("focusout", settle);
  }, [message]);
  return settled;
}
