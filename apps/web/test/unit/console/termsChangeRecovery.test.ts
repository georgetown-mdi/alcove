import { describe, expect, test } from "vitest";

import {
  RelayedTerminalError,
  relayedTermsChangeOf,
} from "@psi/jobClient/serverJobExchangeDriver";
import { alcoveVersion } from "@utils/clientConfig";
import { applyJobTermsProposal } from "@psi/jobClient/termsProposalClient";
import { buildImageReference } from "@alcove/printed-run-commands/dockerRunCommand";
import { failureFor } from "@exchange/runFailure";
import {
  QUICK_EXCHANGE_UNKNOWN_DIFFERENCE_STEP,
  quickExchangeStep,
} from "@alcove/failure-causes/termsDifference";
import { termsApplyOutcomeMessage } from "@console/termsChangeRecoveryModel";
import { termsChangeView } from "@psi/termsChangeView";

import type { QuickExchangeDifference } from "@alcove/failure-causes/termsDifference";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";
import type { RelayedTermsChange } from "@psi/jobClient/serverJobExchangeDriver";
import type { RunFailure } from "@exchange/runFailure";

/** The sentence an apply outcome shows on a container's console, without its
 * command. */
function termsApplyOutcomeText(
  outcome: Parameters<typeof termsApplyOutcomeMessage>[0],
  wayBack?: Parameters<typeof termsApplyOutcomeMessage>[2],
): string {
  return termsApplyOutcomeMessage(outcome, false, wayBack).message;
}

const RELAYED_EVENT: RelayEvent = {
  v: 1,
  type: "error",
  category: "config",
  message: "terms the console's own copy replaces",
  termsChange: {
    proposalWritten: true,
    received: { added: ["county"], removed: ["notes"] },
    partnerDeduplicate: { expected: false, presented: true },
    otherTerms: [],
  },
};

describe("a relayed terms change", () => {
  test("is read off the terminal event whole", () => {
    expect(relayedTermsChangeOf(RELAYED_EVENT)).toEqual({
      proposalWritten: true,
      delta: {
        received: { added: ["county"], removed: ["notes"] },
        sent: undefined,
        partnerDeduplicate: { expected: false, presented: true },
        otherTerms: [],
      },
    });
  });

  test("is absent where the event states none or states a malformed one", () => {
    expect(
      relayedTermsChangeOf({ ...RELAYED_EVENT, termsChange: undefined }),
    ).toBeUndefined();
    expect(
      relayedTermsChangeOf({
        ...RELAYED_EVENT,
        termsChange: { proposalWritten: true, otherTerms: [], sent: {} },
      }),
    ).toBeUndefined();
    expect(
      relayedTermsChangeOf({
        ...RELAYED_EVENT,
        termsChange: { proposalWritten: true, otherTerms: [], firstRun: "yes" },
      }),
    ).toBeUndefined();
  });

  test("holds the CLI's sentences as written, or no change where they are malformed", () => {
    const summary = {
      added: [],
      removed: ['Linkage key "caf\\xe9": SSN.'],
      changed: [],
      sent: [],
      received: [],
      results: [],
      other: [],
    };
    const read = (stated: unknown) =>
      relayedTermsChangeOf({
        ...RELAYED_EVENT,
        termsChange: { proposalWritten: true, otherTerms: [], summary: stated },
      });
    expect(read(summary)?.summary).toEqual(summary);
    expect(read(undefined)).not.toHaveProperty("summary");
    expect(read({ ...summary, removed: ["caf\u00e9"] })).toBeUndefined();
    expect(read({ removed: [] })).toBeUndefined();
  });

  test("says that the partner's deduplicate is on where the event does", () => {
    const read = (partnerDeduplicateOn: unknown) =>
      relayedTermsChangeOf({
        ...RELAYED_EVENT,
        termsChange: {
          proposalWritten: true,
          otherTerms: [],
          partnerDeduplicateOn,
        },
      });
    const change = read(true);
    expect(change && termsChangeView(change.delta, true)).toEqual([
      {
        label: "Your partner's duplicate matches",
        entries: ["several of your partner's records can match one of yours"],
      },
    ]);
    expect(read(undefined)?.delta).not.toHaveProperty("partnerDeduplicateOn");
    expect(read(false)).toBeUndefined();
  });

  test("says whether the run is a first one only where the event does", () => {
    const read = (firstRun?: boolean) =>
      relayedTermsChangeOf({
        ...RELAYED_EVENT,
        termsChange: {
          ...(RELAYED_EVENT.termsChange as object),
          ...(firstRun === undefined ? {} : { firstRun }),
        },
      });
    expect(read(true)?.firstRun).toBe(true);
    expect(read(false)?.firstRun).toBe(false);
    expect(read()).not.toHaveProperty("firstRun");
  });

  test("becomes a config failure the run step shows with the differences, offering no retry", () => {
    const error = new RelayedTerminalError(RELAYED_EVENT.message as string);
    error.nextStep = "Run alcove terms apply.";
    error.termsChange = relayedTermsChangeOf(RELAYED_EVENT);
    const failure = failureFor("exchange", error);
    expect(failure.category).toBe("config");
    expect(failure.title).toBe("Your partner's linkage terms and yours differ");
    expect(failure.message).toBe(
      `${STOPPED} ${PLAN} Start over, move alcove.yaml and .alcove.key out ` +
        "of your working folder, create a new invitation, and send it to " +
        "your partner.",
    );
    expect(failure.termsChange).toBe(error.termsChange);
    expect(failure.retry).toBe("withheld");
  });
});

