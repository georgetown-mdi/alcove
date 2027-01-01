import fs from "node:fs";
import path from "node:path";

import {
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  renderedDisplayCost,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import {
  redactAndFitUnescaped,
  redactAndSanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { generateSigningIdentity } from "@alcove/signing/signingIdentity";
import { reconcileHostKeyFingerprints } from "@alcove/exchange/hostKeyReconciliation";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";
import { stringify as stringifyYaml } from "yaml";

import {
  UNESCAPED_MESSAGE_FIELD,
  UNESCAPED_MESSAGE_SPANS_FIELD,
  buildSynthesizedWarningEvent,
  validateAndSanitizeEvent,
} from "@jobs/cliDriver";
import {
  createFetchJobApiClient,
  createServerJobReattachDriver,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { ERROR_MESSAGE_CHAIN_FIELD } from "@alcove/console-job-api/relayErrorChain";
import { JobManager } from "@jobs/jobManager";
import { WARNING_MESSAGE_SPANS_FIELD } from "@alcove/console-job-api/relayEvent";
import { appendSanitizedRunWarning } from "@psi/runWarnings";
import { configurationSaveWarnings } from "@console/mountedConfiguration";
import { editOwnSettings } from "@jobs/ownSettingsEdit";
import { renderSseFrame } from "@jobs/sse";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as EventsRoute } from "../../src/server/routes/$jobId/events";

import {
  STUB_CLI_PATH,
  acceptedConfigDocument,
  awaitTerminalEmitted,
  openedConfigurationRun,
  validIntent,
} from "../utils/jobFixtures";

import type { JobRecord } from "@jobs/jobManager";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";

// Every warning the CLI raises reaches a console seat escaped exactly once:
// the CLI writes the text unescaped beside its own escape of it, the relay
// fits that text without escaping it, and the seat's warning sink escapes it.
// Each source is driven from the bytes a child writes on fd 3, through the
// real manager, SSE route and browser-side client, to the string a seat
// renders, holding a value with a backslash and a non-ASCII character.

/** A value a partner chose, holding a backslash and a non-ASCII character. */
const PARTNER_VALUE = "a\\b caf\u00e9";

/** That value as one escape renders it: the backslash doubled once, the
 * non-ASCII character as one `\xHH` escape whose backslash is not doubled. */
const ESCAPED_ONCE = "a\\\\b caf\\xe9";

/** What a second escape would add: a run of four backslashes, or the escape
 * of the escape's own backslash before `xe9`. */
const ESCAPED_TWICE_TELLS = ["\\\\\\\\", "\\\\xe9"];

/**
 * The CLI's warning sources (`WARNING_SOURCES` in
 * packages/cli-contract/src/warningSources.ts, published in
 * docs/spec/CLI_EVENTS.md), each with a stand-in for its notice
 * holding the value and its own `[source]` tag, since the relay and the seat
 * treat every source's text alike. The divergence notice is the library's real
 * composition; the fill warning's partner text rides its `columns` instead and
 * is listed apart.
 */
const CLI_WARNING_TEXT: ReadonlyArray<[string, () => string]> = [
  ["termsExchange", () => `terms note [termsExchange]: ${PARTNER_VALUE}`],
  [
    "hostKeyDivergence",
    () =>
      reconcileHostKeyFingerprints(
        { fingerprint: "SHA256:local", keyType: "ssh-ed25519" },
        { fingerprint: `SHA256:${PARTNER_VALUE}`, keyType: "ssh-ed25519" },
      )!,
  ],
  [
    "partnerCertificatePinned",
    () => `pinned [partnerCertificatePinned]: ${PARTNER_VALUE}`,
  ],
  [
    "unnamedPartnerRecord",
    () => `unnamed partner [unnamedPartnerRecord]: ${PARTNER_VALUE}`,
  ],
  [
    "resolvedCardinality",
    () => `cardinality [resolvedCardinality]: ${PARTNER_VALUE}`,
  ],
  [
    "pairTableAdvisory",
    () => `pair table [pairTableAdvisory]: ${PARTNER_VALUE}`,
  ],
  [
    "signingWithoutRecord",
    () => `no record [signingWithoutRecord]: ${PARTNER_VALUE}`,
  ],
  [
    "undeclaredColumns",
    () => `undeclared [undeclaredColumns]: ${PARTNER_VALUE}`,
  ],
  [
    "payloadSendBeyondConfiguration",
    () => `sent beyond [payloadSendBeyondConfiguration]: ${PARTNER_VALUE}`,
  ],
  [
    "terminatedRunRecord",
    () => `record not written [terminatedRunRecord]: ${PARTNER_VALUE}`,
  ],
  ["persistenceLoss", () => `lost [persistenceLoss]: ${PARTNER_VALUE}`],
  ["logFileLoss", () => `log lines lost [logFileLoss]: ${PARTNER_VALUE}`],
  ["memoryShortfall", () => `memory [memoryShortfall]: ${PARTNER_VALUE}`],
  [
    "writeWithoutRenaming",
    () => `no rename [writeWithoutRenaming]: ${PARTNER_VALUE}`,
  ],
  ["fieldsReadAsTyped", () => `as typed [fieldsReadAsTyped]: ${PARTNER_VALUE}`],
  ["datesNotRead", () => `dates [datesNotRead]: ${PARTNER_VALUE}`],
  [
    "foundColumnsWithNoMatch",
    () => `found [foundColumnsWithNoMatch]: ${PARTNER_VALUE}`,
  ],
  ["cleaningNotSaved", () => `not saved [cleaningNotSaved]: ${PARTNER_VALUE}`],
];

/**
 * The fd-3 line the CLI writes for a warning of `source` composed as `text`:
 * the fields `buildWarningEvent` (apps/cli/src/eventStream.ts) builds, encoded
 * to printable ASCII as its writer encodes every line.
 */
function cliWarningLine(
  source: string,
  text: string,
  extra: Record<string, unknown> = {},
): string {
  const event = {
    v: 1,
    type: "warning",
    source,
    message: redactAndSanitizeForDisplay(text, {
      maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    }),
    [UNESCAPED_MESSAGE_FIELD]: redactAndFitUnescaped(
      text,
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    ),
    ...extra,
  };
  return asciiJsonLine(event);
}

/** `value` as one NDJSON line, every unit outside printable ASCII written as
 * the JSON escape for it. */
function asciiJsonLine(value: unknown): string {
  return `${JSON.stringify(value).replace(
    /[^\x20-\x7e]/g,
    (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )}\n`;
}

/** The fill warning's fd-3 line: its message is escaped name by name and its
 * partner text is in `columns`, unescaped. */
const FILL_LINE = asciiJsonLine({
  v: 1,
  type: "warning",
  source: "payloadReceiveTaken",
  message:
    "this run took the payload columns your partner declares it " +
    `sends you, without asking: "${sanitizeForDisplay(PARTNER_VALUE)}". ` +
    "They were not written to any configuration.",
  columns: [PARTNER_VALUE],
  columnCount: 1,
});

/** The text the seat must render for each source: one escape of what the CLI
 * composed. */
function renderedOnce(text: string): string {
  return sanitizeForDisplay(text, {
    maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  });
}

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
});

