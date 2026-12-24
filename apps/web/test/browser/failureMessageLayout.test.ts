/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";

import { createElement } from "react";

// Load Mantine's stylesheet so the component renders with its real geometry.
import "@mantine/core/styles.css";

import {
  errorWithPartnerCauseLinks,
  partnerOriginText,
} from "@alcove/untrusted-text/partnerOriginText";
import { joinErrorCauseChain } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { replaceControlCharactersForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  FailureAlert,
  FailureMessage,
  REPORTED_CAUSE_LABEL,
} from "@exchange/RunSurface";
import {
  RelayedSelfExplainingError,
  RelayedTerminalError,
} from "@psi/jobClient/serverJobExchangeDriver";
import { failureFor } from "@exchange/runFailure";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { PartnerCauseLinkOptions } from "@alcove/untrusted-text/partnerOriginText";

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// A terminal error the seat shows is a cause chain, and the only thing
// separating one link from the next is the renderer's own newline. A newline is
// not a line break by default -- `white-space: normal` collapses it to a space,
// which runs the failure and the recovery step together as one sentence that
// reads like neither. What holds the two apart is `pre-line` on the sink both
// failure alerts show a message through, so this measures the LINE BOXES the
// browser lays the message out on rather than the style property that produced
// them.

// A partner's value composed onto one of those links can hold line breaks of its
// own, and they arrive replaced by the printable marker rather than as breaks,
// which is what keeps it from spelling a link boundary of the seat's chain. So the
// seat lays a break in front of each marker, and the measurements below are
// over that: how many line boxes those markers produce, and what opens each of
// them.
//
// Which element holds that chain is the category's choice -- the message span
// where the category has no copy of its own, the labeled report block where it
// does -- so both are measured. What the CLI itself wrote on stderr keeps its
// line breaks, and is measured last.

const REFUSAL = "The appliance refused the run.";
const RECOVERY = "Fix the mounted config, then run it again.";

/** What the renderer's own framing opens a link's line with. */
const CAUSE_LINK_OPENING = "caused by: ";

/** The marker a break inside a value arrives as, read off the treatment that
 * writes it rather than restated, as the component reads it. */
const VALUE_LINE_BREAK_MARKER = replaceControlCharactersForDisplay("\n");

/** The label ahead of the value. Its wording is not what these measure. */
const VALUE_LABEL = "the partner sent: ";

/** Two lines, the second spelling the renderer's framing. */
const TWO_LINES = "The run stopped.\ncaused by: the server refused the key.";

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

/** The rendered `<span>` the message lands in, once React has mounted it. */
async function mountedMessage(message: string): Promise<HTMLSpanElement> {
  app.render(createElement(FailureMessage, { message }));
  return await vi.waitFor(() => {
    const span = app.container.querySelector("span");
    if (span === null) throw new Error("the failure message is not mounted");
    return span;
  });
}

/**
 * The labeled report block of a mounted failure alert, found by the label ahead
 * of it -- the alert's title is a span of Mantine's own, so the block is reached
 * through the label rather than by position among the alert's elements.
 */
async function mountedReport(
  failure: ReturnType<typeof failureFor>,
): Promise<HTMLElement> {
  app.render(createElement(FailureAlert, { failure }));
  return await vi.waitFor(() => {
    const label = [...app.container.querySelectorAll("p")].find(
      (node) => node.textContent === REPORTED_CAUSE_LABEL,
    );
    const report = label?.nextElementSibling;
    if (!(report instanceof HTMLElement))
      throw new Error("the failure alert shows no reported cause");
    return report;
  });
}

/**
 * The line boxes a rendered message occupies, by their offset down the page. An
 * inline element yields a client rect per box fragment rather than per line --
 * a broken line leaves a zero-width fragment behind at its end -- so the
 * distinct offsets are what count the lines.
 */
function lineOffsets(span: HTMLSpanElement): Array<number> {
  const tops = [...span.getClientRects()].map((rect) => Math.round(rect.top));
  return [...new Set(tops)].sort((first, second) => first - second);
}

/**
 * The text of each line box, in order down the page: each character's own client
 * rect, grouped by offset, so what a line holds is what the browser laid out
 * rather than what the string is punctuated with. A character the layout gave no
 * width -- a break it collapsed -- sits in no line box and is skipped.
 */
