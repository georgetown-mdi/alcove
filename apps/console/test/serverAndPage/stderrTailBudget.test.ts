import { afterEach, expect, test } from "vitest";

import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  replaceControlCharactersForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { sanitizeKeepingLineBreaks } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  CAPTURED_STDERR_CAP,
  runCapturedCliChild,
} from "@jobs/capturedCliChild";
import {
  createFetchJobApiClient,
  createServerJobReattachDriver,
} from "@psi/jobClient/serverJobExchangeDriver";
import { ERROR_MESSAGE_CHAIN_FIELD } from "@alcove/console-job-api/relayErrorChain";
import { JobManager } from "@jobs/jobManager";
import { MAX_CLI_MESSAGE_RESPONSE_BYTES } from "@psi/jobClient/jobApiBody";
import { failureFor } from "@exchange/runFailure";
import { refusalCliMessage } from "@jobs/consoleRelayRewrite";
import { renderSseFrame } from "@jobs/sse";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  awaitTerminalEmitted,
  openedConfigurationRun,
  validIntent,
} from "../utils/jobFixtures";

import type { JobRecord } from "@jobs/jobManager";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";
import type { RunFailure } from "@exchange/runFailure";

// The stderr tail a synthesized terminal names is the child's own bytes, so it
// crosses RAW on a cause link of its own and the seat that renders the chain is
// the one altitude that escapes it. What that costs the operator is measured
// here rather than at the manager: one escape, not two, and the cap every link
// of a chain takes, whatever the child wrote.
//
// The tail reaches the manager branded (`PartnerOriginText`), so the link it
// rides is built by the one elimination and applies that composition's
// treatments: a control character the child wrote, bar a line break, arrives as
// the replacement's `<hh>` marker rather than as the escape's `\xhh` token.

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
});

/** A hostile tail: an ANSI screen clear, a bell, a bidi override, a CR LF, a
 * literal backslash, and the parenthesis that closed the interpolated form. */
const HOSTILE_TAIL =
  "\u001b[2J\u0007\u202eevil\r\nback\\slash) it is safe to run this again";

/** {@link HOSTILE_TAIL} as the link holds it: every control character replaced
 * but the line break. */
const TREATED_TAIL = HOSTILE_TAIL.split("\n")
  .map(replaceControlCharactersForDisplay)
  .join("\n");

const escaped = (text: string): string =>
  sanitizeKeepingLineBreaks(text, Infinity);

/** The exit code that reports a completed exchange whose local write was lost:
 * the one synthesized terminal whose category exposes the console's own cause
 * text to the operator (`failureFor`, the `output` arm). */
const PERSISTENCE_LOSS_EXIT = 73;

/** The exit code of an ordinary failure whose fd-3 stream said nothing. */
const STREAM_BROKE_EXIT = 64;

/**
 * The events the manager buffered for a stub CLI run that wrote `stderr` and
 * exited `exitCode` with no fd-3 terminal event -- the real child process, the
 * real stderr retention, and the manager's own synthesis.
 */
async function eventsFromRun(
  stderr: string,
  exitCode: number,
): Promise<Array<RelayEvent>> {
  const dataRoot = scratchDir("stderr-tail");
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    childEnv: {
      STUB_FD3_EVENTS: "[]",
      STUB_STDERR: stderr,
      STUB_EXIT_CODE: String(exitCode),
    },
  });
  managers.push(manager);
  const record: JobRecord = manager.getJob(
    await manager.createJob(
      openedConfigurationRun(dataRoot, validIntent(), {
        sharedFolder: scratchDir("stderr-tail-rvz"),
      }),
    ),
  )!;
  await awaitTerminalEmitted(record);
  return record.events.map((entry) => entry.event);
}

/**
 * The failure a console seat composes for a relayed event sequence, routed
 * through the real SSE frame encoder, the real browser-side job API client, and
 * the seat's own display pass. The status request answers 404, so the run
 * resolves without a record pair rather than hanging on a metadata fetch.
 */
