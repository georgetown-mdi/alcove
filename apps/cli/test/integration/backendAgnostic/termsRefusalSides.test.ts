import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { getLogger } from "@alcove/untrusted-text/logger";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  PayloadReceiveFillAnswer,
  PreparedExchange,
} from "@alcove/exchange/exchange";
import type { TermsChange } from "@alcove/exchange/protocolSetup";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

vi.mock("../../../src/util/prompt", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/prompt")
  >("../../../src/util/prompt");
  return { ...actual, promptConfirm: vi.fn() };
});

import { keyFileSavedConfigNotWrittenRemedy } from "../../../src/failureRemedy";
import { loadKeyFile, saveKeyFile } from "../../../src/keyFile";
import {
  runProtocol,
  type ProtocolConnectionConfig,
} from "../../../src/protocol";
import {
  payloadReceiveFillConfirmation,
  termsChangeHandler,
  termsProposalPath,
} from "../../../src/termsChange";
import { TERMS_REFUSAL_NEXT_STEPS } from "../../../src/termsRefusalRemedy";
import { buildErrorEvent } from "../../../src/eventStream";
import { renderFailureForOperator } from "../../../src/util/exit";
import { promptConfirm } from "../../../src/util/prompt";
import { firstNameTerms } from "../../support";
import { fileKeyStore } from "../../../src/keyStore";

// Two CLI parties whose linkage strategies differ run a real file-drop
// exchange. The party that refuses and the party whose run its abort ends each
// state the difference from their own side, and both read the same next step.

const SHARED_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/** What each strategy is called, with the value a configuration states. */
const STRATEGY_WORDS = {
  cascade: "one key at a time (cascade)",
  "single-pass": "all keys at once (single-pass)",
};

let work: string;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-terms-sides-"));
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function prepared(
  identity: string,
  strategy: LinkageTerms["linkageStrategy"],
): PreparedExchange {
  return prepareForExchange(
    {
      linkageTerms: { ...firstNameTerms, identity, linkageStrategy: strategy },
    },
    identity,
    [{ first_name: "Bob" }],
    ["first_name"],
  );
}

async function run(
  name: string,
  dropDir: string,
  exchange: PreparedExchange,
  writeConfig?: () => void,
  onTermsChange?: (change: TermsChange) => Promise<void>,
  onPayloadReceiveFill?: (
    columns: string[],
  ) => Promise<PayloadReceiveFillAnswer>,
): Promise<string> {
  const keyFilePath = path.join(work, `${name}.key`);
  saveKeyFile(keyFilePath, { sharedSecret: SHARED_SECRET });
  const connection: ProtocolConnectionConfig = {
    channel: "filedrop",
    path: dropDir,
    options: {
      pollIntervalMs: 1,
      peerTimeoutMs: 20_000,
      inactivityTimeoutMs: 20_000,
    },
  };
  try {
    await runProtocol({
      connection,
      auth: {
        sharedSecret: SHARED_SECRET,
        keyStore: fileKeyStore(keyFilePath),
      },
      prepared: exchange,
      output: path.join(work, `${name}-out`),
      verbosity: -1,
      loggerName: `terms-sides-${name}`,
      ...(onTermsChange === undefined ? {} : { onTermsChange }),
      ...(onPayloadReceiveFill === undefined ? {} : { onPayloadReceiveFill }),
      ...(writeConfig === undefined
        ? {}
        : {
            onlineSetup: {
              configPath: path.join(work, `${name}.yaml`),
              kept: false,
              accepting: false,
              writeConfig,
            },
          }),
    });
  } catch (err) {
    return renderFailureForOperator(err);
  }
  throw new Error(`${name} completed an exchange its terms should refuse`);
}

