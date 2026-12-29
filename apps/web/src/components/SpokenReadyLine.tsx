import { VisuallyHidden } from "@mantine/core";

import {
  AFTER_FILE_NAMED_MS,
  useSpokenAfterOthers,
} from "./useDeferredAnnouncement";
import { useSettledAfterTyping } from "./useSettledAfterTyping";

/**
 * Speaks the `line` beside a button that a step ends with, once the step's
 * inputs allow the press: undefined while they do not. Choosing a file is often
 * what makes it ready, so the line waits until the file's name has been spoken.
 * The visible line is no live region.
 */
export function SpokenReadyLine({ line }: { line: string | undefined }) {
  const spoken = useSpokenAfterOthers(
    useSettledAfterTyping(line ?? ""),
    AFTER_FILE_NAMED_MS,
  );
  return <VisuallyHidden role="status">{spoken}</VisuallyHidden>;
}
