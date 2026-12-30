import { useLayoutEffect, useRef, useState } from "react";

import { StatusRegion } from "./StatusRegion";

import type { ReactNode } from "react";

/**
 * What came of a press, standing where the pressed button was. The button took
 * the focus off the page with it, so the answer takes the focus, which has a
 * screen reader speak it. Where the person has moved on to another control,
 * the focus stays there and a status region speaks the answer.
 */
export function AnswerInPlace({ children }: { children: ReactNode }) {
  const answerRef = useRef<HTMLDivElement>(null);
  const [focusElsewhere, setFocusElsewhere] = useState(false);
  // Before the pressed button gives the focus to the heading above it.
  useLayoutEffect(() => {
    if (document.activeElement === document.body) answerRef.current?.focus();
    else setFocusElsewhere(true);
  }, []);
  return focusElsewhere ? (
    <StatusRegion>{children}</StatusRegion>
  ) : (
    <div ref={answerRef} tabIndex={-1}>
      {children}
    </div>
  );
}
