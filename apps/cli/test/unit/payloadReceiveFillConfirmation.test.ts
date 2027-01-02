import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import PSI from "@openmined/psi.js";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { OperatorConfigError } from "@alcove/errors/errors";
import { prepareForExchange, runExchange } from "@alcove/exchange/exchange";
import { getLogger } from "@alcove/untrusted-text/logger";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderOperatorSuppliedText,
  redactAndSanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  DEFAULT_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { MessageConnection } from "@alcove/connection/messageConnection";

vi.mock("../../src/util/prompt", async () => {
  const actual = await vi.importActual<typeof import("../../src/util/prompt")>(
    "../../src/util/prompt",
  );
  return { ...actual, promptConfirm: vi.fn() };
});

import type { WarningEvent } from "@alcove/cli-contract";

import { persistFilledPayloadReceive, saveConfig } from "../../src/config";
import {
  buildErrorEvent,
  buildPayloadReceiveTakenEvent,
  classifyTerminalError,
  type EventStreamEmitter,
} from "../../src/eventStream";
import {
  payloadReceiveFillConfirmation,
  payloadReceiveTakenNotice,
  reportPayloadReceiveFill,
} from "../../src/termsChange";
import {
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";
import { promptConfirm } from "../../src/util/prompt";
import { captureStdio } from "../loggingTestSupport";

// Agency B runs from a configuration listing no payload columns it receives,
// against Agency A, whose metadata sends `notes` and `county`: B's first run
// with the handlers `alcove exchange` passes the library.

const promptConfirmMock = vi.mocked(promptConfirm);
const psiLibrary = await PSI();

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];

function metadataWith(...sent: string[]): Metadata {
  return [
    ...inferMetadata(LINKAGE_COLUMNS, []),
    ...sent.map((name) => ({
      name,
      type: "other" as const,
      role: "payload" as const,
      isPayload: true,
    })),
  ];
}

// The SSNs and dates of birth are ones the cleaning keeps, and the two parties'
// SSNs differ.
function rowsFor(metadata: Metadata, prefix: "a" | "b") {
  return ["Carol", "Elizabeth", `${prefix}-only`].map((first, i) => {
    const cells: Record<string, string> = {
      first_name: first,
      ssn: `${prefix === "a" ? "2" : "3"}2345678${i}`,
      dob: `1980-01-0${i + 1}`,
    };
    return Object.fromEntries(
      metadata.map(({ name }) => [
        name,
        cells[name] ?? `${prefix}-${name}-${i}`,
      ]),
    );
  });
}

let dir: string;
let config: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-receive-fill-"));
  config = path.join(dir, "b.yaml");
  saveConfig(config, {
    connection: { channel: "filedrop", path: "/mnt/b" },
    linkageTerms: getDefaultLinkageTerms(
      "Agency B",
      inferMetadata(LINKAGE_COLUMNS, []),
    ),
    metadata: metadataWith(),
  });
  promptConfirmMock.mockReset();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function readSpec(): ExchangeSpec {
  return parseExchangeSpec(YAML.parse(fs.readFileSync(config, "utf8")));
}

const isTermsOrDecisionFrame = (m: unknown): boolean =>
  typeof m === "object" &&
  m !== null &&
  ("linkageTerms" in m || "decision" in m);