const STOPPED =
  "The exchange stopped before any linkage key or payload was sent.";
const PLAN =
  "One of you applies the other's terms, or you both agree on new ones, then " +
  "you both run the exchange again.";

const OPENED = { openedConfiguration: { keyStoreNamed: false } };

const NO_DIFFERENCE = {
  received: undefined,
  sent: undefined,
  partnerDeduplicate: undefined,
  otherTerms: [],
};

/** The console's alert for a run stopped over `termsChange`, reported with the
 * exit code of the partner's refusal and the CLI's own step. */
function alertFor(
  termsChange: RelayedTermsChange,
  context: Parameters<typeof failureFor>[2],
  failureCause?: RelayedTerminalError["failureCause"],
  nextStep = "Run alcove invite or pass --linkage-strategy.",
): RunFailure {
  const error = new RelayedTerminalError("the CLI's report");
  error.exitCode = 76;
  error.nextStep = nextStep;
  error.termsChange = termsChange;
  error.failureCause = failureCause;
  return failureFor("exchange", error, context);
}

describe("the console's alert for terms that differ", () => {
  const difference = {
    proposalWritten: false,
    delta: { ...NO_DIFFERENCE, otherTerms: ["you chose one key at a time"] },
  };

  test.each([
    {
      run: "an opened configuration, the proposal written",
      termsChange: { ...difference, proposalWritten: true },
      context: OPENED,
      step:
        "To apply theirs, choose Apply to alcove.yaml below. To have your " +
        "partner apply yours, start over, choose Make a terms update on the " +
        "review step, and send it to them. If you already made one, send " +
        "them that one.",
    },
    {
      run: "an opened configuration the partner refused",
      termsChange: difference,
      context: OPENED,
      step:
        "To have your partner apply yours, start over, choose Make a terms " +
        "update on the review step, and send it to them. If you already made " +
        "one, send them that one. To apply theirs, ask them for a terms " +
        'update, start over, and put it under "Terms update from your ' +
        'partner" on the review step.',
    },
    {
      run: "a quick exchange another version of Alcove stopped",
      termsChange: difference,
      context: { quickExchange: true as const },
      step:
        "Start over, and both choose the same option under " +
        '"How keys are tried". A quick ' +
        "exchange takes its other terms from each party's input file: a " +
        "phone, email, street number, ZIP, state, or county column in only " +
        "one of the two files makes them differ, and the party whose file " +
        "has it removes that column. If you run different versions of " +
        "Alcove, update both. Or choose Create an invitation on the start " +
        "page, and agree on the terms through it.",
    },
    {
      run: "an accepted invitation",
      termsChange: difference,
      context: { seat: "acceptor" as const },
      step:
        "Ask your partner for a new invitation and choose Start over with a " +
        "fresh invitation.",
    },
    {
      run: "a run the start page found",
      termsChange: difference,
      context: { onStartPage: true },
      step:
        "Choose Discard. If alcove.yaml is in your working folder, move " +
        "alcove.yaml and .alcove.key out of your working folder. Then set " +
        "the exchange up again with the terms you agree on.",
    },
    {
      run: "an accepted run the start page found",
      termsChange: difference,
      context: { onStartPage: true, seat: "acceptor" as const },
      step:
        "Ask your partner for a new invitation with the terms you agree on. " +
        "Then choose Discard, move alcove.yaml and .alcove.key out of your " +
        "working folder, and accept the new invitation.",
    },
  ])(
    "gives the shared plan, then $run's own controls",
    ({ termsChange, context, step }) => {
      for (const firstRun of [true, false, undefined]) {
        const failure = alertFor(
          firstRun === undefined ? termsChange : { ...termsChange, firstRun },
          context,
        );
        expect(failure).toMatchObject({
          category: "config",
          title: "Your partner's linkage terms and yours differ",
          message: `${STOPPED} ${PLAN} ${step}`,
          retry: "withheld",
        });
        expect(failure.message).not.toContain(failure.title);
        expect(failure.message).not.toMatch(/(^|\. )Start over\./);
        expect(failure.message).not.toMatch(
          /alcove (invite|accept|terms)|--linkage-strategy|\bchanged\b/,
        );
      }
    },
  );

  const STRATEGY_STEP =
    'Agree with your partner on one option, and both choose it under "How ' +
    'keys are tried".';
  const REMOVE_OWN =
    "Alcove found no phone number column in your partner's file. Remove the " +
    'column "phone" from your file.';
  const ASK_TO_REMOVE =
    "Alcove found a phone number column in your partner's file and none in " +
    "yours. Ask your partner to remove it from their file.";
  const RUN_AGAIN =
    "Then choose Start over, and you both run the exchange again.";
  const OTHER_STEP =
    `${PLAN} Choose Start over to run it again. A quick exchange takes its ` +
    "terms from each party's input file. If you run different versions of " +
    "Alcove, update both. Or choose Create " +
    "an invitation on the start page, and agree on the terms through it.";
  const NOTHING: QuickExchangeDifference = {
    strategy: false,
    ownColumns: [],
    partnerColumns: [],
    other: false,
  };
  const phone = { label: "phone number", header: "phone" };

  test.each([
    { differs: "the strategy", over: { strategy: true }, steps: STRATEGY_STEP },
    {
      differs: "a column only this party's file has",
      over: { ownColumns: [phone] },
      steps: REMOVE_OWN,
    },
    {
      differs: "a column only the partner's file has",
      over: { partnerColumns: ["phone number"] },
      steps: ASK_TO_REMOVE,
    },
    {
      differs: "the strategy and a column",
      over: { strategy: true, ownColumns: [phone] },
      steps: `${STRATEGY_STEP} ${REMOVE_OWN}`,
    },
  ])(
    "a quick exchange's step follows what differs: $differs",
    ({ over, steps }) => {
      const nextStep = quickExchangeStep({ ...NOTHING, ...over });
      const message = alertFor(
        difference,
        { quickExchange: true },
        undefined,
        nextStep,
      ).message;
      expect(message).toBe(`${STOPPED} ${steps} ${RUN_AGAIN}`);
      expect(message).not.toMatch(/--linkage-strategy|rename/);
    },
  );

  test("a quick exchange differing in something else keeps the plan", () => {
    const nextStep = quickExchangeStep({ ...NOTHING, other: true });
    expect(
      alertFor(difference, { quickExchange: true }, undefined, nextStep)
        .message,
    ).toBe(`${STOPPED} ${OTHER_STEP}`);
  });

  test("a quick exchange that cannot tell what differs gets the console's step", () => {
    const { message } = alertFor(
      difference,
      { quickExchange: true },
      undefined,
      QUICK_EXCHANGE_UNKNOWN_DIFFERENCE_STEP,
    );
    expect(message).toContain(
      `${STOPPED} ${PLAN} Start over, and both choose the same option under ` +
        '"How keys are tried".',
    );
    expect(message).not.toMatch(/--linkage-strategy|alcove (invite|accept)/);
  });

  const unsent = {
    proposalWritten: false,
    delta: { ...NO_DIFFERENCE, sent: { added: [], removed: ['a "b"', "zip"] } },
  };

  test.each([
    { context: OPENED, reach: "start over" },
    {
      context: { seat: "acceptor" as const },
      reach: "choose Back to your columns",
    },
  ])(
    "names the columns the partner asked for and where to send them: $reach",
    ({ context, reach }) => {
      const failure = alertFor(unsent, context);
      expect(failure.title).toBe(
        "Your partner asked for columns you do not send",
      );
      expect(failure.message).toBe(
        'Your partner asked for "a ""b""", "zip", and your column settings do ' +
          "not send them, so your partner stopped this exchange before any " +
          `linkage key or payload was sent. To send them, ${reach}, set them ` +
          "to be sent to your partner, ask your partner to start their side " +
          "again, and start the exchange. If your file does not have them, " +
          "choose a file that does. If you do not want to send them, ask " +
          "your partner to go on without them.",
      );
      expect(failure.settingsCannotResolve).toBeUndefined();
    },
  );

  test("says an invitation for a single exchange cannot run again on a first run alone", () => {
    const spent = /that invitation cannot run again/;
    expect(alertFor({ ...unsent, firstRun: true }, OPENED).message).toMatch(
      spent,
    );
    for (const termsChange of [{ ...unsent, firstRun: false }, unsent])
      expect(alertFor(termsChange, OPENED).message).not.toMatch(spent);
  });

  test("names a long list's first columns and counts the rest", () => {
    const columns = Array.from({ length: 7 }, (_, index) => `c${index}`);
    expect(
      alertFor(
        {
          ...unsent,
          delta: { ...NO_DIFFERENCE, sent: { added: ["x"], removed: columns } },
        },
        OPENED,
      ).message,
    ).toMatch(
      /"c0", "c1", "c2", "c3", "c4", and 2 more, .* You also send a column your partner did not ask for/,
    );
  });

  test("on a first run alone, says to ask for the columns the partner does not send", () => {
    const missing = {
      proposalWritten: true,
      delta: { ...NO_DIFFERENCE, received: { added: [], removed: ["notes"] } },
    };
    const ask = / To receive the columns your partner does not send, ask them/;
    expect(alertFor({ ...missing, firstRun: true }, OPENED).message).toMatch(
      ask,
    );
    for (const termsChange of [{ ...missing, firstRun: false }, missing])
      expect(alertFor(termsChange, OPENED).message).not.toMatch(ask);
  });

  const COLUMNS_STEP =
    " To send the columns your partner asks for, set them to be sent to " +
    "your partner on the columns step.";

  test.each([
    { also: "other terms", delta: { otherTerms: ["you chose count only"] } },
    {
      also: "received columns",
      delta: { received: { added: ["notes"], removed: [] } },
    },
    {
      also: "the partner's deduplicate",
      delta: { partnerDeduplicate: { expected: false, presented: true } },
    },
  ])(
    "where $also differ too, gives the plan and where the columns are set",
    ({ delta }) => {
      const mixed = { ...unsent, delta: { ...unsent.delta, ...delta } };
      for (const context of [OPENED, { seat: "acceptor" as const }]) {
        const failure = alertFor(mixed, context);
        expect(failure.title).toBe(
          "Your partner's linkage terms and yours differ",
        );
        expect(failure.message.startsWith(`${STOPPED} ${PLAN} `)).toBe(true);
        expect(failure.message.endsWith(COLUMNS_STEP)).toBe(true);
        expect(failure.message).not.toContain("your partner stopped");
      }
      expect(alertFor(mixed, {}).message).not.toContain("columns step");
    },
  );
});