test("each party states a linkage strategy difference from its own side", async () => {
  const dropDir = fs.mkdtempSync(path.join(work, "drop-"));
  const [[cascade, singlePass]] = await withCapturedLogs(
    () =>
      Promise.all([
        run("cascade", dropDir, prepared("Cascade Co", "cascade")),
        run("single-pass", dropDir, prepared("Single Pass Co", "single-pass")),
      ]),
    () => true,
  );
  const sides = [
    {
      rendered: cascade,
      own: `You chose ${STRATEGY_WORDS.cascade}, and your partner chose ${STRATEGY_WORDS["single-pass"]}.`,
    },
    {
      rendered: singlePass,
      own: `You chose ${STRATEGY_WORDS["single-pass"]}, and your partner chose ${STRATEGY_WORDS.cascade}.`,
    },
  ];
  for (const { rendered, own } of sides) expect(rendered).toContain(own);
  // One party refused, and the other read the refusal from the partner.
  expect(
    sides.filter(({ rendered }) =>
      rendered.includes("Your partner's linkage terms and yours differ. "),
    ),
  ).toHaveLength(1);
  expect(
    sides.filter(({ rendered }) =>
      rendered.includes(
        "Your partner stopped the exchange because the linkage terms differ. ",
      ),
    ),
  ).toHaveLength(1);
  for (const { rendered } of sides)
    expect(rendered.endsWith(`\n${TERMS_REFUSAL_NEXT_STEPS.configured}`)).toBe(
      true,
    );
}, 30_000);

test("the party whose partner refused reads the received columns that differ too", async () => {
  const dropDir = fs.mkdtempSync(path.join(work, "drop-"));
  const receiving = (
    strategy: LinkageTerms["linkageStrategy"],
    column: string,
  ): PreparedExchange =>
    prepareForExchange(
      {
        linkageTerms: {
          ...firstNameTerms,
          identity: `${strategy} Co`,
          linkageStrategy: strategy,
          payload: { receive: [{ name: column }] },
        },
      },
      `${strategy} Co`,
      [{ first_name: "Bob" }],
      ["first_name"],
    );
  const [rendered] = await withCapturedLogs(
    () =>
      Promise.all([
        run("cascade", dropDir, receiving("cascade", "notes")),
        run("single-pass", dropDir, receiving("single-pass", "phone")),
      ]),
    () => true,
  );
  for (const [index, column] of ["notes", "phone"].entries())
    expect(rendered[index]).toContain(
      `You expect the column "${column}", and your partner does not send it.`,
    );
}, 30_000);

// Neither party's terms are known to be the changed ones, so the two sides read
// one account and one plan whichever connects first and refuses, on a first run
// and on a later one.
test.each(
  (["cascade", "single-pass"] as const).flatMap((first) =>
    (["quick", "first-run", "established", undefined] as const).map(
      (standing) => ({ first, standing }),
    ),
  ),
)(
  "both sides read the same plan and no account of who changed: $first connects first, $standing",
  async ({ first, standing }) => {
    const dropDir = fs.mkdtempSync(path.join(work, "drop-"));
    const second = first === "cascade" ? "single-pass" : "cascade";
    const side = (strategy: "cascade" | "single-pass") =>
      runProtocol({
        connection: {
          channel: "filedrop",
          path: dropDir,
          options: {
            pollIntervalMs: 1,
            peerTimeoutMs: 20_000,
            inactivityTimeoutMs: 20_000,
          },
        },
        prepared: prepared(`${strategy} Co`, strategy),
        output: path.join(work, `${strategy}-out`),
        verbosity: -1,
        loggerName: `terms-order-${strategy}`,
        ...(standing === "quick"
          ? { auth: null }
          : {
              auth: {
                sharedSecret: SHARED_SECRET,
                keyStore: fileKeyStore(path.join(work, `${strategy}.key`)),
              },
              unsentColumnsContext: { configuration: undefined, standing },
            }),
      }).then(
        () => {
          throw new Error("the terms should have stopped this run");
        },
        (err: unknown) => err,
      );
    if (standing !== "quick")
      for (const strategy of [first, second])
        saveKeyFile(path.join(work, `${strategy}.key`), {
          sharedSecret: SHARED_SECRET,
        });
    const [errors] = await withCapturedLogs(
      async () => {
        const firstSide = side(first);
        await vi.waitFor(() => {
          expect(fs.readdirSync(dropDir)).not.toHaveLength(0);
        });
        return Promise.all([firstSide, side(second)]);
      },
      () => true,
    );
    const plan =
      standing === "quick"
        ? "Agree with your partner on one strategy, and both give the same " +
          "--linkage-strategy.\nThen you both run the exchange again."
        : TERMS_REFUSAL_NEXT_STEPS.configured;
    for (const [index, err] of errors.entries()) {
      const [own, other] =
        index === 0 ? ([first, second] as const) : ([second, first] as const);
      // A quick exchange's party may have left the strategy at its default.
      const [yours, theirs] =
        standing === "quick"
          ? ["our run uses", "your partner's uses"]
          : ["ou chose", "your partner chose"];
      const difference = `${yours} ${STRATEGY_WORDS[own]}, and ${theirs} ${STRATEGY_WORDS[other]}`;
      const rendered = renderFailureForOperator(err);
      expect(rendered).toContain(` differ. Y${difference}.\n`);
      expect(rendered.endsWith(`\n${plan}`)).toBe(true);
      expect(rendered).not.toMatch(/\bchanged?\b|\bnow\b|no longer/);
      const event = buildErrorEvent(err, "run");
      expect(event.nextStep).toBe(plan);
      expect(event.termsChange).toEqual({
        proposalWritten: false,
        ...(standing === undefined
          ? {}
          : { firstRun: standing !== "established" }),
        otherTerms: [`y${difference}`],
      });
    }
  },
  30_000,
);