/** One exchange job driven to its terminal event, its child writing `fd3` on
 * fd 3 and then a result. */
async function runJob(
  label: string,
  fd3: string,
): Promise<{ record: JobRecord; id: string }> {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  const dataRoot = scratchDir(`${label}-root`);
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    childEnv: {
      STUB_EXIT_CODE: "0",
      STUB_FD3_RAW: fd3,
      STUB_FD3_EVENTS: JSON.stringify([
        { v: 1, type: "result", resultWritten: true },
      ]),
    },
  });
  managers.push(manager);
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  const id = await manager.createJob(
    openedConfigurationRun(dataRoot, validIntent(), {
      sharedFolder: scratchDir(`${label}-rvz`),
    }),
  );
  const record = manager.getJob(id)!;
  await awaitTerminalEmitted(record);
  return { record, id };
}

/** The job's whole SSE body, read off the real route. */
async function sseBody(id: string): Promise<string> {
  const handlers = EventsRoute.handlers as Record<
    string,
    (ctx: { request: Request; params: Record<string, string> }) => unknown
  >;
  const response = (await handlers.GET({
    request: new Request(`http://localhost/api/jobs/${id}/events`, {
      headers: { host: "localhost" },
    }),
    params: { jobId: id },
  })) as Response;
  expect(response.status).toBe(200);
  return response.text();
}