describe("the terms change as the web app shows it", () => {
  const delta = {
    received: { added: ["a\u202eb"], removed: [] },
    sent: { added: ["zip"], removed: [] },
    partnerDeduplicate: { expected: false, presented: true },
    otherTerms: ["you chose count only"],
  };

  test("uses the command line's sections and labels, escaping a raw name", () => {
    expect(termsChangeView(delta, false)).toEqual([
      {
        label: "Columns your partner sends you that your terms do not list",
        entries: ["a\\u202eb"],
      },
      {
        label:
          "Columns you send that your partner's terms do not list (your partner decides on these)",
        entries: ["zip"],
      },
      {
        label: "Your partner's deduplicate",
        entries: ["true (you expect false)"],
      },
      { label: "Other terms that differ", entries: ["You chose count only."] },
    ]);
  });

  test("leaves a name the console already escaped as it arrived", () => {
    expect(
      termsChangeView(
        { ...delta, received: { added: ["a\\u202eb"], removed: [] } },
        true,
      )[0]?.entries,
    ).toEqual(["a\\u202eb"]);
  });
});

describe("applying the proposal from the run step", () => {
  const respond =
    (status: number, body?: unknown): typeof fetch =>
    () =>
      Promise.resolve(
        new Response(body === undefined ? null : JSON.stringify(body), {
          status,
        }),
      );

  test("reads each answer the console gives", async () => {
    expect(
      await applyJobTermsProposal("id", respond(200, { status: "applied" })),
    ).toEqual({ kind: "applied" });
    expect(
      await applyJobTermsProposal(
        "id",
        respond(200, { status: "applied", cliWarning: "every run is refused" }),
      ),
    ).toEqual({ kind: "applied", cliWarning: "every run is refused" });
    expect(
      await applyJobTermsProposal(
        "id",
        respond(200, { status: "applied", cliWarning: 7 }),
      ),
    ).toEqual({ kind: "applied" });
    expect(
      await applyJobTermsProposal(
        "id",
        respond(200, { status: "configuration-changed" }),
      ),
    ).toEqual({ kind: "configuration-changed" });
    expect(
      await applyJobTermsProposal(
        "id",
        respond(200, { status: "proposal-changed" }),
      ),
    ).toEqual({ kind: "proposal-changed" });
    expect(await applyJobTermsProposal("id", respond(404))).toEqual({
      kind: "unavailable",
    });
    expect(await applyJobTermsProposal("id", respond(409))).toEqual({
      kind: "busy",
    });
    expect(
      await applyJobTermsProposal("id", respond(200, { status: "timeout" })),
    ).toEqual({ kind: "error" });
    expect(
      await applyJobTermsProposal("id", () =>
        Promise.reject(new Error("offline")),
      ),
    ).toEqual({ kind: "error" });
  });

  test("says what happened and what to do where nothing was applied", () => {
    for (const outcome of [
      "busy",
      "configuration-changed",
      "proposal-changed",
      "refused",
      "unavailable",
      "error",
    ] as const)
      expect(termsApplyOutcomeText(outcome)).toMatch(/\.$/);
    expect(termsApplyOutcomeText("configuration-changed")).toBe(
      "The alcove.yaml in your working folder changed after this run " +
        "started, so nothing was applied. Start over, and choose " +
        '"Go back to editing" if the step offers it.',
    );
  });

  test("says alcove.yaml was not changed only where the console's answer says so", () => {
    expect(termsApplyOutcomeText("refused")).toContain(
      "alcove.yaml was not changed",
    );
    for (const outcome of ["unavailable", "error"] as const) {
      const text = termsApplyOutcomeText(outcome);
      expect(text).toContain("did not confirm");
      expect(text).not.toMatch(/not changed|nothing was applied/);
    }
  });

  test("names Discard, and no Start over, where the page offers only that", () => {
    for (const outcome of [
      "configuration-changed",
      "proposal-changed",
      "refused",
      "unavailable",
      "error",
    ] as const) {
      const text = termsApplyOutcomeText(outcome, "discard");
      expect(text).toMatch(/choose Discard/i);
      expect(text).not.toMatch(/start over/i);
      expect(termsApplyOutcomeText(outcome)).toMatch(/start over/i);
    }
    expect(termsApplyOutcomeMessage("busy", false, "discard")).toEqual(
      termsApplyOutcomeMessage("busy", false),
    );
  });

  test("says the proposal's file changed, and names no command", () => {
    expect(termsApplyOutcomeMessage("proposal-changed", false)).toEqual({
      message:
        "The file holding your partner's terms changed after this run showed " +
        "them, so nothing was applied. Start over and run the exchange " +
        "again to see their terms.",
    });
  });

  test("names the apply as the command over the working folder for each system, on the proposal beside alcove.yaml", () => {
    const image = buildImageReference(alcoveVersion());
    for (const outcome of ["unavailable", "error"] as const) {
      const message = termsApplyOutcomeMessage(outcome, false);
      expect(message.message).toContain("the command below for your system");
      expect(message.command).toEqual({
        runCommand:
          'docker run --rm -it --user "$(id -u):$(id -g)" --mount ' +
          '"type=bind,src=/path/to/your/working-folder,dst=/work" ' +
          `${image} terms apply @alcove.proposed-terms`,
        windowsRunCommand:
          "docker run --rm -it --mount " +
          '"type=bind,src=C:\\path\\to\\your\\working-folder,dst=/work" ' +
          `${image} terms apply "@alcove.proposed-terms"`,
        podmanRunCommand:
          "podman run --rm -it --userns=keep-id:uid=1000,gid=1000 --mount " +
          '"type=bind,src=/path/to/your/working-folder,dst=/work" ' +
          `${image} terms apply @alcove.proposed-terms`,
      });
    }
    for (const outcome of [
      "busy",
      "configuration-changed",
      "proposal-changed",
      "refused",
    ] as const) {
      const message = termsApplyOutcomeMessage(outcome, false);
      expect(message.command).toBeUndefined();
      expect(message.message).not.toContain("command below");
      expect(termsApplyOutcomeMessage(outcome, true)).toEqual(message);
    }
  });

  test("names the apply on Windows as one PowerShell line for the installed alcove, reading the proposal's file", () => {
    for (const outcome of ["unavailable", "error"] as const) {
      const { message, command } = termsApplyOutcomeMessage(outcome, true);
      expect(message).toContain(
        "apply them from the command line with the command below. Then start " +
          'over and choose "Go back to editing".',
      );
      expect(command).toEqual({
        installedCommand: 'alcove terms apply "@alcove.proposed-terms"',
        powerShell: true,
      });
    }
  });
});