async function firstRun(
  interactive: boolean,
  configWrittenAfterChecks = false,
) {
  const [connA, connB] = createMessagePipe();
  const bSent: unknown[] = [];
  const capturingB: MessageConnection = {
    send: (m: unknown) => {
      bSent.push(m);
      return connB.send(m);
    },
    receive: (timeoutMs?: number) => connB.receive(timeoutMs),
    close: () => connB.close(),
    setInboundFrameCap: connB.setInboundFrameCap?.bind(connB),
  };
  const spec = readSpec();
  const bMetadata = spec.metadata!;
  const bPrepared = prepareForExchange(
    spec,
    "Agency B",
    rowsFor(bMetadata, "b"),
    bMetadata.map(({ name }) => name),
  );
  const aMetadata = metadataWith("notes", "county");
  const aPrepared = prepareForExchange(
    {
      metadata: aMetadata,
      linkageTerms: getDefaultLinkageTerms(
        "Agency A",
        inferMetadata(LINKAGE_COLUMNS, []),
      ),
    },
    "Agency A",
    rowsFor(aMetadata, "a"),
    aMetadata.map(({ name }) => name),
  );
  const onPayloadReceiveFill = payloadReceiveFillConfirmation({
    configPath: config,
    configWrittenAfterChecks,
    interactive,
    log: getLogger("exchange"),
  });
  const stdio = captureStdio();
  try {
    const [aOutcome, bOutcome] = await Promise.allSettled([
      runExchange(connA, "initiator", aPrepared, { psiLibrary }),
      runExchange(capturingB, "responder", bPrepared, {
        psiLibrary,
        ...(onPayloadReceiveFill !== undefined ? { onPayloadReceiveFill } : {}),
        onPayloadReceiveFilled: (columns) =>
          persistFilledPayloadReceive(config, columns),
      }),
    ]);
    return { aOutcome, bOutcome, bSent, stderr: stdio.stderrWrites.join("") };
  } finally {
    stdio.restore();
  }
}

/** The one heading, under a blank row, and the columns under it. */
const NEW_COLUMNS_SHOWN =
  /(^|\n)\nColumns your partner sends you that your terms do not list:\n {2}notes\n {2}county\n/;

const receivedColumns = (spec: ExchangeSpec) =>
  spec.linkageTerms.payload?.receive?.map(({ name }) => name);

describe("an attended first run", () => {
  test("shows the partner's declared columns, and confirming records them and continues", async () => {
    promptConfirmMock.mockResolvedValue(true);
    const { aOutcome, bOutcome, stderr } = await firstRun(true);
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    expect(promptConfirmMock.mock.calls[0][0]).toContain(
      "linkage_terms.payload.receive",
    );
    expect(stderr).toMatch(NEW_COLUMNS_SHOWN);
    expect(stderr).not.toContain("declare payload columns it sends you");
    expect(aOutcome.status).toBe("fulfilled");
    expect(bOutcome.status).toBe("fulfilled");
    expect(receivedColumns(readSpec())).toEqual(["notes", "county"]);
  });

  test("declining ends the run before this party sends any key or payload and records no receive columns", async () => {
    promptConfirmMock.mockResolvedValue(false);
    const before = fs.readFileSync(config, "utf8");
    const { aOutcome, bOutcome, bSent } = await firstRun(true);
    expect(bOutcome.status).toBe("rejected");
    const error = (bOutcome as PromiseRejectedResult).reason as Error;
    expect(error).toBeInstanceOf(OperatorConfigError);
    expect(renderFailureForOperator(error)).toBe(
      "You did not accept the payload columns your partner declares it " +
        "sends you, so the exchange stopped before sending any of your " +
        "linkage keys or payload, and no columns you receive were recorded in " +
        "the configuration.\nRun the exchange again to be asked again, or " +
        "ask your partner about the columns.",
    );
    expect(exitCodeForError(error)).toBe(64);
    expect(classifyTerminalError(error, "prepare")).toBe("config");
    expect(buildErrorEvent(error, "prepare").termsChange).toEqual({
      proposalWritten: false,
      received: { added: ["notes", "county"], removed: [] },
      otherTerms: [],
    });
    expect(aOutcome.status).toBe("rejected");
    expect(bSent.every(isTermsOrDecisionFrame)).toBe(true);
    expect(fs.readFileSync(config, "utf8")).toBe(before);
  });
});