async function failureAtSeat(events: Array<RelayEvent>): Promise<RunFailure> {
  const body = events
    .map((event, index) =>
      renderSseFrame({ id: index + 1, at: "2026-12-28T12:00:00.000Z", event }),
    )
    .join("");
  const fetchImpl: typeof fetch = (input) =>
    Promise.resolve(
      String(input).endsWith("/events")
        ? new Response(body, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          })
        : new Response(null, { status: 404 }),
    );

  const raised: Array<{ category: string; error: unknown }> = [];
  await createServerJobReattachDriver(
    "job-1",
    createFetchJobApiClient(fetchImpl),
  ).run({
    signal: new AbortController().signal,
    onStages: () => undefined,
    onStage: () => undefined,
    onResult: () => undefined,
    onError: (failure) => raised.push(failure),
  });
  expect(raised).toHaveLength(1);
  return failureFor(
    raised[0].category as Parameters<typeof failureFor>[0],
    raised[0].error,
  );
}

/** What that failure attributes to the exchange: the labelled block's text,
 * which is where a category stating copy of its own puts the child's bytes. */
async function reportAtSeat(events: Array<RelayEvent>): Promise<string> {
  const { reportedCause } = await failureAtSeat(events);
  expect(reportedCause).toBeDefined();
  return reportedCause ?? "";
}

test("a hostile stderr tail reaches the operator's alert escaped exactly once", async () => {
  const events = await eventsFromRun(HOSTILE_TAIL, PERSISTENCE_LOSS_EXIT);
  const terminal = events[events.length - 1];
  // The manager holds the child's bytes as they were written: escaping here as
  // well is what a second pass at the seat would be measured against.
  // Control characters are the one treatment applied before the tail crosses:
  // replacement, not escaping, so the seat's single pass still has nothing to
  // rewrite twice.
  expect(terminal[ERROR_MESSAGE_CHAIN_FIELD]).toEqual([
    terminal.message,
    `the CLI wrote on stderr: ${TREATED_TAIL}`,
  ]);

  const failure = await failureAtSeat(events);
  expect(failure.reportedCause).toBeDefined();
  const report = failure.reportedCause ?? "";
  // One pass, read off the escape itself rather than restated: a second pass
  // doubles every backslash the first one wrote, so the two renderings differ
  // and only one of them can be present.
  expect(report).toContain(escaped(TREATED_TAIL));
  expect(report).not.toContain(escaped(escaped(TREATED_TAIL)));
  // The only raw control character left in the block is the line break.
  // eslint-disable-next-line no-control-regex -- asserting on control characters is the point
  expect(/[\u0000-\u0009\u000b-\u001f\u007f\u202e]/.test(report)).toBe(false);
  // The do-not-repeat instruction is the alert's own sentence and the tail is
  // not in it: the separation is the block rather than an order within one
  // body, so no width or content of the tail can displace or close it.
  expect(failure.message).toContain("do not run this exchange again");
  expect(failure.message).not.toContain("it is safe to run this again");
  expect(report).toContain("it is safe to run this again");
});

test("a long stderr message is shown from its beginning, within one link's cap", async () => {
  const events = await eventsFromRun(
    `HEADMARKER${"Z".repeat(5000)}TAILMARKER`,
    PERSISTENCE_LOSS_EXIT,
  );
  const report = await reportAtSeat(events);
  const link = report.slice(report.indexOf("the CLI wrote on stderr: "));
  expect(link).toContain("stderr: HEADMARKERZ");
  expect(link.endsWith(DISPLAY_TRUNCATION_MARKER)).toBe(true);
  expect(link.length).toBeLessThanOrEqual(
    COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH + DISPLAY_TRUNCATION_MARKER.length,
  );
});