/** Each warning the real browser-side client delivers to a seat for an SSE
 * body, folded through the seat's warning sink. */
async function seatWarnings(id: string, body: string): Promise<Array<string>> {
  const fetchImpl: typeof fetch = (input) =>
    Promise.resolve(
      String(input).endsWith("/events")
        ? new Response(body, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          })
        : new Response(null, { status: 404 }),
    );
  let shown: Array<string> = [];
  await createServerJobReattachDriver(
    id,
    createFetchJobApiClient(fetchImpl),
  ).run({
    signal: new AbortController().signal,
    onStages: () => undefined,
    onStage: () => undefined,
    onResult: () => undefined,
    onError: () => undefined,
    onWarning: (message) => {
      shown = appendSanitizedRunWarning(shown, message);
    },
  });
  return shown;
}

/** The relayed warnings a record buffered. */
function relayedWarnings(record: JobRecord): Array<RelayEvent> {
  return record.events
    .map((entry) => entry.event)
    .filter((event) => event.type === "warning");
}

function expectEscapedOnce(rendered: string): void {
  expect(rendered).toContain(ESCAPED_ONCE);
  for (const tell of ESCAPED_TWICE_TELLS) expect(rendered).not.toContain(tell);
  expect(rendered).toMatch(/^[\x20-\x7e]*$/);
}

describe("each CLI warning source renders in a console seat escaped once", () => {
  let rendered: Array<string> = [];
  let relayed: Array<RelayEvent> = [];

  beforeAll(async () => {
    const fd3 =
      CLI_WARNING_TEXT.map(([source, text]) =>
        cliWarningLine(
          source,
          text(),
          source === "logFileLoss" ? { lostLines: 2 } : {},
        ),
      ).join("") + FILL_LINE;
    const { record, id } = await runJob("single-escape", fd3);
    relayed = relayedWarnings(record);
    rendered = await seatWarnings(id, await sseBody(id));
  });

  for (const [source, text] of CLI_WARNING_TEXT)
    test(`${source}: from the child's fd 3 to the rendered string`, () => {
      const event = relayed.find((candidate) => candidate.source === source);
      expect(event).toBeDefined();
      // The job stream holds the text unescaped, for the seat's one pass.
      expect(event!.message).toBe(text());
      const shown = rendered.filter((warning) =>
        source === "hostKeyDivergence"
          ? warning.includes("different SFTP host keys")
          : warning.includes(`[${source}]`),
      );
      expect(shown).toEqual([renderedOnce(text())]);
      expectEscapedOnce(shown[0]);
    });

  test("payloadReceiveTaken: from the child's fd 3 to the rendered string", () => {
    const shown = rendered.filter((warning) =>
      warning.startsWith("Your partner sent:"),
    );
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain(`Your partner sent: "${ESCAPED_ONCE}". `);
    expectEscapedOnce(shown[0]);
  });

  test("no relayed warning holds the CLI's unescaped field under its own name", () => {
    expect(relayed).toHaveLength(CLI_WARNING_TEXT.length + 1);
    for (const event of relayed)
      expect(event).not.toHaveProperty(UNESCAPED_MESSAGE_FIELD);
  });
});

