import { useEffect, useState } from "react";

import { VisuallyHidden } from "@mantine/core";

import {
  AFTER_OTHER_LINES_MS,
  useSpokenAfterOthers,
} from "./useDeferredAnnouncement";

import type { RefObject } from "react";

/** The words `parts` show, each line of them ended as a sentence. */
function shownSentences(
  parts: ReadonlyArray<RefObject<HTMLElement | null>>,
): string {
  return parts
    .flatMap((part) => (part.current?.innerText ?? "").split("\n"))
    .map((line) => line.split(/\s+/).join(" ").trim())
    .filter((line) => line !== "")
    .map((line) => (/[.!?:;,]$/.test(line) ? line : `${line}.`))
    .join(" ");
}

/**
 * A hidden status region that speaks what `parts` show, after the other lines
 * that change with them. It is on the page, empty, before its text, so the text
 * is a change. Render it from the component that renders `parts`: it reads them
 * each time that one renders.
 */
export function SpokenText({
  parts,
  held = false,
}: {
  parts: ReadonlyArray<RefObject<HTMLElement | null>>;
  /** Whether the region stays empty for now, so that the same words after it
   * are a change. */
  held?: boolean;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    setText(shownSentences(parts));
  });
  const spoken = useSpokenAfterOthers(held ? "" : text, AFTER_OTHER_LINES_MS);
  return <VisuallyHidden role="status">{spoken}</VisuallyHidden>;
}
