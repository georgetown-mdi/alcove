import { Fragment, useEffect, useSyncExternalStore } from "react";

import {
  questionOverPages,
  returnFocusFromQuestions,
  subscribeQuestionsOverPages,
} from "@utils/questionOverPages";

/**
 * The questions a run asks over whatever page is open, one at a time
 * (`../utils/questionOverPages.ts`). The app's root mounts it once, beside
 * every page.
 */
export function QuestionsOverPages() {
  const question = useSyncExternalStore(
    subscribeQuestionsOverPages,
    questionOverPages,
    () => undefined,
  );
  const asking = question !== undefined;
  useEffect(() => {
    if (asking) return returnFocusFromQuestions;
  }, [asking]);
  if (question === undefined) return null;
  return (
    <Fragment key={question.key}>{question.render(question.answer)}</Fragment>
  );
}