describe("an attended first run of an online setup", () => {
  test("words the prompt for a configuration the run has yet to write", async () => {
    promptConfirmMock.mockResolvedValue(true);
    const { stderr } = await firstRun(true, true);
    expect(stderr).toMatch(NEW_COLUMNS_SHOWN);
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    expect(promptConfirmMock.mock.calls[0][0]).toBe(
      `Receive these columns, record them as linkage_terms.payload.receive in the configuration this run writes to ${redactAndRenderOperatorSuppliedText(operatorSuppliedText(config))}, and continue this exchange?`,
    );
  });

  test("declining states that no configuration was written, and does not advise running again", async () => {
    promptConfirmMock.mockResolvedValue(false);
    const { bOutcome } = await firstRun(true, true);
    expect(bOutcome.status).toBe("rejected");
    const error = (bOutcome as PromiseRejectedResult).reason as Error;
    expect(error).toBeInstanceOf(OperatorConfigError);
    expect(renderFailureForOperator(error)).toMatch(
      /stopped before sending any of your linkage keys or payload, and no configuration was written\.\nAsk your partner about the columns\.$/,
    );
    expect(renderFailureForOperator(error)).not.toContain(
      "Run the exchange again",
    );
    expect(exitCodeForError(error)).toBe(64);
  });
});

describe("an unattended first run", () => {
  test("takes the partner's declared columns without asking and records them", async () => {
    const { aOutcome, bOutcome } = await firstRun(false);
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(aOutcome.status).toBe("fulfilled");
    expect(bOutcome.status).toBe("fulfilled");
    expect(receivedColumns(readSpec())).toEqual(["notes", "county"]);
  });
});