describe("a warning that names this side's own path beside a partner's text", () => {
  const OWN_PATH = "C:\\work\\results";
  const message = messageWithOperatorText`the output folder ${operatorSuppliedText(
    OWN_PATH,
  )} is inside the shared folder ${PARTNER_VALUE}`;
  const asTyped = `the output folder ${OWN_PATH} is inside the shared folder ${ESCAPED_ONCE}`;
  const escapedWhole = renderedOnce(message.text);

  test("shows its path as typed and escapes the partner's text once", async () => {
    const { record, id } = await runJob(
      "own-path",
      cliWarningLine("runFilesInSharedFolder", message.text, {
        [UNESCAPED_MESSAGE_SPANS_FIELD]: message.spans,
      }),
    );
    expect(relayedWarnings(record)[0]).not.toHaveProperty(
      UNESCAPED_MESSAGE_SPANS_FIELD,
    );
    expect(await seatWarnings(id, await sseBody(id))).toEqual([asTyped]);
  });

  test.each<[string, string, Record<string, unknown>]>([
    [
      "a source whose message marks no own path",
      "termsExchange",
      { [UNESCAPED_MESSAGE_SPANS_FIELD]: message.spans },
    ],
    [
      "parts that do not join back to the message",
      "runFilesInSharedFolder",
      {
        [UNESCAPED_MESSAGE_SPANS_FIELD]: [
          { text: `${message.text}.`, operatorSupplied: true },
        ],
      },
    ],
    [
      "parts that are malformed",
      "runFilesInSharedFolder",
      {
        [UNESCAPED_MESSAGE_SPANS_FIELD]: [
          { text: message.text, operatorSupplied: "true" },
        ],
      },
    ],
    [
      "parts under the relay's own field name",
      "runFilesInSharedFolder",
      {
        [WARNING_MESSAGE_SPANS_FIELD]: [
          { text: message.text, operatorSupplied: true },
        ],
      },
    ],
  ])("is escaped whole with %s", async (_label, source, extra) => {
    const { record, id } = await runJob(
      "own-path-refused",
      cliWarningLine(source, message.text, extra),
    );
    const [event] = relayedWarnings(record);
    expect(event).not.toHaveProperty(WARNING_MESSAGE_SPANS_FIELD);
    expect(event).not.toHaveProperty(UNESCAPED_MESSAGE_SPANS_FIELD);
    expect(await seatWarnings(id, await sseBody(id))).toEqual([escapedWhole]);
  });

  test("is escaped whole where the relay redacts or cuts the text", () => {
    const key =
      "-----BEGIN OPENSSH PRIVATE KEY-----\nc2VjcmV0\n-----END OPENSSH PRIVATE KEY-----";
    for (const text of [
      `at ${key}`,
      "x".repeat(WARNING_MESSAGE_MAX_DISPLAY_LENGTH + 1),
    ]) {
      const event = validateAndSanitizeEvent({
        v: 1,
        type: "warning",
        source: "runFilesInSharedFolder",
        [UNESCAPED_MESSAGE_FIELD]: text,
        [UNESCAPED_MESSAGE_SPANS_FIELD]: [{ text, operatorSupplied: true }],
      });
      expect(event?.message).not.toBe(text);
      expect(event).not.toHaveProperty(WARNING_MESSAGE_SPANS_FIELD);
    }
  });
});

