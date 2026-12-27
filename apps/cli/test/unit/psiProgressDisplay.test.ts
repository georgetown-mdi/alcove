import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import logLibrary from "loglevel";

import {
  partnerProgressText,
  shownStepProgressText,
} from "@alcove/core/exchange/stepTimeLeft";
import type { ShownStepProgress } from "@alcove/core/exchange/stepTimeLeft";
import type { PsiProgress } from "@alcove/core/psi/participant";

import {
  createPsiProgressDisplay,
  formatDuration,
  formatValues,
  psiMilestoneText,
  terminalPsiStatusLine,
  withFirstRoundCountDisplay,
  type PsiStatusLine,
} from "../../src/psiProgressDisplay";

// The display an operator watches during the PSI phase: what the live line
// holds while one operation runs, when a completion line is worth logging, and
// that neither outlives the operation it reports on.

function started(elements: number): PsiProgress {
  return { operation: "processClientRequest", elements, state: "started" };
}

function progressed(elements: number, processed: number): PsiProgress {
  return {
    operation: "processClientRequest",
    elements,
    state: "progress",
    processed,
  };
}

function finished(elements: number, durationMs: number): PsiProgress {
  return {
    operation: "processClientRequest",
    elements,
    state: "finished",
    durationMs,
  };
}

function recordingStatusLine(): {
  line: PsiStatusLine;
  draws: Array<string>;
  clears: { count: number };
} {
  const draws: Array<string> = [];
  const clears = { count: 0 };
  return {
    line: {
      draw: (text: string) => draws.push(text),
      clear: () => {
        clears.count += 1;
      },
    },
    draws,
    clears,
  };
}

test("groups a millions-scale count into threes", () => {
  expect(formatValues(0)).toBe("0 values");
  expect(formatValues(999)).toBe("999 values");
  expect(formatValues(1000)).toBe("1,000 values");
  expect(formatValues(1_204_833)).toBe("1,204,833 values");
  expect(formatValues(1_204_833.9)).toBe("1,204,833 values");
});

test.each([
  [0, "0s"],
  [999, "0s"],
  [42_000, "42s"],
  [72_000, "1m 12s"],
  [3_600_000, "1h 00m"],
  [7_500_000, "2h 05m"],
])("renders %i ms as %s", (durationMs, expected) => {
  expect(formatDuration(durationMs)).toBe(expected);
});

test("the first-round count's completion line counts records", () => {
  expect(
    psiMilestoneText({
      operation: "countFirstRoundValues",
      elements: 120_000,
      state: "finished",
      durationMs: 60_000,
    }),
  ).toBe(
    "counting the values to send: 120,000 records in 1m 0s (2,000 records/s)",
  );
});

test("the first-round count display logs one line as the count starts, and none for a check that does not count", async () => {
  const lines: Array<string> = [];
  const params = {
    verbosity: 0,
    logFile: undefined,
    log: { info: (line: string) => lines.push(line) },
    onOwnProgress: undefined,
  };
  await withFirstRoundCountDisplay(params, () => Promise.resolve());
  expect(lines).toEqual([]);

  const counting = (state: PsiProgress["state"]): PsiProgress => ({
    operation: "countFirstRoundValues",
    elements: 2_000_000,
    state,
  });
  const refusal = new Error("too large");
  await expect(
    withFirstRoundCountDisplay(params, (report) => {
      for (const state of ["started", "finished", "started"] as const)
        report(counting(state));
      report({ ...counting("failed"), durationMs: 10 });
      return Promise.reject(refusal);
    }),
  ).rejects.toBe(refusal);
  expect(lines).toEqual([
    "Counting the values the first linkage key sends from 2,000,000 " +
      "records, to check they fit the first round's bound.",
  ]);
});

test("a completion line states the measured rate", () => {
  expect(psiMilestoneText(finished(120_000, 60_000))).toBe(
    "doubly-encrypting partner's data: 120,000 values in 1m 0s " +
      "(2,000 values/s)",
  );
});

