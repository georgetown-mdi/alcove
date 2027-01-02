import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import { exchangeTerms } from "@alcove/exchange/protocolSetup";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";
import { sanitizeKeepingLineBreaks } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { WARNING_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import { buildErrorEvent } from "../../src/eventStream";
import {
  markUnsentColumnsAskedFor,
  markQuickExchangeDifference,
  quickExchangeContactColumns,
  markTermsRefusalRun,
} from "../../src/termsRefusalRemedy";
import type { TermsStanding } from "../../src/termsStanding";
import {
  PARTNER_REFUSED_NEXT_STEP,
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";

const terms: LinkageTerms = {
  version: "1.0.0",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

/** The responder refuses on the algorithm; the initiator reads its abort. */
async function bothRefusals(): Promise<{ refused: Error; partner: Error }> {
  const [initiatorConn, responderConn] = createMessagePipe();
  const [initiator, responder] = await Promise.allSettled([
    exchangeTerms(initiatorConn, "initiator", terms, 1),
    exchangeTerms(
      responderConn,
      "responder",
      { ...terms, algorithm: "psi-c" },
      1,
    ),
  ]);
  if (initiator.status !== "rejected" || responder.status !== "rejected")
    throw new Error("expected both parties to refuse");
  return {
    refused: responder.reason as Error,
    partner: initiator.reason as Error,
  };
}

const PLAN =
  "One of you applies the other's terms, or you both agree on new ones, then " +
  "you both run the exchange again.";
const CONFIGURED =
  `${PLAN} To have your partner apply yours, make a terms update with alcove ` +
  "terms update and send it to them. To apply theirs, ask them to make one, " +
  "then apply it with alcove terms apply. They run the command for their " +
  "version of Alcove:\n" +
  "  alcove terms update\n" +
  "  alcove update         (Alcove 0.9.0-beta.1)";
const ONLINE_INVITATION =
  `${PLAN} Set the exchange up again from a fresh invitation: one of you runs ` +
  "alcove invite, and the other applies those terms with alcove accept.";
const QUICK =
  `${PLAN} A quick exchange takes its terms from each party's input file. If ` +
  "you run different versions of Alcove, update both. Or agree on the terms " +
  "through an invitation (alcove invite, then alcove accept).";
const QUICK_UNKNOWN =
  `${PLAN} A quick exchange takes its terms from each party's input file and ` +
  "--linkage-strategy, so you both give the same --linkage-strategy. A phone, " +
  "email, street number, ZIP, state, or county column in only one of the two " +
  "files makes the terms differ: the party whose file has it removes that " +
  "column. If you run different versions of Alcove, update both. Or agree on " +
  "the terms through an invitation (alcove invite, then alcove accept).";
const QUICK_STRATEGY =
  "Agree with your partner on one strategy, and both give the same --linkage-strategy.";
const QUICK_RUN_AGAIN = "Then you both run the exchange again.";

describe("the next step beneath a terms refusal", () => {
  test.each([
    { run: "configured", side: "refused", step: CONFIGURED },
    { run: "configured", side: "partner", step: CONFIGURED },
    { run: "online-invitation", side: "refused", step: ONLINE_INVITATION },
    { run: "online-invitation", side: "partner", step: ONLINE_INVITATION },
    { run: "quick-exchange", side: "refused", step: QUICK_UNKNOWN },
    { run: "quick-exchange", side: "partner", step: QUICK_UNKNOWN },
  ] as const)(
    "a $run run where the $side side refused",
    async ({ run, side, step }) => {
      const refusals = await bothRefusals();
      const err = markTermsRefusalRun(refusals[side], run);
      const rendered = renderFailureForOperator(err);
      expect(exitCodeForError(err)).toBe(76);
      expect(rendered.endsWith(`\n${step}`)).toBe(true);
      expect(rendered).not.toContain(PARTNER_REFUSED_NEXT_STEP);
      const event = buildErrorEvent(err, "run");
      expect(event.message).toBe(rendered);
      expect(event.nextStep).toBe(step);
      expect(event.message.endsWith(`\n${event.nextStep}`)).toBe(true);
      expect(event.recoveryHint).toBe(true);
    },
  );

  test("a refusal no run recorded itself on takes the configured step", async () => {
    const { partner } = await bothRefusals();
    expect(renderFailureForOperator(partner).endsWith(CONFIGURED)).toBe(true);
  });

  test("a partner that did not take this party's terms on takes the same step", async () => {
    const agreement = {
      reference: "DUA-1",
      purpose: "research",
      expirationDate: "2099-01-01",
    };
    const declined = new Error("declined");
    const [initiatorConn, responderConn] = createMessagePipe();
    const [initiator, responder] = await Promise.allSettled([
      exchangeTerms(
        initiatorConn,
        "initiator",
        { ...terms, legalAgreement: { ...agreement, reference: "DUA-2" } },
        1,
      ),
      exchangeTerms(
        responderConn,
        "responder",
        { ...terms, legalAgreement: agreement },
        1,
        undefined,
        undefined,
        undefined,
        undefined,
        { onTermsChange: () => Promise.reject(declined) },
      ),
    ]);
    if (initiator.status !== "rejected" || responder.status !== "rejected")
      throw new Error("expected both parties to stop");
    expect(responder.reason).toBe(declined);
    const rendered = renderFailureForOperator(initiator.reason);
    expect(exitCodeForError(initiator.reason)).toBe(76);
    expect(rendered.endsWith(`\n${CONFIGURED}`)).toBe(true);
    expect(rendered).not.toContain(PARTNER_REFUSED_NEXT_STEP);
  });

  describe("where the partner asks for columns the configuration does not send", () => {
    let config: string;
    let proposal: string;

    beforeEach(() => {
      const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-terms-refusal-"));
      config = path.join(dir, "alcove.yaml");
      proposal = path.join(dir, "alcove.proposed-columns.yaml");
    });

    afterEach(() => {
      fs.rmSync(path.dirname(config), { recursive: true, force: true });
    });

    const column = (
      name: string,
      role: Metadata[number]["role"] = "payload",
    ): Metadata[number] => ({ name, type: "other", role, isPayload: false });

    /** The refusal of a partner asking for `asked`, marked by a run whose
     * configuration lists `listed` and has `metadata`. */
    async function refusedOver(params: {
      asked: string[];
      listed?: string[];
      metadata: Metadata;
      partner?: Partial<LinkageTerms>;
      sent?: string[];
      received?: string[];
      header?: string[];
      hasMetadataBlock?: boolean;
      /** The file's block where it differs from the run's `metadata`. */
      block?: Metadata;
      standing?: TermsStanding;
      configPath?: string;
      foundColumns?: PreparedExchange["foundColumns"];
      standardizationBlock?: Standardization;
    }): Promise<unknown> {
      const { asked, listed = asked, metadata, partner, header } = params;
      const { sent = [], received, hasMetadataBlock = true } = params;
      const { standing = "established", foundColumns } = params;
      const { configPath = "alcove.yaml", block = metadata } = params;
      const named = (names: string[]) => names.map((name) => ({ name }));
      const [initiatorConn, responderConn] = createMessagePipe();
      const [initiator] = await Promise.allSettled([
        exchangeTerms(
          initiatorConn,
          "initiator",
          {
            ...terms,
            payload: {
              send: named(sent),
              ...(received !== undefined && { receive: named(received) }),
            },
          },
          1,
        ),
        exchangeTerms(
          responderConn,
          "responder",
          { ...terms, payload: { receive: named(asked) }, ...partner },
          1,
          undefined,
          undefined,
          undefined,
          undefined,
          { onTermsChange: () => Promise.reject(new Error("declined")) },
        ),
      ]);
      if (initiator.status !== "rejected")
        throw new Error("expected the partner to stop");
      return markUnsentColumnsAskedFor(
        initiator.reason as unknown,
        {
          configuration: {
            linkageTerms: { ...terms, payload: { send: named(listed) } },
            path: configPath,
            metadataBlock: hasMetadataBlock ? block : undefined,
            standardizationBlock: params.standardizationBlock,
          },
          standing,
        },
        {
          metadata,
          foundColumns,
          rawRows: [
            Object.fromEntries((header ?? asked).map((name) => [name, "x"])),
          ],
        },
        writeFileOwnerOnly,
      );
    }

    test("names the column and the edit that sends it, not a change of terms", async () => {
      const err = await refusedOver({
        asked: ["phone"],
        metadata: [column("phone", "identifier")],
      });
      const step =
        "Your partner asked for a column that your configuration does not " +
        "send.\n" +
        "If you agreed to send it, set is_payload: true for it in the " +
        "metadata block of alcove.yaml. If you decided not to send it, ask " +
        "your partner to go on without it. Either way, ask your partner to " +
        "start their side again, then run the exchange again.\n" +
        "The column:\n  - phone";
      const rendered = renderFailureForOperator(err);
      expect(rendered.endsWith(`\n${step}`)).toBe(true);
      expect(rendered).not.toContain("changed linkage terms");
      expect(buildErrorEvent(err, "run").nextStep).toBe(step);
      expect(exitCodeForError(err)).toBe(76);
    });

    const FOUND: Metadata[number] = {
      name: "phone",
      type: "phone_number",
      role: "linkage",
      isPayload: false,
    };
    const foundByName = () => ({
      asked: ["phone"],
      metadata: [FOUND],
      block: [],
      foundColumns: {
        metadata: [FOUND],
        standardization: [
          {
            output: "phone_number",
            input: "phone",
            steps: [
              { function: "filter_regex", params: { pattern: "^\\d+$" } },
            ],
          },
        ],
      },
      standardizationBlock: [],
      configPath: config,
    });
    const linesToAdd = () =>
      `# Add this at the end of the metadata block of ${config}, in line with ` +
      "the entries there:\n" +
      "  - name: phone\n    type: phone_number\n    role: linkage\n" +
      "    is_payload: true\n\n" +
      "# Add this at the end of the standardization block of " +
      `${config}, in line with the entries there:\n` +
      "  - output: phone_number\n    input: phone\n    steps:\n" +
      "      - function: filter_regex\n        params:\n" +
      "          pattern: ^\\d+$";

    test("a column the run found by name takes the lines in a file, whose path the event marks", async () => {
      const event = buildErrorEvent(await refusedOver(foundByName()), "run");
      expect(event.nextStep?.split("\n")).toEqual([
        "Your partner asked for a column that your configuration does not send.",
        `If you agreed to send it, add the lines in ${proposal} to ${config}, ` +
          "each part where its note says. If you decided not to send it, ask " +
          "your partner to go on without it. Either way, ask your partner to " +
          "start their side again, then run the exchange again.",
        "The column:",
        "  - phone",
      ]);
      expect(
        event.nextStepSpans?.filter((span) => span.operatorSupplied),
      ).toEqual([
        { text: proposal, operatorSupplied: true },
        { text: config, operatorSupplied: true },
      ]);
      expect(fs.readFileSync(proposal, "utf8")).toBe(`${linesToAdd()}\n`);
    });

    test("the lines end the step where no file can hold them, and paste as shown", async () => {
      fs.mkdirSync(proposal);
      const err = await refusedOver(foundByName());
      const { nextStep, nextStepSpans } = buildErrorEvent(err, "run");
      expect(nextStep).toContain(
        `add the lines below to ${config}, each part where its note says. If `,
      );
      expect(nextStep?.endsWith(`\n  - phone\n${linesToAdd()}`)).toBe(true);
      expect(renderFailureForOperator(err).endsWith(`\n${nextStep}`)).toBe(
        true,
      );
      expect(nextStepSpans?.map((span) => span.text).join("")).toBe(nextStep);
      expect(nextStepSpans?.at(-1)).toEqual({
        text: "          pattern: ^\\d+$",
        operatorSupplied: true,
      });
    });

    test("keeps each partner-chosen name escaped and on its own line", async () => {
      const names = ["a\\b", "c, d"];
      const rendered = renderFailureForOperator(
        await refusedOver({
          asked: names,
          metadata: names.map((n) => column(n)),
        }),
      );
      expect(rendered.endsWith("\nThe columns:\n  - a\\\\b\n  - c, d")).toBe(
        true,
      );
      expect(rendered).toContain("set is_payload: true for each in");
    });

    test("marks this party's configuration path on the event stream and not a name the partner chose, even one that spells the path", async () => {
      const configPath = "C:\\work\\alcove.yaml";
      const names = ["a\\b", configPath];
      const { message, nextStep, nextStepSpans } = buildErrorEvent(
        await refusedOver({
          asked: names,
          metadata: names.map((n) => column(n)),
          configPath,
        }),
        "run",
      );
      expect(nextStepSpans?.map((span) => span.text).join("")).toBe(nextStep);
      expect(message.endsWith(`\n${nextStep}`)).toBe(true);
      expect(nextStepSpans?.filter((span) => span.operatorSupplied)).toEqual([
        { text: configPath, operatorSupplied: true },
      ]);
      expect(nextStepSpans?.at(-1)?.text).toContain(
        "The columns:\n  - a\\\\b\n  - C:\\\\work\\\\alcove.yaml",
      );
    });

    test("states the role an ignored or missing entry needs, and a missing input column", async () => {
      const rendered = renderFailureForOperator(
        await refusedOver({
          asked: ["phone", "fax"],
          metadata: [column("phone", "ignored")],
          header: ["phone"],
          configPath: config,
        }),
      );
      expect(rendered).toContain(
        "If you agreed to send them, set is_payload: true for each one listed " +
          `in the metadata block of ${config}, with a role other than ` +
          `ignored, and add the lines in ${proposal} to that file, each part ` +
          "where its note says. Your input file must have them too. If",
      );
    });

    test.each([
      { standing: "established", replaced: "" },
      {
        standing: "first-run",
        replaced:
          " An invitation made in the web app for a single exchange cannot " +
          "run again: ask for a new one and accept it.",
      },
    ] as const)(
      "only a first run speaks of the invitation: $standing",
      async ({ standing, replaced }) => {
        const err = await refusedOver({
          asked: ["notes"],
          metadata: [],
          hasMetadataBlock: false,
          standing,
          configPath: config,
        });
        expect(buildErrorEvent(err, "run").nextStep?.split("\n")).toEqual([
          "Your partner asked for a column that your configuration does not " +
            "send.",
          `If you agreed to send it, add the lines in ${proposal} to ` +
            `${config}, each part where its note says. If you decided not to ` +
            "send it, ask your partner to go on without it. Either way, ask " +
            "your partner to start their side again, then run the exchange " +
            "again." +
            replaced,
          "The column:",
          "  - notes",
        ]);
      },
    );

    test("counts the columns past the tenth", async () => {
      const names = Array.from({ length: 12 }, (_, i) => `c${i}`);
      const rendered = renderFailureForOperator(
        await refusedOver({
          asked: names,
          metadata: names.map((n) => column(n)),
        }),
      );
      expect(rendered.endsWith("  - c9\n  and 2 more")).toBe(true);
    });

    test.each([{ alone: true }, { alone: false }])(
      "names of 250 characters cut no instruction where the console relays and shows the step (it settles all: $alone)",
      async ({ alone }) => {
        const names = Array.from({ length: 10 }, (_, i) =>
          `${i}`.padEnd(250, "n"),
        );
        const err = await refusedOver({
          asked: names,
          metadata: [],
          header: ["ssn"],
          hasMetadataBlock: false,
          standing: "first-run",
          configPath: config,
          ...(!alone && {
            partner: {
              legalAgreement: {
                reference: "DUA-1",
                purpose: "research",
                expirationDate: "2099-01-01",
              },
            },
          }),
        });
        const { nextStep = "" } = buildErrorEvent(err, "run");
        const at = nextStep.indexOf("\nThe columns:\n");
        expect(at).toBeGreaterThan(-1);
        const instructions = nextStep.slice(0, at);
        expect(instructions).toContain("accept it.");
        expect(instructions.endsWith(`\n${CONFIGURED}`)).toBe(!alone);
        // The relay cuts the step so (apps/console/src/jobs/cliDriver.ts), and
        // the page again (apps/web/src/exchange/runFailure.ts).
        const cut = (step: string): string =>
          sanitizeKeepingLineBreaks(step, WARNING_MESSAGE_MAX_DISPLAY_LENGTH);
        expect(cut(cut(nextStep))).toBe(nextStep);
      },
    );

    test("the general step follows where another term differs too", async () => {
      const rendered = renderFailureForOperator(
        await refusedOver({
          asked: ["phone"],
          metadata: [column("phone")],
          partner: {
            legalAgreement: {
              reference: "DUA-1",
              purpose: "research",
              expirationDate: "2099-01-01",
            },
          },
        }),
      );
      expect(rendered.endsWith(`\n${CONFIGURED}\nThe column:\n  - phone`)).toBe(
        true,
      );
    });

    test("the general step follows where the partner does not send a column too", async () => {
      const rendered = renderFailureForOperator(
        await refusedOver({
          asked: ["phone"],
          received: ["notes"],
          metadata: [column("phone")],
        }),
      );
      expect(rendered.endsWith(`\n${CONFIGURED}\nThe column:\n  - phone`)).toBe(
        true,
      );
    });

    test("the general step follows where a column not asked for is sent too", async () => {
      const rendered = renderFailureForOperator(
        await refusedOver({
          asked: ["phone"],
          sent: ["fax"],
          metadata: [column("phone"), { ...column("fax"), isPayload: true }],
        }),
      );
      expect(rendered.endsWith(`\n${CONFIGURED}\nThe column:\n  - phone`)).toBe(
        true,
      );
    });

    test("a column the configuration does not list takes the general step alone", async () => {
      const rendered = renderFailureForOperator(
        await refusedOver({ asked: ["phone"], listed: [], metadata: [] }),
      );
      expect(rendered).not.toContain("Your partner asked for");
      expect(rendered.endsWith(`\n${CONFIGURED}`)).toBe(true);
    });
  });

  type QuickExchangeSide = {
    err: Error;
    metadata: Metadata;
    terms: LinkageTerms;
  };

  const quickExchangeTerms = (
    columns: string[],
  ): { metadata: Metadata; terms: LinkageTerms } => {
    const metadata = inferMetadata(columns, []);
    return { metadata, terms: getDefaultLinkageTerms(undefined, metadata) };
  };

  /** Each party's refusal of a quick exchange between the two headers. */
  async function quickExchangeRefusals(
    initiatorColumns: string[],
    responderColumns: string[],
    responderStrategy?: LinkageTerms["linkageStrategy"],
  ): Promise<[QuickExchangeSide, QuickExchangeSide]> {
    const initiatorSide = quickExchangeTerms(initiatorColumns);
    const responderSide = quickExchangeTerms(responderColumns);
    if (responderStrategy !== undefined)
      responderSide.terms = {
        ...responderSide.terms,
        linkageStrategy: responderStrategy,
      };
    const [initiatorConn, responderConn] = createMessagePipe();
    const [initiator, responder] = await Promise.allSettled([
      exchangeTerms(initiatorConn, "initiator", initiatorSide.terms, 1),
      exchangeTerms(responderConn, "responder", responderSide.terms, 1),
    ]);
    if (initiator.status !== "rejected" || responder.status !== "rejected")
      throw new Error("expected both parties to refuse");
    return [
      { err: initiator.reason as Error, ...initiatorSide },
      { err: responder.reason as Error, ...responderSide },
    ];
  }

  /** The step beneath `side`'s refusal, a line each. */
  const stepOf = (side: QuickExchangeSide): string[] => {
    const err = markQuickExchangeDifference(
      markTermsRefusalRun(side.err, "quick-exchange"),
      side.metadata,
      side.terms,
    );
    const { nextStep = "" } = buildErrorEvent(err, "run");
    expect(renderFailureForOperator(err).endsWith(`\n${nextStep}`)).toBe(true);
    expect(nextStep).not.toContain("rename");
    return nextStep.split("\n");
  };

  const PERSON = ["ssn", "first_name", "last_name", "dob"];

  test.each([
    {
      columns: ["ZIP Code"],
      has:
        "Alcove found no ZIP code column in your partner's file. Remove the " +
        'column "ZIP Code" from your file.',
      lacks:
        "Alcove found a ZIP code column in your partner's file and none in " +
        "yours. Ask your partner to remove it from their file.",
    },
    {
      columns: ["phone"],
      has:
        "Alcove found no phone number column in your partner's file. Remove " +
        'the column "phone" from your file.',
      lacks:
        "Alcove found a phone number column in your partner's file and none " +
        "in yours. Ask your partner to remove it from their file.",
    },
    {
      columns: ["email"],
      has:
        "Alcove found no email address column in your partner's file. Remove " +
        'the column "email" from your file.',
      lacks:
        "Alcove found an email address column in your partner's file and " +
        "none in yours. Ask your partner to remove it from their file.",
    },
    {
      columns: ["State", "County Name"],
      has:
        "Alcove found no state or county column in your partner's file. " +
        'Remove the columns "State" and "County Name" from your file.',
      lacks:
        "Alcove found state and county columns in your partner's file and " +
        "none in yours. Ask your partner to remove them from their file.",
    },
  ])(
    "a contact column in one file, $columns: each side reads its own part",
    async ({ columns, has, lacks }) => {
      const withColumn = [...PERSON, ...columns];
      for (const refuses of [true, false]) {
        const sides = await quickExchangeRefusals(
          refuses ? PERSON : withColumn,
          refuses ? withColumn : PERSON,
        );
        const [hasColumn, lacksColumn] = refuses ? [sides[1], sides[0]] : sides;
        expect(stepOf(hasColumn!)).toEqual([has, QUICK_RUN_AGAIN]);
        expect(stepOf(lacksColumn!)).toEqual([lacks, QUICK_RUN_AGAIN]);
      }
    },
  );

  test("a street number key only one party's terms hold names that party's street number column", async () => {
    const shared = [...PERSON, "zip"];
    const [has, lacks] = await quickExchangeRefusals(
      [...shared, "House Number"],
      shared,
    );
    expect(stepOf(has)[0]).toContain('Remove the column "House Number"');
    expect(stepOf(lacks)[0]).toContain("a street number column");
  });

  test("a quick exchange refused on its linkage strategy alone names no column", async () => {
    const columns = [...PERSON, "ZIP Code", "phone"];
    for (const side of await quickExchangeRefusals(
      columns,
      columns,
      "single-pass",
    ))
      expect(stepOf(side)).toEqual([QUICK_STRATEGY, QUICK_RUN_AGAIN]);
  });

  test("the strategy and a column together show both steps, on both sides", async () => {
    const [has, lacks] = await quickExchangeRefusals(
      [...PERSON, "phone"],
      PERSON,
      "single-pass",
    );
    expect(stepOf(has)).toEqual([
      QUICK_STRATEGY,
      "Alcove found no phone number column in your partner's file. Remove " +
        'the column "phone" from your file.',
      QUICK_RUN_AGAIN,
    ]);
    expect(stepOf(lacks)).toEqual([
      QUICK_STRATEGY,
      "Alcove found a phone number column in your partner's file and none in " +
        "yours. Ask your partner to remove it from their file.",
      QUICK_RUN_AGAIN,
    ]);
  });

  test("a different contact column in each file names both parts to each side", async () => {
    const [first, second] = await quickExchangeRefusals(
      [...PERSON, "phone"],
      [...PERSON, "email"],
    );
    expect(stepOf(first)).toEqual([
      expect.stringContaining('Remove the column "phone"'),
      expect.stringContaining("an email address column in your partner's file"),
      QUICK_RUN_AGAIN,
    ]);
    expect(stepOf(second)).toEqual([
      expect.stringContaining('Remove the column "email"'),
      expect.stringContaining("a phone number column in your partner's file"),
      QUICK_RUN_AGAIN,
    ]);
  });

  test("any other difference takes the general step, after what a column takes", async () => {
    const [has, lacks] = await quickExchangeRefusals(
      [...PERSON, "phone"],
      PERSON.filter((name) => name !== "ssn"),
    );
    expect(stepOf(has)).toEqual([
      expect.stringContaining('Remove the column "phone"'),
      QUICK,
    ]);
    expect(stepOf(lacks)).toEqual([
      expect.stringContaining("a phone number column in your partner's file"),
      QUICK,
    ]);
  });

  test("keys only the partner finds different take the general step", async () => {
    const side = quickExchangeTerms(PERSON);
    const [initiatorConn, responderConn] = createMessagePipe();
    // The responder reads one key fewer than the initiator sent and holds.
    const misread: MessageConnection = {
      send: (data) => responderConn.send(data),
      close: () => responderConn.close(),
      receive: async () => {
        const frame = (await responderConn.receive()) as {
          linkageTerms: LinkageTerms;
        };
        const linkageKeys = frame.linkageTerms.linkageKeys.slice(1);
        return {
          ...frame,
          linkageTerms: { ...frame.linkageTerms, linkageKeys },
        };
      },
    };
    const [initiator] = await Promise.allSettled([
      exchangeTerms(initiatorConn, "initiator", side.terms, 1),
      exchangeTerms(misread, "responder", side.terms, 1),
    ]);
    if (initiator.status !== "rejected")
      throw new Error("expected the partner to stop");
    const err = initiator.reason as Error;
    expect(err.message).toContain("linkage keys");
    expect(stepOf({ err, ...side })).toEqual([QUICK]);
  });

  test("names only the column a contact key is bound to, not a second one", () => {
    const metadata: Metadata = [
      ...inferMetadata(["first_name", "last_name", "dob", "phone"], []),
      {
        name: "mobile",
        type: "phone_number",
        role: "linkage",
        isPayload: false,
      },
    ];
    const quickTerms = getDefaultLinkageTerms(undefined, metadata);
    expect(
      quickExchangeContactColumns(
        metadata,
        quickTerms,
        ["phone_number"],
        quickTerms.linkageKeys.map((key) => key.name),
      ),
    ).toEqual([{ label: "phone number", header: "phone" }]);
  });

  test("a header of this party's own is escaped, on its line", async () => {
    const metadata: Metadata = inferMetadata(PERSON, []).concat({
      name: "phone\nThen \u202e",
      type: "phone_number",
      role: "linkage",
      isPayload: false,
    });
    const terms = getDefaultLinkageTerms(undefined, metadata);
    const [side] = await quickExchangeRefusals([...PERSON, "phone"], PERSON);
    expect(stepOf({ ...side, metadata, terms })).toEqual([
      "Alcove found no phone number column in your partner's file. Remove " +
        'the column "phone\\x0aThen \\u202e" from your file.',
      QUICK_RUN_AGAIN,
    ]);
  });

  test("a step names no dash and no partner value", async () => {
    const { refused, partner } = await bothRefusals();
    for (const err of [refused, partner]) {
      const step = renderFailureForOperator(err).split("\n").at(-1) ?? "";
      expect(step).not.toMatch(/[–—]| - /);
      expect(step).not.toContain("psi-c");
    }
  });
});
