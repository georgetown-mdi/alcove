/**
 * The questions a run asks over whatever page is open. A module store rather
 * than page state, so that opening another page neither hides a question nor
 * answers it. The app's root renders the one being asked
 * (`../components/QuestionsOverPages.tsx`), on every route and on the error
 * page, and the module is light for it: a question brings its own dialog.
 */

import type { ReactNode } from "react";

/** Draws a question's open dialog, whose buttons call `answer`. */
export type RenderQuestion = (answer: (yes: boolean) => void) => ReactNode;

/** A question on screen, or waiting for the one before it. */
export interface QuestionOverPages {
  /** Tells this question from every other of the window. */
  key: number;
  render: RenderQuestion;
  answer: (yes: boolean) => void;
}

/** The attribute a dialog over the pages has on its content, so that a page
 * that opens beneath it leaves the focus there. */
export const OVER_PAGES_ATTRIBUTE = "data-over-pages";

/** How long a question must have been at the front of a visible document for
 * the person's answer to count, so that the second click of a double click, or a
 * click or key press meant for something else, answers nothing. A withdrawal
 * does not wait. */
export const ANSWER_DELAY_MS = 500;

let asked: ReadonlyArray<QuestionOverPages> = [];
let nextKey = 1;
let frontSince = 0;
let focusedBefore: Element | null = null;
const listeners = new Set<() => void>();

function restartDelayWhenShown(): void {
  if (document.visibilityState === "visible") frontSince = performance.now();
}

function setAsked(next: ReadonlyArray<QuestionOverPages>): void {
  if (next[0] !== asked[0]) frontSince = performance.now();
  if (next.length > 0)
    document.addEventListener("visibilitychange", restartDelayWhenShown);
  else document.removeEventListener("visibilitychange", restartDelayWhenShown);
  asked = next;
  for (const listener of listeners) listener();
}

/** Put the focus back on the text of the question on screen, where
 * `QuestionDialog` opens it. A click that was ignored has left it on the button
 * clicked, where one key press would answer. */
function focusQuestionText(): void {
  document
    .querySelector<HTMLElement>(`[${OVER_PAGES_ATTRIBUTE}] [data-autofocus]`)
    ?.focus();
}

/**
 * Ask a question, after every one asked before it, and resolve to its answer.
 * The person's answer counts once the question has been at the front of a
 * visible document for {@link ANSWER_DELAY_MS}, starting again each time the
 * document is shown. An abort of `withdrawn` answers no at once, and a
 * question asked after one is answered no unasked.
 */
export function askOverPages(
  render: RenderQuestion,
  withdrawn?: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (withdrawn?.aborted === true) {
      resolve(false);
      return;
    }
    const settle = (yes: boolean) => {
      if (!asked.includes(question)) return;
      withdrawn?.removeEventListener("abort", withdraw);
      setAsked(asked.filter((other) => other !== question));
      resolve(yes);
    };
    const answer = (yes: boolean) => {
      const shownLongEnough =
        document.visibilityState === "visible" &&
        performance.now() - frontSince >= ANSWER_DELAY_MS;
      if (shownLongEnough) settle(yes);
      else focusQuestionText();
    };
    const withdraw = () => settle(false);
    const question: QuestionOverPages = { key: nextKey++, render, answer };
    withdrawn?.addEventListener("abort", withdraw);
    if (asked.length === 0) focusedBefore = document.activeElement;
    setAsked([...asked, question]);
  });
}

/** The question to show, or `undefined` where none is asked. */
export function questionOverPages(): QuestionOverPages | undefined {
  return asked[0];
}

/** Call `listener` each time the questions asked change. */
export function subscribeQuestionsOverPages(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether the focus is in a question over the pages, where a page that opens
 * or changes beneath it leaves it. */
export function questionOverPagesHasFocus(): boolean {
  const dialog = document.activeElement?.closest(`[${OVER_PAGES_ATTRIBUTE}]`);
  return dialog !== null && dialog !== undefined;
}

/** Once the last question is gone, give the focus back to what had it before the
 * first, or where that left with its page or takes no focus, to the open page's
 * heading. */
export function returnFocusFromQuestions(): void {
  if (asked.length > 0) return;
  const before = focusedBefore;
  focusedBefore = null;
  if (document.activeElement !== document.body) return;
  if (before instanceof HTMLElement && before !== document.body) before.focus();
  // `focus` does nothing on an element that left the page or is disabled.
  if (document.activeElement !== document.body) return;
  const heading = document.querySelector<HTMLElement>("main h1");
  if (heading === null) return;
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}