function renderedLines(element: HTMLElement): Array<string> {
  const text = element.firstChild;
  if (!(text instanceof Text))
    throw new Error("the rendered failure text is not a single text node");
  const range = document.createRange();
  const lines: Array<{ top: number; text: string }> = [];
  for (let index = 0; index < text.data.length; index += 1) {
    range.setStart(text, index);
    range.setEnd(text, index + 1);
    const rect = [...range.getClientRects()].find((each) => each.width > 0);
    if (rect === undefined) continue;
    const top = Math.round(rect.top);
    const line = lines.at(-1);
    if (line !== undefined && line.top === top) line.text += text.data[index];
    else lines.push({ top, text: text.data[index] });
  }
  return lines.map((line) => line.text);
}

/**
 * The chain a seat is handed for a link holding `value`, built through the real
 * composition: the one elimination for partner-origin text labels, redacts and
 * control-replaces it, and the relay hands the rendered links on as one message.
 */
function relayedChainFor(
  value: string,
  options?: PartnerCauseLinkOptions,
): string {
  const error = errorWithPartnerCauseLinks(
    REFUSAL,
    VALUE_LABEL,
    partnerOriginText(value),
    options,
  );
  const links: Array<string> = [];
  let link: unknown = error;
  while (link instanceof Error) {
    links.push(link.message);
    link = (link as { cause?: unknown }).cause;
  }
  return joinErrorCauseChain(links);
}

/** That chain as the terminal error a seat whose copy is its own is handed. */
function relayedTerminalFor(value: string): RelayedTerminalError {
  return new RelayedTerminalError(relayedChainFor(value));
}

/**
 * The message a seat renders for that terminal, through the seat's own display
 * pass. `config` is the category that shows the relayed chain with no copy of
 * its own in front of it, so the lines measured are the chain's.
 */
function seatMessageFor(value: string): string {
  return failureFor("config", relayedTerminalFor(value)).message;
}

test("a relayed two-link failure lays its links out on separate lines", async () => {
  // Composed the way a console seat composes one: a relayed terminal error,
  // through the seat's own display pass.
  const { message } = failureFor(
    "config",
    new RelayedTerminalError(joinErrorCauseChain([REFUSAL, RECOVERY])),
  );
  // The framing is a raw newline, which is what the layout below has to break
  // on; a message that lost it would pass a line-count assertion vacuously.
  expect(message).toContain("\n");

  const span = await mountedMessage(message);
  expect(span.textContent).toBe(message);

  // Both links are short and the viewport is a wide desktop, so nothing here
  // wraps for width: two lines means the newline broke the line, and the
  // collapsing default would leave one.
  expect(lineOffsets(span)).toHaveLength(2);
});

test("a value's own breaks lay it out on separate lines", async () => {
  const message = seatMessageFor(TWO_LINES);
  // The value's break arrives as the marker and the chain holds one framing
  // newline, so a message that broke the line by itself would pass the
  // line-count assertion below without the display pass doing anything.
  expect(message).toContain(VALUE_LINE_BREAK_MARKER);
  expect(message.split("\n")).toHaveLength(2);

  const span = await mountedMessage(message);
  // Every line here is short and the viewport is a wide desktop, so nothing
  // wraps for width: the third line is the marker's.
  expect(lineOffsets(span)).toHaveLength(3);
  expect(renderedLines(span)).toEqual([
    REFUSAL,
    `${CAUSE_LINK_OPENING}${VALUE_LABEL}The run stopped.`,
    `${VALUE_LINE_BREAK_MARKER}${CAUSE_LINK_OPENING}the server refused the key.`,
  ]);
});

test("a line a value's own break opened is not a cause-link boundary", async () => {
  const span = await mountedMessage(seatMessageFor(TWO_LINES));
  const lines = renderedLines(span);

  // The value spells the renderer's framing text, and the line it opens leads with the marker, so the one line that opens as a link
  // boundary is the one the renderer framed.
  expect(lines.filter((line) => line.startsWith(CAUSE_LINK_OPENING))).toEqual([
    `${CAUSE_LINK_OPENING}${VALUE_LABEL}The run stopped.`,
  ]);
  expect(
    lines.filter((line) => line.startsWith(VALUE_LINE_BREAK_MARKER)),
  ).toHaveLength(1);
});