describe("each warning of a console edit renders on both screens escaped once", () => {
  /** What an edit warns of that replaces the identity file `before` with one
   * outside the configuration's folder, bound to another name than the terms
   * state, every path and name holding {@link PARTNER_VALUE}. */
  async function editWarnings(
    writeBefore: (file: string) => Promise<void> | void,
  ): Promise<Array<string>> {
    const root = scratchDir("edit-escape");
    const folder = path.join(root, `exchange ${PARTNER_VALUE}`);
    fs.mkdirSync(folder);
    const configPath = path.join(folder, "alcove.yaml");
    const before = path.join(folder, `before ${PARTNER_VALUE}.json`);
    const after = path.join(root, `after ${PARTNER_VALUE}.json`);
    await writeBefore(before);
    saveSigningIdentity(after, await generateSigningIdentity(PARTNER_VALUE));
    fs.writeFileSync(
      configPath,
      acceptedConfigDocument({
        connection: { channel: "filedrop", path: "/rendezvous" },
      }) +
        stringifyYaml({
          signing: { mode: "certificate", identity_file: before },
        }),
    );
    const result = await editOwnSettings(configPath, {
      settings: {},
      identityFile: after,
    });
    if (result.kind !== "set") throw new Error(result.reason);
    return result.warnings;
  }

  /** The warnings as the save's answer and as the run's stream show them. */
  async function onBothScreens(
    warnings: ReadonlyArray<string>,
  ): Promise<Array<Array<string>>> {
    const body = warnings
      .map((warning, index) =>
        renderSseFrame({
          id: index + 1,
          at: "2026-12-28T12:00:00.000Z",
          event: buildSynthesizedWarningEvent("relaySettingsEdit", warning),
        }),
      )
      .concat(
        renderSseFrame({
          id: warnings.length + 1,
          at: "2026-12-28T12:00:00.000Z",
          event: { v: 1, type: "result", resultWritten: true },
        }),
      )
      .join("");
    return [
      configurationSaveWarnings(warnings),
      await seatWarnings("edit", body),
    ];
  }

  test.each<[string, (file: string) => Promise<void> | void]>([
    [
      "an identity file replaced by another identity's",
      async (file) =>
        saveSigningIdentity(file, await generateSigningIdentity("Other")),
    ],
    [
      "an identity file replaced that did not load",
      (file) => fs.writeFileSync(file, "not json", { mode: 0o600 }),
    ],
  ])("%s", async (_label, writeBefore) => {
    const screens = await onBothScreens(await editWarnings(writeBefore));
    for (const shown of screens) {
      expect(shown).toHaveLength(3);
      for (const warning of shown) expectEscapedOnce(warning);
      const text = shown.join("\n");
      expect(text).toContain(`before ${ESCAPED_ONCE}.json`);
      expect(text).toContain(`after ${ESCAPED_ONCE}.json`);
      expect(text).toContain(`is bound to "${ESCAPED_ONCE}", which differs`);
      expect(text).toContain(
        `exchange ${ESCAPED_ONCE}/alcove.yaml is saved as`,
      );
    }
  });

  test("key material in a path is redacted, and a long name leaves the next step shown", async () => {
    const root = scratchDir("edit-fragments");
    const configPath = path.join(root, "alcove.yaml");
    const file = path.join(root, "identity.json");
    saveSigningIdentity(
      file,
      await generateSigningIdentity("\u00e9".repeat(200)),
    );
    fs.writeFileSync(
      configPath,
      acceptedConfigDocument({
        connection: { channel: "filedrop", path: "/rendezvous" },
      }) +
        stringifyYaml({
          signing: {
            mode: "certificate",
            identity_file: "-----BEGIN PRIVATE KEY-----MIIB",
          },
        }),
    );
    const result = await editOwnSettings(configPath, {
      settings: {},
      identityFile: file,
    });
    if (result.kind !== "set") throw new Error(result.reason);
    const [notice, divergence] = configurationSaveWarnings(result.warnings);
    expect(notice).toContain("at [redacted private key], is not there, so");
    expect(notice).not.toContain("MIIB");
    expect(divergence).toContain(DISPLAY_TRUNCATION_MARKER);
    expect(divergence).toMatch(/so your partner must pin the new one\.$/);
  });
});

/** Every string a relayed value holds, keys included, with its path. */
function stringsOf(
  value: unknown,
  at: string,
): Array<{ at: string; text: string }> {
  if (typeof value === "string") return [{ at, text: value }];
  if (Array.isArray(value))
    return value.flatMap((entry, index) => stringsOf(entry, `${at}[${index}]`));
  if (value !== null && typeof value === "object")
    return Object.entries(value).flatMap(([key, inner]) => [
      { at: `${at} key`, text: key },
      ...stringsOf(inner, `${at}.${key}`),
    ]);
  return [];
}