// The key-file save runs inside the terms exchange once the terms are agreed
// on, and the configuration write after it, so a run the terms refuse reaches
// neither and keeps its secret. The run passing that write states the online
// invitation's step.
test("a run refused at the terms exchange runs no configuration write", async () => {
  const dropDir = fs.mkdtempSync(path.join(work, "drop-"));
  let configurationWrites = 0;
  const configurationWrite = (): void => {
    configurationWrites += 1;
  };
  const [[hooked, plain]] = await withCapturedLogs(
    () =>
      Promise.all([
        run(
          "hooked",
          dropDir,
          prepared("Cascade Co", "cascade"),
          configurationWrite,
        ),
        run("plain", dropDir, prepared("Single Pass Co", "single-pass")),
      ]),
    () => true,
  );
  expect(configurationWrites).toBe(0);
  for (const name of ["hooked", "plain"])
    expect(loadKeyFile(path.join(work, `${name}.key`))?.sharedSecret).toBe(
      SHARED_SECRET,
    );
  expect(
    hooked.endsWith(`\n${TERMS_REFUSAL_NEXT_STEPS["online-invitation"]}`),
  ).toBe(true);
  expect(plain.endsWith(`\n${TERMS_REFUSAL_NEXT_STEPS.configured}`)).toBe(true);
}, 30_000);

// The deduplicate the invitation declared is held after the terms exchange,
// once the key file is saved, and the configuration step runs only after that
// check, so an accept it refuses has a key file and no configuration.
test("an online accept refused at the deduplicate check writes no configuration and states the key file's step", async () => {
  const dropDir = fs.mkdtempSync(path.join(work, "drop-"));
  const accepting: PreparedExchange = {
    ...prepared("Accepting Co", "cascade"),
    expectedPartnerDeduplicate: true,
  };
  const configPath = path.join(work, "accepting.yaml");
  const keyPath = path.join(work, "accepting.key");
  let configurationWrites = 0;
  let invitingConfigurationWrites = 0;
  const [[acceptingRendered, invitingRendered]] = await withCapturedLogs(
    () =>
      Promise.all([
        run("accepting", dropDir, accepting, () => {
          configurationWrites += 1;
          fs.writeFileSync(configPath, "written after the check");
        }),
        run("inviting", dropDir, prepared("Inviting Co", "cascade"), () => {
          invitingConfigurationWrites += 1;
        }),
      ]),
    () => true,
  );
  expect(configurationWrites).toBe(0);
  // The check runs on the accepting side only, so the inviter passes its own
  // checks, runs its configuration step, and then reads the abort.
  expect(invitingConfigurationWrites).toBe(1);
  expect(invitingRendered).toMatch(/^Your partner stopped the exchange\./);
  expect(fs.existsSync(configPath)).toBe(false);
  expect(loadKeyFile(keyPath)?.sharedSecret).not.toBe(SHARED_SECRET);
  // The refusal states its own step, a new invitation, so the line beneath it
  // adds only the key file's part.
  expect(acceptingRendered).toContain(
    "differ from the invitation you accepted: the invitation declared deduplicate true",
  );
  expect(
    acceptingRendered.endsWith(
      `\n${keyFileSavedConfigNotWrittenRemedy(
        {
          state: "configuration-not-written",
          configPath,
          keyPath,
          writeFailed: false,
        },
        { kind: "failed", errorStatesItsStep: true },
      )}`,
    ),
  ).toBe(true);
}, 30_000);

