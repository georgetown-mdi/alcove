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

let asked: ReadonlyArray<QuestionOverPages> = [];
let nextKey = 1;
let focusedBefore: Element | null = null;
const listeners = new Set<() => void>();

function setAsked(next: ReadonlyArray<QuestionOverPages>): void {
  asked = next;
  for (const listener of listeners) listener();
}

/**
 * Ask a question, after every one asked before it, and resolve to its answer.
 * An abort of `withdrawn` answers no, and a question asked after one is
 * answered no unasked.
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
    const answer = (yes: boolean) => {
      if (!asked.includes(question)) return;
      withdrawn?.removeEventListener("abort", withdraw);
      setAsked(asked.filter((other) => other !== question));
      resolve(yes);
    };
    const withdraw = () => answer(false);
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