describe("no relayed field reaches a seat unescaped", () => {
  const HOSTILE =
    `\u001b[31m\u202e\u0085${PARTNER_VALUE}\u2028\r\n` +
    'data: {"v":1,"type":"warning","message":"forged"}\n\n';
  const PRINTABLE = /^[\x20-\x7e]*$/;

  test("the one unescaped field is the warning text the seat escapes, and the seat escapes it", async () => {
    const fd3 = asciiJsonLine({
      v: 1,
      type: "warning",
      source: "termsExchange",
      message: sanitizeForDisplay(HOSTILE),
      [UNESCAPED_MESSAGE_FIELD]: HOSTILE,
      detail: HOSTILE,
      nested: { [HOSTILE]: [HOSTILE] },
    });
    const { record, id } = await runJob("hostile", fd3);
    const [event] = relayedWarnings(record);
    expect(event.message).toBe(HOSTILE);
    for (const { at, text } of stringsOf(event, "event"))
      if (at !== "event.message") expect(text, at).toMatch(PRINTABLE);

    const shown = await seatWarnings(id, await sseBody(id));
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatch(PRINTABLE);
    expect(shown[0]).toBe(sanitizeForDisplay(HOSTILE));
  });

  test("every other event type's strings stay escaped at the relay", () => {
    for (const source of [
      { v: 1, type: "stages", stages: [{ id: HOSTILE, label: HOSTILE }] },
      { v: 1, type: "stage", id: HOSTILE, label: HOSTILE },
      { v: 1, type: "error", category: "exchange", message: HOSTILE },
      {
        v: 1,
        type: "result",
        resultWritten: true,
        [UNESCAPED_MESSAGE_FIELD]: HOSTILE,
      },
      {
        v: 1,
        type: "error",
        category: "exchange",
        message: "x",
        [UNESCAPED_MESSAGE_FIELD]: HOSTILE,
      },
    ]) {
      const event = validateAndSanitizeEvent(source);
      expect(event).not.toBeNull();
      for (const { at, text } of stringsOf(event, "event")) {
        // A chain link keeps the raw breaks its text holds, each line escaped.
        const lines = at.startsWith(`event.${ERROR_MESSAGE_CHAIN_FIELD}`)
          ? text.split("\n")
          : [text];
        for (const line of lines) expect(line, at).toMatch(PRINTABLE);
      }
    }
  });
});

describe("a hostile source's next step", () => {
  const HOSTILE_STEP =
    `run \u0007again \u001b[31m\u202e\u0085${PARTNER_VALUE}\u2028\r\n` +
    "then check\nthe last line\u0000";

  test("is relayed escaped once per line, its line breaks kept and no other raw control character", () => {
    const event = validateAndSanitizeEvent({
      v: 1,
      type: "error",
      category: "exchange",
      message: `the report\n${HOSTILE_STEP}`,
      nextStep: HOSTILE_STEP,
    });
    const step = event?.nextStep as string;
    expect(step).toBe(
      HOSTILE_STEP.split("\n")
        .map((line) => sanitizeForDisplay(line))
        .join("\n"),
    );
    expect(step).toContain(ESCAPED_ONCE);
    for (const tell of ESCAPED_TWICE_TELLS) expect(step).not.toContain(tell);
    expect(step.split("\n")).toHaveLength(HOSTILE_STEP.split("\n").length);
    expect(step).toMatch(/^[\x20-\x7e\n]*$/);
    expect(event?.[ERROR_MESSAGE_CHAIN_FIELD]).toEqual(["the report"]);
  });
});

describe("the relay's bound on the unescaped warning text", () => {
  test("fits an oversize text to what the seat's escape renders within the budget", () => {
    const event = validateAndSanitizeEvent({
      v: 1,
      type: "warning",
      source: "termsExchange",
      message: "x",
      [UNESCAPED_MESSAGE_FIELD]: "\u202e".repeat(200_000),
    });
    const message = event?.message as string;
    expect(message.endsWith(DISPLAY_TRUNCATION_MARKER)).toBe(true);
    expect(renderedDisplayCost(message)).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
    const [shown] = appendSanitizedRunWarning([], message);
    expect(shown.endsWith(DISPLAY_TRUNCATION_MARKER)).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(
      WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
    );
  });

  test("redacts private-key material the text holds", () => {
    const body = "b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAAB";
    const event = validateAndSanitizeEvent({
      v: 1,
      type: "warning",
      source: "termsExchange",
      message: "x",
      [UNESCAPED_MESSAGE_FIELD]:
        `rejected: -----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n` +
        "-----END OPENSSH PRIVATE KEY-----",
    });
    expect(event?.message).toContain("[redacted private key]");
    expect(event?.message).not.toContain(body);
  });

  test("a text that is not a string leaves the CLI's escaped message, escaped again", () => {
    for (const unescaped of [7, null, ["a"], { a: "b" }]) {
      const event = validateAndSanitizeEvent({
        v: 1,
        type: "warning",
        source: "termsExchange",
        message: ESCAPED_ONCE,
        [UNESCAPED_MESSAGE_FIELD]: unescaped,
      });
      expect(event).not.toBeNull();
      expect(event?.message).toBe(sanitizeForDisplay(ESCAPED_ONCE));
      expect(event).not.toHaveProperty(UNESCAPED_MESSAGE_FIELD);
    }
  });
});