// An online accept writes its configuration only after the checks that can
// refuse the run, the payload-fill confirmation among them, so a declined
// confirmation leaves a key file and no configuration, and the refusal says so.
test("an online accept that declines the payload columns writes no configuration and states the key file's step", async () => {
  vi.mocked(promptConfirm).mockResolvedValue(false);
  const dropDir = fs.mkdtempSync(path.join(work, "drop-"));
  const configPath = path.join(work, "accepting.yaml");
  const keyPath = path.join(work, "accepting.key");
  const sending = prepareForExchange(
    {
      metadata: [
        ...inferMetadata(["first_name"], []),
        { name: "notes", type: "other", role: "payload", isPayload: true },
      ],
      linkageTerms: { ...firstNameTerms, identity: "Sending Co" },
    },
    "Sending Co",
    [{ first_name: "Bob", notes: "n" }],
    ["first_name", "notes"],
  );
  let configurationWrites = 0;
  let sendingConfigurationWrites = 0;
  const [[acceptingRendered, sendingRendered]] = await withCapturedLogs(
    () =>
      Promise.all([
        run(
          "accepting",
          dropDir,
          prepared("Accepting Co", "cascade"),
          () => {
            configurationWrites += 1;
            fs.writeFileSync(configPath, "written after the check");
          },
          undefined,
          payloadReceiveFillConfirmation({
            configPath,
            configWrittenAfterChecks: true,
            interactive: true,
            log: getLogger("terms-sides-accepting"),
          }),
        ),
        run("sending", dropDir, sending, () => {
          sendingConfigurationWrites += 1;
        }),
      ]),
    () => true,
  );
  expect(configurationWrites).toBe(0);
  // Only the receiving side asks, so the sending side runs its configuration
  // step and then reads the decline.
  expect(sendingConfigurationWrites).toBe(1);
  expect(sendingRendered).toMatch(/^Your partner stopped the exchange\./);
  expect(fs.existsSync(configPath)).toBe(false);
  expect(loadKeyFile(keyPath)?.sharedSecret).not.toBe(SHARED_SECRET);
  expect(acceptingRendered).toContain(", and no configuration was written.\n");
  expect(acceptingRendered).toContain(
    "\nAsk your partner about the columns.\n",
  );
  expect(acceptingRendered).not.toContain("Run the exchange again");
  expect(
    acceptingRendered.endsWith(
      `\n${keyFileSavedConfigNotWrittenRemedy(
        {
          state: "configuration-not-written",
          configPath,
          keyPath,
          writeFailed: false,
        },
        { kind: "failed", errorStatesItsStep: true },
      )}`,
    ),
  ).toBe(true);
}, 30_000);

// A configuration `alcove accept` kept holds the previous acceptance's
// expected_partner_deduplicate until the run's step after the terms exchange
// refreshes it, so a run cut before that step leaves the old value. The
// `alcove exchange` its step advises holds the partner to that value, with the
// exchange command's terms-change handler.
test("a kept configuration's stale acceptance record stops the next exchange at the terms, naming alcove terms apply", async () => {
  const dropDir = fs.mkdtempSync(path.join(work, "drop-"));
  const kept: PreparedExchange = {
    ...prepared("Kept Co", "cascade"),
    expectedPartnerDeduplicate: false,
  };
  const partner = prepareForExchange(
    {
      linkageTerms: {
        ...firstNameTerms,
        identity: "Partner Co",
        deduplicate: true,
      },
    },
    "Partner Co",
    [{ first_name: "Bob" }],
    ["first_name"],
  );
  const keptConfig = path.join(work, "kept.yaml");
  const [[keptRendered]] = await withCapturedLogs(
    () =>
      Promise.all([
        run(
          "kept",
          dropDir,
          kept,
          undefined,
          termsChangeHandler({
            configPath: keptConfig,
            configured: kept,
            fileIdentity: kept.linkageTerms?.identity,
            keyStore: fileKeyStore(path.join(work, "kept.key")),
            interactive: false,
            standing: "established",
            log: getLogger("terms-sides-kept"),
          }),
        ),
        run("partner", dropDir, partner),
      ]),
    () => true,
  );
  expect(keptRendered).toContain(
    "Your partner's linkage terms differ from yours",
  );
  expect(keptRendered).toContain("alcove terms apply ");
  expect(fs.existsSync(termsProposalPath(keptConfig))).toBe(true);
  expect(loadKeyFile(path.join(work, "kept.key"))?.sharedSecret).toBe(
    SHARED_SECRET,
  );
}, 30_000);