test("the reported cause block lays the same value out on those lines", async () => {
  // The generic failure of a dropped exchange
  // states fixed copy of its own, so the relayed chain renders in the labeled
  // block instead of the message span (`failureFor` in
  // `@exchange/runFailure`).
  const failure = failureFor("exchange", relayedTerminalFor(TWO_LINES));
  const reportedCause = failure.reportedCause;
  if (reportedCause === undefined)
    throw new Error("the exchange failure reports no cause");
  expect(reportedCause).toContain(VALUE_LINE_BREAK_MARKER);
  // The seat's sentence is fixed copy with no marker in it, so the lines below
  // are the report's own and the sentence is left as the seat wrote it.
  expect(failure.message).not.toContain(VALUE_LINE_BREAK_MARKER);

  const report = await mountedReport(failure);
  expect(renderedLines(report)).toEqual([
    REFUSAL,
    `${CAUSE_LINK_OPENING}${VALUE_LABEL}The run stopped.`,
    `${VALUE_LINE_BREAK_MARKER}${CAUSE_LINK_OPENING}the server refused the key.`,
  ]);
  // Layout alone here as in the span: taking the inserted breaks back out
  // returns the report the seat was handed byte for byte.
  expect(
    report.textContent.replaceAll(
      `\n${VALUE_LINE_BREAK_MARKER}`,
      VALUE_LINE_BREAK_MARKER,
    ),
  ).toBe(reportedCause);
});

test("a self-explaining refusal breaks on those lines in the span", async () => {
  // The other category whose body IS the chain: a refusal that states its own
  // cause and next step displaces the seat's copy, so its diagnosis is laid out
  // in the message span and no block stands beside it (`failureFor` in
  // `@exchange/runFailure`).
  const failure = failureFor(
    "security",
    new RelayedSelfExplainingError(relayedChainFor(TWO_LINES)),
  );
  expect(failure.reportedCause).toBeUndefined();
  expect(failure.message).toContain(VALUE_LINE_BREAK_MARKER);

  const span = await mountedMessage(failure.message);
  expect(renderedLines(span)).toEqual([
    REFUSAL,
    `${CAUSE_LINK_OPENING}${VALUE_LABEL}The run stopped.`,
    `${VALUE_LINE_BREAK_MARKER}${CAUSE_LINK_OPENING}the server refused the key.`,
  ]);
});

test("the lost-write report breaks on those lines in the block", async () => {
  // The do-not-repeat copy is this application's own, so the console's report
  // of a write this browser did not make is laid out in the labeled block and
  // the seat's sentence holds none of it.
  const failure = failureFor("output", relayedTerminalFor(TWO_LINES));
  expect(failure.message).not.toContain(VALUE_LINE_BREAK_MARKER);
  expect(failure.reportedCause).toContain(VALUE_LINE_BREAK_MARKER);

  const report = await mountedReport(failure);
  expect(
    renderedLines(report).filter((line) =>
      line.startsWith(VALUE_LINE_BREAK_MARKER),
    ),
  ).toEqual([
    `${VALUE_LINE_BREAK_MARKER}${CAUSE_LINK_OPENING}the server refused the key.`,
  ]);
});

test("the seat breaks the line without changing the message it was handed", async () => {
  const message = seatMessageFor(TWO_LINES);
  const span = await mountedMessage(message);
  // Layout alone: the break is inserted in front of the marker, which stands in
  // the text where the escape left it, so taking the inserted breaks back out
  // returns the string the relay handed the seat byte for byte.
  expect(
    span.textContent.replaceAll(
      `\n${VALUE_LINE_BREAK_MARKER}`,
      VALUE_LINE_BREAK_MARKER,
    ),
  ).toBe(message);
});

test("what the CLI wrote is laid out on its own lines, with no marker", async () => {
  const { message } = failureFor(
    "config",
    new RelayedTerminalError(
      relayedChainFor(TWO_LINES, { processOutput: true }),
    ),
  );
  expect(message).not.toContain(VALUE_LINE_BREAK_MARKER);

  const span = await mountedMessage(message);
  expect(renderedLines(span)).toEqual([
    REFUSAL,
    `${CAUSE_LINK_OPENING}${VALUE_LABEL}The run stopped.`,
    `${CAUSE_LINK_OPENING}the server refused the key.`,
  ]);
});

test("a single-link failure occupies one line", async () => {
  // The control for the measurement above: the same component, a message with
  // no framing in it, and one line box. Without it a component that broke every
  // line would pass the two-line assertion for the wrong reason.
  const { message } = failureFor("config", new RelayedTerminalError(REFUSAL));
  expect(message).not.toContain("\n");

  const span = await mountedMessage(message);
  expect(lineOffsets(span)).toHaveLength(1);
});