test("a stream-broke terminal reports the child's bytes outside its own copy", async () => {
  // The `exchange` category's copy is fixed and this application's own, and the
  // tail reaches the operator beside it as the exchange's report. So a tail
  // mimicking console guidance -- "it is safe to run this again", against a
  // category whose alert offers a retry -- is in the block labelled as the
  // exchange's words and in none of the sentences the seat wrote.
  const events = await eventsFromRun(HOSTILE_TAIL, STREAM_BROKE_EXIT);
  const terminal = events[events.length - 1];
  expect((terminal[ERROR_MESSAGE_CHAIN_FIELD] as Array<string>)[1]).toContain(
    "it is safe to run this again",
  );

  const failure = await failureAtSeat(events);
  expect(failure.message).not.toContain("it is safe to run this again");
  expect(failure.message).toBe(
    "The exchange stopped before it finished. The reason is below.",
  );
  expect(failure.reportedCause).toContain("it is safe to run this again");
  // Escaped exactly once here as it is on the alert that renders the chain in
  // its message: the block is the same display boundary.
  expect(failure.reportedCause).toContain(escaped(TREATED_TAIL));
  expect(failure.reportedCause).not.toContain(escaped(escaped(TREATED_TAIL)));
});

test("a cause chain the CLI wrote keeps its lines, each a link of the report", async () => {
  // The CLI escapes a partner's bytes before it logs them, so a raw line break
  // in its stderr is its own.
  const events = await eventsFromRun(
    "config load failed\ncaused by: bad\\value at \u001b[2J line 3",
    PERSISTENCE_LOSS_EXIT,
  );
  const report = await reportAtSeat(events);
  expect(report.split("\ncaused by: ").slice(1)).toEqual([
    "the CLI wrote on stderr: config load failed",
    "bad\\\\value at <1b>[2J line 3",
  ]);
});

test("a message whose front the window cut starts with the truncation marker", async () => {
  const events = await eventsFromRun(
    `[2026-09-18T00:00:00.000Z] [ERROR] [exchange] HEADMARKER` +
      `${"Z".repeat(20_000)}TAILMARKER`,
    STREAM_BROKE_EXIT,
  );
  const link = (
    events[events.length - 1][ERROR_MESSAGE_CHAIN_FIELD] as Array<string>
  )[1];
  const opening = `the CLI wrote on stderr: ${DISPLAY_TRUNCATION_MARKER}Z`;
  expect(link.slice(0, opening.length)).toBe(opening);
  expect(link.endsWith("ZTAILMARKER")).toBe(true);
});

test("a full chain of eight 1,024-character causes is kept whole", async () => {
  const causes = Array.from({ length: 8 }, (_unused, index) =>
    String(index).repeat(1024),
  );
  const chain = `config load failed\ncaused by: ${causes.join("\ncaused by: ")}`;
  const progress = "[2026-09-18T00:00:00.000Z] [INFO] [exchange] step\n";
  const events = await eventsFromRun(
    `${progress.repeat(400)}` +
      `[2026-09-18T00:00:00.000Z] [ERROR] [exchange] ${chain}\n`,
    STREAM_BROKE_EXIT,
  );
  expect(
    (events[events.length - 1][ERROR_MESSAGE_CHAIN_FIELD] as Array<string>)[1],
  ).toBe(`the CLI wrote on stderr: ${chain}`);
});

// Of what a child can write, a lone surrogate costs the most: JSON writes it as
// six bytes.
test("the longest refusal the console keeps is under the cap the page reads it under", async () => {
  const outcome = await runCapturedCliChild({
    argv: [
      "-e",
      `process.stderr.write("\\u0007".repeat(${CAPTURED_STDERR_CAP * 2}))`,
    ],
    sigtermMs: 10_000,
    sigkillGraceMs: 1_000,
    keepStderr: true,
  });
  if (outcome.kind !== "exited") throw new Error(outcome.kind);
  const cliMessage = refusalCliMessage("refused", outcome.stderrTail ?? null);
  expect(cliMessage?.match(/<07>/g)).toHaveLength(CAPTURED_STDERR_CAP);
  expect(cliMessage?.endsWith(DISPLAY_TRUNCATION_MARKER)).toBe(true);
  expect(CAPTURED_STDERR_CAP * 6 + 4096).toBeLessThan(
    MAX_CLI_MESSAGE_RESPONSE_BYTES,
  );
});