test("a completion line drops a rate the figures do not support", () => {
  // An operation slower than one value a second: the rounded rate is nothing,
  // so the line states the count and the time and claims no throughput.
  expect(psiMilestoneText(finished(1, 4000))).toBe(
    "doubly-encrypting partner's data: 1 value in 4s",
  );
});

test.each([
  ["a quick operation", finished(5, 40)],
  [
    "an operation that failed",
    {
      operation: "processClientRequest",
      elements: 100,
      state: "failed",
      durationMs: 90_000,
    } satisfies PsiProgress,
  ],
  [
    "a report with no duration",
    {
      operation: "processClientRequest",
      elements: 100,
      state: "finished",
    } satisfies PsiProgress,
  ],
])("reports nothing for %s", (_name, progress) => {
  expect(psiMilestoneText(progress)).toBeUndefined();
});

test("a display with no status line still logs the completion", () => {
  const milestones: Array<string> = [];
  const display = createPsiProgressDisplay({
    milestone: (line) => milestones.push(line),
    now: () => 0,
  });

  display.report(started(120_000));
  display.report(finished(120_000, 60_000));

  expect(milestones).toStrictEqual([
    "doubly-encrypting partner's data: 120,000 values in 1m 0s " +
      "(2,000 values/s)",
  ]);
});

test("the live line updates on each tick and is dropped when the operation settles", () => {
  vi.useFakeTimers();
  try {
    const { line, draws, clears } = recordingStatusLine();
    let clock = 0;
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      now: () => clock,
      tickMs: 1000,
    });

    display.report(started(120_000));
    // Nothing is drawn before the first tick, so an operation that settles
    // quickly leaves the terminal untouched.
    expect(draws).toStrictEqual([]);

    clock = 1000;
    vi.advanceTimersByTime(1000);
    clock = 2000;
    vi.advanceTimersByTime(1000);
    expect(draws).toStrictEqual([
      "Step 2 of 2, working",
      "Step 2 of 2, working",
    ]);

    clock = 60_000;
    display.report(finished(120_000, 60_000));
    expect(clears.count).toBe(1);

    // The redraw stops with the operation: a later tick draws nothing.
    vi.advanceTimersByTime(5000);
    expect(draws).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test("the time left reaches the next redraw, not the terminal directly", () => {
  vi.useFakeTimers();
  try {
    const { line, draws } = recordingStatusLine();
    let clock = 0;
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      now: () => clock,
      tickMs: 1000,
    });

    display.report(started(120_000));
    // A count arriving before the first tick draws nothing on its own, so an
    // operation that settles inside the first second still leaves the terminal
    // untouched.
    display.report(progressed(120_000, 24_000));
    expect(draws).toStrictEqual([]);

    clock = 600_000;
    vi.advanceTimersByTime(1000);
    display.report(progressed(120_000, 48_000));
    clock = 1_200_000;
    display.report(progressed(120_000, 72_000));
    expect(draws).toStrictEqual(["Step 2 of 2, working"]);
    vi.advanceTimersByTime(1000);
    expect(draws.at(-1)).toBe("Step 2 of 2, about 10 min left");

    // The reports stop: the figure holds, then gives way to words.
    clock = 1_800_000;
    vi.advanceTimersByTime(1000);
    expect(draws.at(-1)).toBe("Step 2 of 2, about 10 min left");
    clock = 3_600_000;
    vi.advanceTimersByTime(1000);
    expect(draws.at(-1)).toBe("Step 2 of 2, still working");

    // The reports belong to the operation that made them: the next one opens
    // with no time left.
    display.report(finished(120_000, 2000));
    display.stage("stage 2 / 3");
    display.report(started(500));
    vi.advanceTimersByTime(1000);
    expect(draws.at(-1)).toBe("Key 2 of 3, step 2 of 2, working");
  } finally {
    vi.useRealTimers();
  }
});