describe("the unattended fill notice", () => {
  test("names each column escaped once and the configuration written to", () => {
    expect(
      payloadReceiveTakenNotice(
        ["back\\slash", "bell\u0007", "zip\u202e"],
        "/srv/alcove.yaml",
      ),
    ).toBe(
      "this run took the payload columns your partner declares " +
        'it sends you, without asking: "back\\\\slash", "bell\\x07", ' +
        '"zip\\u202e". They were written to /srv/alcove.yaml as ' +
        "linkage_terms.payload.receive, and later exchanges refuse a " +
        "partner that sends a different list.",
    );
  });

  test("says the columns were written nowhere when there is no configuration", () => {
    expect(payloadReceiveTakenNotice(["notes"], undefined)).toBe(
      "this run took the payload columns your partner declares " +
        'it sends you, without asking: "notes". They were not written to ' +
        "any configuration.",
    );
  });

  test("keeps the notice within the warning cap when many long names are cut", () => {
    const columns = Array.from(
      { length: 200 },
      (_, index) => `column_${String(index)}_${"x".repeat(200)}`,
    );
    const notice = payloadReceiveTakenNotice(columns, "/srv/alcove.yaml");
    expect(notice.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
    expect(notice).toContain(DISPLAY_TRUNCATION_MARKER);
  });

  test("shows a double quote inside a column name escaped, so the name stays one quoted column", () => {
    expect(payloadReceiveTakenNotice(['x", "injected'], undefined)).toBe(
      "this run took the payload columns your partner declares " +
        'it sends you, without asking: "x\\", \\"injected". They were not ' +
        "written to any configuration.",
    );
  });

  test("redacts a dangling private-key marker within its own column name, keeping the names after it", () => {
    expect(
      payloadReceiveTakenNotice(
        ["-----BEGIN OPENSSH PRIVATE KEY-----abc", "after"],
        undefined,
      ),
    ).toBe(
      "this run took the payload columns your partner declares " +
        'it sends you, without asking: "[redacted private key]", "after". ' +
        "They were not written to any configuration.",
    );
  });

  test("cuts many long partner column names short, keeping the whole line within the warning cap and the configuration it names", () => {
    const columns = Array.from(
      { length: 200 },
      (_, index) => `column_${String(index)}_${"x".repeat(200)}`,
    );
    const notice = payloadReceiveTakenNotice(columns, "/srv/alcove.yaml");
    expect(notice.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
    expect(notice).toContain(
      `${DISPLAY_TRUNCATION_MARKER}. They were written to /srv/alcove.yaml as linkage_terms.payload.receive, and later exchanges refuse a partner that sends a different list.`,
    );
  });

  test("goes through the unfiltered writer and the event stream on an unattended run that took a column, and a fill recorded in a configuration is otherwise logged at info", () => {
    const outcomes = [
      { columns: ["notes"], recordedIn: "alcove.yaml", unattended: true },
      { columns: ["notes"], recordedIn: undefined, unattended: true },
      { columns: [], recordedIn: "alcove.yaml", unattended: true },
      { columns: [], recordedIn: undefined, unattended: true },
      { columns: ["notes"], recordedIn: "alcove.yaml", unattended: false },
      { columns: ["notes"], recordedIn: undefined, unattended: false },
    ].map(({ columns, recordedIn, unattended }) => {
      const written: string[] = [];
      const logged: string[] = [];
      const { emitter, emitted } = recordingEmitter();
      reportPayloadReceiveFill({
        columns,
        recordedIn,
        unattendedWriter: unattended ? (line) => written.push(line) : undefined,
        eventStream: emitter,
        log: { info: (message) => logged.push(message) },
      });
      return [written.length, emitted.length, logged.length];
    });
    expect(outcomes).toEqual([
      [1, 1, 0],
      [1, 1, 0],
      [0, 0, 1],
      [0, 0, 0],
      [0, 0, 1],
      [0, 0, 0],
    ]);
  });
});

/** An emitter recording each event this module can build, and nothing else. */
function recordingEmitter(): {
  emitter: EventStreamEmitter;
  emitted: WarningEvent[];
} {
  const emitted: WarningEvent[] = [];
  const unexpected = (): void => {
    throw new Error("the fill emitted an event other than its warning");
  };
  const emitter: EventStreamEmitter = {
    stages: unexpected,
    stage: unexpected,
    stageEnd: unexpected,
    waitingForPartner: unexpected,
    partnerReached: unexpected,
    partnerProgress: unexpected,
    ownProgress: unexpected,
    finishingRecord: unexpected,
    warning: unexpected,
    payloadReceiveTaken: (message, shownColumns, columnCount) =>
      emitted.push(
        buildPayloadReceiveTakenEvent(message, shownColumns, columnCount),
      ),
    logFileLoss: unexpected,
    partnerCertificatePinned: unexpected,
    invitationRelayEnrollment: unexpected,
    metrics: unexpected,
    result: unexpected,
    error: unexpected,
  };
  return { emitter, emitted };
}

/** The one event an unattended fill of `columns` into `recordedIn` emits. */
function takenEvent(
  columns: string[],
  recordedIn: string | undefined,
): WarningEvent {
  const { emitter, emitted } = recordingEmitter();
  reportPayloadReceiveFill({
    columns,
    recordedIn,
    unattendedWriter: () => undefined,
    eventStream: emitter,
    log: { info: () => undefined },
  });
  expect(emitted).toHaveLength(1);
  return emitted[0];
}

const TAKEN_HEADING =
  "this run took the payload columns your partner declares it sends you, without asking: ";

/**
 * The stderr line the unattended fill writes, sized as the line alone sizes
 * it: the list is cut to the budget its own tail leaves, the configuration
 * path rendered as the operator typed it.
 */
function lineSizedByItsOwnTail(columns: string[], recordedIn: string): string {
  const tail = `. They were written to ${redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(recordedIn),
  )} as linkage_terms.payload.receive, and later exchanges refuse a partner that sends a different list.`;
  const budget =
    WARNING_MESSAGE_MAX_DISPLAY_LENGTH -
    TAKEN_HEADING.length -
    tail.length -
    DISPLAY_TRUNCATION_MARKER.length;
  let taken = "";
  for (const name of columns) {
    const quoted = `"${redactAndSanitizeForDisplay(name).replaceAll('"', '\\"')}"`;
    const next = taken === "" ? quoted : `${taken}, ${quoted}`;
    if (next.length > budget) {
      taken += DISPLAY_TRUNCATION_MARKER;
      break;
    }
    taken = next;
  }
  return `${TAKEN_HEADING}${taken}${tail}`;
}

describe("the unattended fill line beside an event stream", () => {
  const recordedIn = "/srv/caf\u00e9\\d\u00e4ta/alcove.yaml";

  /** The line and the event one unattended fill of `columns` writes. */
  function lineAndEvent(columns: string[]): {
    line: string;
    event: WarningEvent;
  } {
    const written: string[] = [];
    const { emitter, emitted } = recordingEmitter();
    reportPayloadReceiveFill({
      columns,
      recordedIn,
      unattendedWriter: (line) => written.push(line),
      eventStream: emitter,
      log: { info: () => undefined },
    });
    expect(written).toHaveLength(1);
    expect(emitted).toHaveLength(1);
    return { line: written[0], event: emitted[0] };
  }

  test("cuts the stderr list against its own tail, not the escaped path's", () => {
    const lineTail = lineSizedByItsOwnTail([], recordedIn).slice(
      TAKEN_HEADING.length,
    );
    const lineBudget =
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH -
      TAKEN_HEADING.length -
      lineTail.length -
      DISPLAY_TRUNCATION_MARKER.length;
    // Whole names fill the budget the line's tail leaves exactly, the last
    // one short enough to pass the per-name budget untouched.
    const names: string[] = [];
    let listedLength = -", ".length;
    while (lineBudget - listedLength > 200) {
      const name = `column_${String(names.length).padStart(3, "0")}_xxxxxxxx`;
      names.push(name);
      listedLength += `, "${name}"`.length;
    }
    const filler = "f".repeat(lineBudget - listedLength - `, ""`.length);
    const columns = [...names, filler, "one_past_the_budget"];

    const { line, event } = lineAndEvent(columns);
    expect(line).toBe(lineSizedByItsOwnTail(columns, recordedIn));
    expect(line).toContain(`"${filler}"${DISPLAY_TRUNCATION_MARKER}`);
    expect(event.columns).toEqual(names);
    expect(event.message.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
  });

  test("writes the line its own tail sizes at every column count near the budget", () => {
    const cut: boolean[] = [];
    for (let count = 120; count <= 200; count += 1) {
      const columns = Array.from(
        { length: count },
        (_, index) => `name_${String(index)}_${"y".repeat(10 + (index % 7))}`,
      );
      const { line } = lineAndEvent(columns);
      expect(line).toBe(lineSizedByItsOwnTail(columns, recordedIn));
      cut.push(line.includes(DISPLAY_TRUNCATION_MARKER));
    }
    expect(cut).toContain(true);
    expect(cut).toContain(false);
  });
});

describe("the unattended fill event", () => {
  test("holds the notice, each column unescaped, and how many were taken", () => {
    expect(
      takenEvent(["bell\u0007", 'x", "injected'], "/srv/alcove.yaml"),
    ).toEqual({
      v: 1,
      type: "warning",
      source: "payloadReceiveTaken",
      message: payloadReceiveTakenNotice(
        ["bell\u0007", 'x", "injected'],
        "/srv/alcove.yaml",
      ),
      columns: ["bell\u0007", 'x", "injected'],
      columnCount: 2,
    });
  });

  test("escapes the configuration path in the message as every event field is escaped", () => {
    const { message } = takenEvent(["notes"], "/srv/caf\u00e9/alcove.yaml");
    expect(message).toContain("/srv/caf\\xe9/alcove.yaml");
  });

  test("differs from the log line only in the escaped configuration path", () => {
    const recordedIn = "/srv/caf\u00e9/alcove.yaml";
    const { message } = takenEvent(["notes"], recordedIn);
    expect(message).toBe(
      payloadReceiveTakenNotice(["notes"], recordedIn).replace(
        recordedIn,
        "/srv/caf\\xe9/alcove.yaml",
      ),
    );
  });

  test("fits a column name past the per-value budget rather than carrying it whole", () => {
    const [name] = takenEvent(["x".repeat(100_000)], undefined).columns ?? [];
    expect(name.length).toBeLessThanOrEqual(DEFAULT_MAX_DISPLAY_LENGTH);
  });

  test("lists only the columns the cut message names, and counts every column taken", () => {
    const columns = Array.from(
      { length: 200 },
      (_, index) => `column_${String(index)}_${"x".repeat(200)}`,
    );
    const event = takenEvent(columns, "/srv/alcove.yaml");
    expect(event.message.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
    expect(event.columnCount).toBe(200);
    expect(event.columns?.length).toBeLessThan(200);
    expect(event.columns).toEqual(columns.slice(0, event.columns?.length));
    for (const name of event.columns ?? [])
      expect(event.message).toContain(`"${name}"`);
    expect(event.message).not.toContain(
      `"${columns[event.columns?.length ?? 0]}"`,
    );
  });
});