test("a processed count with no operation open leaves the display alone", () => {
  vi.useFakeTimers();
  try {
    const { line, draws, clears } = recordingStatusLine();
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      now: () => 0,
      tickMs: 1000,
    });

    display.report(progressed(120_000, 24_000));
    vi.advanceTimersByTime(5000);
    expect(draws).toStrictEqual([]);
    expect(clears.count).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("a mid-operation report logs no completion line", () => {
  expect(psiMilestoneText(progressed(120_000, 24_000))).toBeUndefined();
});

test("a settled operation that drew nothing clears nothing", () => {
  vi.useFakeTimers();
  try {
    const { line, clears } = recordingStatusLine();
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      now: () => 0,
      tickMs: 1000,
    });

    display.report(started(5));
    display.report(finished(5, 40));

    expect(clears.count).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("close drops the line and stops the redraw of an operation still running", () => {
  vi.useFakeTimers();
  try {
    const { line, draws, clears } = recordingStatusLine();
    let clock = 0;
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      now: () => clock,
      tickMs: 1000,
    });

    display.report(started(120_000));
    clock = 1000;
    vi.advanceTimersByTime(1000);
    expect(draws).toHaveLength(1);

    display.close();
    expect(clears.count).toBe(1);

    vi.advanceTimersByTime(5000);
    expect(draws).toHaveLength(1);
    // Idempotent: a second close has nothing left to drop.
    display.close();
    expect(clears.count).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

// A failed operation clears the line and logs no figures; the run reports the
// failure itself.
test("a failed operation clears the line and logs nothing", () => {
  vi.useFakeTimers();
  try {
    const { line, clears } = recordingStatusLine();
    const milestones: Array<string> = [];
    let clock = 0;
    const display = createPsiProgressDisplay({
      milestone: (text) => milestones.push(text),
      statusLine: line,
      now: () => clock,
      tickMs: 1000,
    });

    display.report(started(120_000));
    clock = 1000;
    vi.advanceTimersByTime(1000);
    display.report({
      operation: "processClientRequest",
      elements: 120_000,
      state: "failed",
      durationMs: 1000,
    });

    expect(clears.count).toBe(1);
    expect(milestones).toStrictEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test("a log line during a live operation drops the row and the next tick redraws it", () => {
  vi.useFakeTimers();
  try {
    const { line, draws, clears } = recordingStatusLine();
    let clearBeforeEachLogLine: (() => void) | undefined;
    let removed = false;
    let clock = 0;
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      clearBeforeLogLine: (clearLine) => {
        clearBeforeEachLogLine = clearLine;
        return () => {
          removed = true;
        };
      },
      now: () => clock,
      tickMs: 1000,
    });

    display.report(started(120_000));
    clock = 1000;
    vi.advanceTimersByTime(1000);
    expect(draws).toHaveLength(1);

    // The log line is about to be written: the live row goes first, so the
    // warning lands on a row of its own.
    clearBeforeEachLogLine?.();
    expect(clears.count).toBe(1);

    clock = 2000;
    vi.advanceTimersByTime(1000);
    expect(draws).toStrictEqual([
      "Step 2 of 2, working",
      "Step 2 of 2, working",
    ]);

    display.close();
    expect(removed).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("a display with no live line leaves the log lines alone", () => {
  let installed = false;
  const display = createPsiProgressDisplay({
    milestone: () => {},
    clearBeforeLogLine: () => {
      installed = true;
      return () => {};
    },
    now: () => 0,
  });

  display.report(started(5));
  display.close();

  expect(installed).toBe(false);
});

// Which runs get a live line. A pipe, a --log-file, a terminal taking no cursor
// escapes, a quiet run and a verbose one each take the completion lines alone --
// a redraw either lands in a log, prints its escapes, or collides with the debug
// stream.
const originalIsTty = process.stderr.isTTY;
const originalColumns = process.stderr.columns;
const originalTerm = process.env.TERM;
const originalLevel = logLibrary.getLevel();

afterEach(() => {
  process.stderr.isTTY = originalIsTty;
  process.stderr.columns = originalColumns;
  process.env.TERM = originalTerm;
  logLibrary.setDefaultLevel(originalLevel);
});

// A terminal run at the default level with no redirect: the case every gate
// below turns off one at a time.
function defaultTerminalRun(): void {
  process.stderr.isTTY = true;
  process.env.TERM = "xterm-256color";
  logLibrary.setDefaultLevel(logLibrary.levels.INFO);
}

test("a non-terminal stderr takes no live line", () => {
  defaultTerminalRun();
  process.stderr.isTTY = false;

  expect(
    terminalPsiStatusLine({ verbosity: 0, logFile: undefined }),
  ).toBeUndefined();
});

test("a run whose diagnostics go to a log file takes no live line", () => {
  defaultTerminalRun();

  expect(
    terminalPsiStatusLine({ verbosity: 0, logFile: "/tmp/run.log" }),
  ).toBeUndefined();
});

test("a dumb terminal takes no live line", () => {
  defaultTerminalRun();
  process.env.TERM = "dumb";

  expect(
    terminalPsiStatusLine({ verbosity: 0, logFile: undefined }),
  ).toBeUndefined();
});

test("a verbose or quiet run takes no live line", () => {
  defaultTerminalRun();
  expect(
    terminalPsiStatusLine({ verbosity: 1, logFile: undefined }),
  ).toBeUndefined();

  logLibrary.setDefaultLevel(logLibrary.levels.WARN);
  expect(
    terminalPsiStatusLine({ verbosity: 0, logFile: undefined }),
  ).toBeUndefined();

  logLibrary.setDefaultLevel(logLibrary.levels.SILENT);
  expect(
    terminalPsiStatusLine({ verbosity: 0, logFile: undefined }),
  ).toBeUndefined();
});

// Capture what a status line writes to stderr, with the stream mocked so no
// escape reaches the test runner's own output.
function statusWrites(use: (line: PsiStatusLine | undefined) => void): {
  written: Array<string>;
} {
  const written: Array<string> = [];
  const write = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
  try {
    use(terminalPsiStatusLine({ verbosity: 0, logFile: undefined }));
  } finally {
    write.mockRestore();
  }
  return { written };
}

test("a terminal run redraws one line in place", () => {
  defaultTerminalRun();

  const { written } = statusWrites((line) => {
    line?.draw("Step 1 of 2, about 5 min left");
    line?.clear();
  });

  // Back to the start of the line, then erase what a longer previous draw left
  // past the new text.
  expect(written).toStrictEqual([
    "\rStep 1 of 2, about 5 min left\x1b[K",
    "\r\x1b[K",
  ]);
});

// What each width leaves of a line. 40 columns is an 80-column window with its
// text at twice the size (docs/ACCESSIBILITY.md, 1.4.4).
test.each([
  [
    40,
    "Key 25 of 25, step 2 of 2, less than a minute left",
    "step 2 of 2, less than a minute left",
  ],
  [40, partnerProgressText(100), "their current calculation is 100% done"],
  [40, partnerProgressText(0), "their current calculation has started"],
  [20, "Step 1 of 2, about 5 min left", "about 5 min left"],
  // The last column stays free, so the row does not wrap and the next draw's
  // carriage return still reaches the line it replaces.
  [20, "Waiting for your partner", "Waiting for your pa"],
])(
  "on a terminal %i columns wide, the live line %j is %j",
  (columns, text, drawn) => {
    defaultTerminalRun();
    process.stderr.columns = columns;

    const { written } = statusWrites((line) => line?.draw(text));

    expect(written).toStrictEqual([`\r${drawn}\x1b[K`]);
  },
);

test.each([undefined, 0])(
  "a terminal reporting %s columns takes the line as composed",
  (columns) => {
    defaultTerminalRun();
    // Typed through the optional shape: a stderr can hold no `columns` at all,
    // and a pty with no window size set reports 0.
    const stderrWidth: { columns?: number } = process.stderr;
    stderrWidth.columns = columns;

    const { written } = statusWrites((line) => {
      line?.draw("Step 1 of 2, about 5 min left");
    });

    expect(written).toStrictEqual(["\rStep 1 of 2, about 5 min left\x1b[K"]);
  },
);

test("a wedged stderr drops the line rather than raising", () => {
  defaultTerminalRun();
  const write = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((): never => {
      throw new Error("EPIPE");
    });
  try {
    const line = terminalPsiStatusLine({ verbosity: 0, logFile: undefined });
    expect(() => line?.draw("Step 1 of 2, about 5 min left")).not.toThrow();
  } finally {
    write.mockRestore();
  }
});

test("the live line states the partner's figure while this party waits, is put back after a log line clears it, and is cleared with the figure", () => {
  vi.useFakeTimers();
  try {
    const { line, draws, clears } = recordingStatusLine();
    let clearBeforeLogLine: (() => void) | undefined;
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      clearBeforeLogLine: (clear) => {
        clearBeforeLogLine = clear;
        return () => {};
      },
      now: () => 0,
      tickMs: 1000,
    });

    display.partnerProgress(40);
    expect(draws).toStrictEqual([
      "Waiting for your partner: their current calculation is 40% done",
    ]);

    clearBeforeLogLine?.();
    expect(clears.count).toBe(1);
    vi.advanceTimersByTime(1000);
    expect(draws).toHaveLength(2);
    expect(draws.at(-1)).toBe(
      "Waiting for your partner: their current calculation is 40% done",
    );

    display.partnerProgress(undefined);
    expect(clears.count).toBe(2);
    vi.advanceTimersByTime(5000);
    expect(draws).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

test("this party's own operation takes the live line over the partner's figure", () => {
  vi.useFakeTimers();
  try {
    const { line, draws } = recordingStatusLine();
    let clock = 0;
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      now: () => clock,
      tickMs: 1000,
    });

    display.partnerProgress(40);
    display.report(started(120_000));
    display.partnerProgress(50);
    clock = 1000;
    vi.advanceTimersByTime(1000);
    expect(draws.at(-1)).toBe("Step 2 of 2, working");

    display.report(finished(120_000, 1000));
    vi.advanceTimersByTime(1000);
    expect(draws.at(-1)).toBe(
      "Waiting for your partner: their current calculation is 50% done",
    );
  } finally {
    vi.useRealTimers();
  }
});

test("a wait on a partner that sends no progress is drawn after a second, with no time, and stays through short gaps", () => {
  vi.useFakeTimers();
  try {
    const { line, draws, clears } = recordingStatusLine();
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      now: () => 0,
      tickMs: 1000,
    });

    // A wait shorter than a second draws nothing.
    display.partnerWait(true);
    display.partnerWait(false);
    vi.advanceTimersByTime(5000);
    expect(draws).toStrictEqual([]);

    display.partnerWait(true);
    vi.advanceTimersByTime(1000);
    expect(draws).toStrictEqual(["Waiting for your partner"]);
    display.partnerWait(false);
    vi.advanceTimersByTime(500);
    display.partnerWait(true);
    vi.advanceTimersByTime(500);
    expect(clears.count).toBe(0);
    display.partnerWait(false);
    vi.advanceTimersByTime(1000);
    expect(clears.count).toBe(1);

    // This party's own step takes the line at once.
    display.partnerWait(true);
    vi.advanceTimersByTime(1000);
    display.report(started(500));
    expect(clears.count).toBe(2);
    display.report(finished(500, 10));

    display.partnerWait(true);
    vi.advanceTimersByTime(1000);
    display.partnerWait(false);
    display.close();
    expect(clears.count).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test.each([101, -1, 4.5, "42" as unknown as number])(
  "a partner figure of %s draws nothing",
  (percent) => {
    const { line, draws } = recordingStatusLine();
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
    });
    display.partnerProgress(percent);
    expect(draws).toStrictEqual([]);
    display.close();
  },
);

test("a partner figure of 0 reads as a calculation that has started", () => {
  const { line, draws } = recordingStatusLine();
  const display = createPsiProgressDisplay({
    milestone: () => {},
    statusLine: line,
  });
  display.partnerProgress(0);
  expect(draws).toStrictEqual([
    "Waiting for your partner: their current calculation has started",
  ]);
  display.close();
});

describe("a partner reached with no connection open yet", () => {
  const REACHED = "Reached your partner. Trying to connect to them";

  test("is stated once however many attempts reach it, and cleared as the connection settles", () => {
    const { line, draws, clears } = recordingStatusLine();
    const milestones: Array<string> = [];
    const display = createPsiProgressDisplay({
      milestone: (text) => milestones.push(text),
      statusLine: line,
    });
    display.partnerReached();
    display.partnerReached();
    expect(draws).toStrictEqual([REACHED]);
    expect(clears.count).toBe(0);

    display.connectionSettled();
    expect(clears.count).toBe(1);

    display.partnerReached();
    expect(draws).toStrictEqual([REACHED]);
    expect(milestones).toStrictEqual([]);
    display.close();
  });

  test("a connection that settles with no partner reached touches no line", () => {
    const { line, draws, clears } = recordingStatusLine();
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
    });
    display.connectionSettled();
    expect(draws).toStrictEqual([]);
    expect(clears.count).toBe(0);
    display.close();
  });

  test("is drawn again after a log line cleared it, and not past the close", () => {
    vi.useFakeTimers();
    try {
      const { line, draws } = recordingStatusLine();
      let beforeLogLine = () => {};
      const display = createPsiProgressDisplay({
        milestone: () => {},
        statusLine: line,
        tickMs: 1000,
        clearBeforeLogLine: (clear) => {
          beforeLogLine = clear;
          return () => {};
        },
      });
      display.partnerReached();
      beforeLogLine();
      vi.advanceTimersByTime(1000);
      expect(draws).toStrictEqual([REACHED, REACHED]);

      display.close();
      vi.advanceTimersByTime(5000);
      expect(draws).toStrictEqual([REACHED, REACHED]);
    } finally {
      vi.useRealTimers();
    }
  });

  test("a display with no status line logs nothing for it", () => {
    const milestones: Array<string> = [];
    const display = createPsiProgressDisplay({
      milestone: (text) => milestones.push(text),
    });
    display.partnerReached();
    display.connectionSettled();
    display.close();
    expect(milestones).toStrictEqual([]);
  });
});

test("a partner figure after close draws nothing", () => {
  vi.useFakeTimers();
  try {
    const { line, draws } = recordingStatusLine();
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine: line,
      tickMs: 1000,
    });
    display.close();
    display.partnerProgress(40);
    vi.advanceTimersByTime(5000);
    expect(draws).toStrictEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test("a display with no status line logs nothing for the partner's figure", () => {
  const milestones: Array<string> = [];
  const display = createPsiProgressDisplay({
    milestone: (line) => milestones.push(line),
  });
  display.partnerProgress(40);
  display.partnerProgress(undefined);
  expect(milestones).toStrictEqual([]);
});

describe("this party's own progress, reported", () => {
  /** A display with no line whose reports of its own step are recorded. */
  function reportingDisplay(statusLine?: PsiStatusLine) {
    const reported: Array<ShownStepProgress | undefined> = [];
    const clock = { ms: 0 };
    const display = createPsiProgressDisplay({
      milestone: () => {},
      statusLine,
      onOwnProgress: (shown) => reported.push(shown),
      now: () => clock.ms,
      tickMs: 1000,
    });
    /** Moves the clock to `minutes` in, then lets one redraw pass. */
    const tickAt = (minutes: number): void => {
      clock.ms = minutes * 60_000;
      vi.advanceTimersByTime(1000);
    };
    return { display, reported, clock, tickAt };
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  test("with no terminal, nothing is reported before a time left, then each change once, then a clear", () => {
    const { display, reported, clock, tickAt } = reportingDisplay();
    display.stage("stage 2 / 3");
    display.report(started(100));
    tickAt(1);
    display.report(progressed(100, 10));
    tickAt(1.5);
    expect(reported).toStrictEqual([]);

    clock.ms = 2 * 60_000;
    display.report(progressed(100, 20));
    // Reported at the redraw, as the line is drawn.
    expect(reported).toStrictEqual([]);
    tickAt(2);
    const step = { step: "second", key: 2, keys: 3 };
    expect(reported).toStrictEqual([{ ...step, minutesLeft: 8 }]);
    tickAt(2.1);
    expect(reported).toHaveLength(1);

    tickAt(5000);
    tickAt(5001);
    expect(reported.slice(1)).toStrictEqual([step]);

    display.report(finished(100, 60_000));
    expect(reported.slice(2)).toStrictEqual([undefined]);
    vi.advanceTimersByTime(5000);
    expect(reported).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a step that ends before it has a time left reports nothing", () => {
    const { display, reported, tickAt } = reportingDisplay();
    display.report(started(100));
    tickAt(1);
    display.report(finished(100, 60_000));
    expect(reported).toStrictEqual([]);
  });

  test("what is reported gives the words the terminal's line shows", () => {
    const { line, draws } = recordingStatusLine();
    const { display, reported, clock, tickAt } = reportingDisplay(line);
    display.report(started(100));
    for (const minute of [1, 2, 3, 4]) {
      clock.ms = minute * 60_000;
      display.report(progressed(100, minute * 10));
      tickAt(minute);
    }
    expect(
      reported.map((shown) => shownStepProgressText(shown!)),
    ).toStrictEqual(draws.filter((text) => text.endsWith(" left")));
    expect(reported).toHaveLength(3);
  });

  test("many reports within a second make one report at the redraw", () => {
    const { display, reported, clock, tickAt } = reportingDisplay();
    display.report(started(1000));
    clock.ms = 60_000;
    display.report(progressed(1000, 10));
    for (let done = 11; done < 500; done += 1) {
      clock.ms = 120_000 + done;
      display.report(progressed(1000, done));
    }
    tickAt(2.1);
    expect(reported).toHaveLength(1);
  });

  test("close stops the reports and sends no clear", () => {
    const { display, reported, clock, tickAt } = reportingDisplay();
    display.report(started(100));
    clock.ms = 60_000;
    display.report(progressed(100, 10));
    clock.ms = 120_000;
    display.report(progressed(100, 20));
    tickAt(2);
    display.close();
    tickAt(5000);
    expect(reported).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("the first-round count reports its own step", async () => {
    const reported: Array<ShownStepProgress | undefined> = [];
    const count = (
      state: PsiProgress["state"],
      processed?: number,
    ): PsiProgress => ({
      operation: "countFirstRoundValues",
      elements: 100,
      state,
      ...(processed !== undefined && { processed }),
    });
    await withFirstRoundCountDisplay(
      {
        verbosity: 0,
        logFile: undefined,
        log: { info: () => {} },
        onOwnProgress: (shown) => reported.push(shown),
      },
      async (report) => {
        report(count("started"));
        await vi.advanceTimersByTimeAsync(60_000);
        report(count("progress", 10));
        await vi.advanceTimersByTimeAsync(60_000);
        report(count("progress", 20));
        await vi.advanceTimersByTimeAsync(1000);
        report(count("finished"));
      },
    );
    expect(reported).toStrictEqual([
      { step: "count", minutesLeft: 8 },
      undefined,
    ]);
  });
});
