import { describe, expect, test } from "vitest";

import {
  MANAGED_RECOVERY_INITIAL,
  managedConfirmationGranted,
  managedGateUnanswered,
  managedPageOnExpiredSecret,
  managedRecoveryReducer,
  managedReinviteFailureAt,
  managedReinviteInFlight,
  managedReinvitePlace,
  managedReinviteTermsRefusal,
  managedStandingConditionSettled,
  managedStandingConditionShown,
} from "@recurring/managedRunRecoveryModel";
import {
  MANAGED_RUN_SURFACE_INITIAL,
  managedRunSurfaceReducer,
} from "@recurring/managedRunSurfaceModel";
import {
  UnusableInvitationError,
  encodeUsableInvitation,
} from "@alcove/exchange-file/unusableInvitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { termsChangeTakenOnFailure } from "@recurring/managedRunLaunchModel";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type {
  ManagedRecoveryAction,
  ManagedRecoveryState,
} from "@recurring/managedRunRecoveryModel";
import type { ConnectionEndpoint } from "@alcove/exchange-file/invitation";
import type { ManagedReinvite } from "@psi/managed/managedReinvite";
import type { ManagedRunFailure } from "@recurring/managedRunLaunchModel";
import type { ManagedStandingConditionView } from "@recurring/managedStandingConditionModel";

const REINVITE: ManagedReinvite = {
  encoded: "encoded-invitation",
  deepLink: "https://example.org/accept#encoded-invitation",
  sharedSecret: "fresh-secret",
  tokenExpires: "2026-10-08T12:00:00.000Z",
  rotation: {
    sharedSecret: "fresh-secret",
    expires: null,
    signalingServer: { host: "signaling.example.org" },
  },
};

const REINVITE_FAILURE: ManagedRunFailure = {
  ...termsChangeTakenOnFailure(),
  kind: "storage",
  recovery: "reinvite",
};
const CONFIRM_FAILURE: ManagedRunFailure = {
  ...termsChangeTakenOnFailure(),
  kind: "unexplained",
  recovery: "confirm",
};
const RETRY_FAILURE: ManagedRunFailure = {
  ...termsChangeTakenOnFailure(),
  recovery: "retry",
};

const RAISED_AT = "2026-07-10T09:00:00.000Z";
const LATER_AT = "2026-07-12T09:00:00.000Z";

const STORAGE_VIEW: ManagedStandingConditionView = {
  since: RAISED_AT,
  tier: "storage",
  title: "A run could not save this exchange's new secret",
  message: "Re-invite your partner to reconnect.",
  clearance: "acknowledge",
};

function fold(
  actions: ReadonlyArray<ManagedRecoveryAction>,
  from: ManagedRecoveryState = MANAGED_RECOVERY_INITIAL,
): ManagedRecoveryState {
  return actions.reduce(managedRecoveryReducer, from);
}

const BAD_SERVERS: ConnectionEndpoint = {
  channel: "webrtc",
  host: "peers.example.org/x",
  path: "x",
  relay: { turn: ["turn:relay.example.org:0"] },
};

/** The library's refusal to make an invitation holding `connectionEndpoint`
 * and, where `badStep`, a transform step that cannot run, or one with a setting
 * Alcove ignores. */
async function mintRefusal(
  connectionEndpoint: ConnectionEndpoint,
  badStep: boolean | "ignored-setting",
): Promise<UnusableInvitationError> {
  const linkageTerms = structuredClone(getDefaultLinkageTerms("Agency A"));
  if (badStep) {
    // The default terms share an element between keys, so one is replaced.
    const [element, ...elements] = linkageTerms.linkageKeys[0].elements;
    linkageTerms.linkageKeys[0].elements = [
      {
        ...element,
        transform: [
          badStep === "ignored-setting"
            ? { function: "trim_whitespace", params: { fillChar: "x" } }
            : { function: "pad_left" },
        ],
      },
      ...elements,
    ];
  }
  try {
    await encodeUsableInvitation({
      version: "1",
      linkageTerms,
      sharedSecret: generateSharedSecret(),
      connectionEndpoint,
    });
  } catch (error) {
    if (error instanceof UnusableInvitationError) return error;
    throw error;
  }
  throw new Error("the invitation was made");
}

describe("the confirmation gate", () => {
  test("a grant applies to the failure it was given for and no later one", () => {
    const granted = fold([{ type: "confirmation-granted", runNumber: 2 }]);
    expect(
      managedConfirmationGranted(granted, {
        alert: CONFIRM_FAILURE,
        runNumber: 2,
      }),
    ).toBe(true);
    expect(
      managedConfirmationGranted(granted, {
        alert: CONFIRM_FAILURE,
        runNumber: 3,
      }),
    ).toBe(false);
    expect(managedConfirmationGranted(granted, undefined)).toBe(false);
  });

  test("a run start withdraws the grant", () => {
    const restarted = fold([
      { type: "confirmation-granted", runNumber: 1 },
      { type: "run-started" },
    ]);
    expect(restarted.confirmationGrantedFor).toBeUndefined();
  });
});

describe("the suspected-compromise answer", () => {
  const answered = fold([
    { type: "compromise-answered", answer: "writing", run: undefined },
    { type: "compromise-answered", answer: "written" },
  ]);

  test("follows its write", () => {
    expect(MANAGED_RECOVERY_INITIAL.compromiseAnswer).toBe("none");
    expect(answered.compromiseAnswer).toBe("written");
    expect(
      fold([{ type: "compromise-answered", answer: "failed" }], answered)
        .compromiseAnswer,
    ).toBe("failed");
  });

  test("is dropped by a run and by the partner's confirmation at either gate", () => {
    for (const action of [
      { type: "run-started" },
      { type: "confirmation-granted", runNumber: 1 },
      { type: "standing-cleared", since: RAISED_AT },
    ] satisfies ReadonlyArray<ManagedRecoveryAction>)
      expect(fold([action], answered).compromiseAnswer).toBe("none");
  });

  test("is dropped by taking the partner's invitation, and only a late failed write brings it back", () => {
    const writing = fold([
      { type: "compromise-answered", answer: "writing", run: undefined },
    ]);
    for (const held of [writing, answered]) {
      const taken = fold([{ type: "invitation-taken" }], held);
      expect(taken.compromiseAnswer).toBe("none");
      expect(
        fold([{ type: "compromise-answered", answer: "written" }], taken)
          .compromiseAnswer,
      ).toBe("none");
      expect(
        fold([{ type: "compromise-answered", answer: "failed" }], taken)
          .compromiseAnswer,
      ).toBe("failed");
    }
  });

  test("holds what became of the window's run until the answer is dropped", () => {
    const stopped = fold([
      { type: "compromise-answered", answer: "writing", run: "stopped" },
      { type: "compromise-answered", answer: "failed" },
    ]);
    expect(stopped.compromiseRun).toBe("stopped");
    // Answered again after the failed write, with the run gone.
    expect(
      fold(
        [{ type: "compromise-answered", answer: "writing", run: undefined }],
        stopped,
      ).compromiseRun,
    ).toBe("stopped");
    for (const action of [
      { type: "run-started" },
      { type: "confirmation-granted", runNumber: 1 },
      { type: "standing-cleared", since: RAISED_AT },
      { type: "invitation-taken" },
    ] satisfies ReadonlyArray<ManagedRecoveryAction>)
      expect(fold([action], stopped).compromiseRun).toBeUndefined();
  });

  test("stays beside an invitation created after it", () => {
    const composed = fold(
      [
        { type: "reinvite-started", site: "detail" },
        { type: "reinvite-composed", reinvite: REINVITE },
      ],
      answered,
    );
    expect(composed.reinvite.composed).toBe(REINVITE);
    expect(composed.compromiseAnswer).toBe("written");
  });
});

describe("clearing the standing condition", () => {
  test("is in flight until its write lands, then settles the section", () => {
    const clearing = fold([{ type: "standing-clear-started" }]);
    expect(clearing.standing.clear.kind).toBe("clearing");
    const cleared = fold(
      [{ type: "standing-cleared", since: RAISED_AT }],
      clearing,
    );
    expect(cleared.standing).toEqual({
      clearedSince: RAISED_AT,
      clear: { kind: "idle" },
    });
  });

  test("a failed clear settles nothing, and a retry drops the failure", () => {
    const failed = fold([
      { type: "standing-clear-started" },
      { type: "standing-clear-failed" },
    ]);
    expect(failed.standing).toEqual({
      clearedSince: undefined,
      clear: { kind: "failed" },
    });
    expect(
      fold([{ type: "standing-clear-started" }], failed).standing.clear.kind,
    ).toBe("clearing");
  });

  test("leaves the grant where it was", () => {
    const cleared = fold([
      { type: "confirmation-granted", runNumber: 1 },
      { type: "standing-clear-started" },
      { type: "standing-cleared", since: RAISED_AT },
    ]);
    expect(cleared.confirmationGrantedFor).toBe(1);
  });
});

describe("the re-invite mint", () => {
  test("is in flight from its start until an outcome arrives", () => {
    const started = fold([{ type: "reinvite-started", site: "recovery" }]);
    expect(managedReinviteInFlight(started)).toBe(true);
    for (const outcome of [
      { type: "reinvite-composed", reinvite: REINVITE },
      { type: "reinvite-held-by-run" },
      { type: "reinvite-failed", cause: "other" },
    ] satisfies ReadonlyArray<ManagedRecoveryAction>)
      expect(managedReinviteInFlight(fold([outcome], started))).toBe(false);
  });

  test("a composed invitation is kept until a run starts", () => {
    const composed = fold([
      { type: "reinvite-started", site: "detail" },
      { type: "reinvite-composed", reinvite: REINVITE },
    ]);
    expect(composed.reinvite.composed).toBe(REINVITE);
    expect(composed.reinvite.site).toBe("detail");
    expect(
      fold([{ type: "run-started" }], composed).reinvite.composed,
    ).toBeUndefined();
  });

  test("a failed mint alerts only at the site that asked for it", () => {
    const failed = fold([
      { type: "reinvite-started", site: "detail" },
      { type: "reinvite-failed", cause: "other" },
    ]);
    expect(managedReinviteFailureAt(failed, "detail")).toEqual({
      title: "Could not create a fresh invitation",
      message: "Nothing changed here; try again.",
    });
    expect(managedReinviteFailureAt(failed, "recovery")).toBeUndefined();
  });

  test("a mint refused over the saved server says where to change it", () => {
    const failed = fold([
      { type: "reinvite-started", site: "recovery" },
      { type: "reinvite-failed", cause: "saved-server-refused" },
    ]);
    expect(managedReinviteFailureAt(failed, "recovery")).toEqual({
      title: "Could not create a fresh invitation",
      message:
        "The coordination server address this exchange saved cannot be " +
        "used. Change the coordination server under Connection settings on " +
        "this exchange's page. Then try again.",
    });
  });

  test.each<{
    form: string;
    endpoint: ConnectionEndpoint;
    badStep: boolean | "ignored-setting";
    message: string;
  }>([
    {
      form: "servers alone",
      endpoint: BAD_SERVERS,
      badStep: false,
      message:
        "The invitation would hold settings no exchange can use: the " +
        "coordination server's address; the coordination server's path; the " +
        "address of a TURN server. Your partner's Alcove would refuse it. " +
        "Correct the server under Connection settings on this exchange's " +
        "page. Then try again.",
    },
    {
      form: "a transform step alone",
      endpoint: { channel: "webrtc", host: "peers.example.org" },
      badStep: true,
      message:
        "The invitation would hold a setting no exchange can use: a " +
        "transform step of its linkage keys that Alcove cannot run. Your " +
        "partner's Alcove would refuse it. Set up a new exchange.",
    },
    {
      form: "a step setting Alcove ignores",
      endpoint: { channel: "webrtc", host: "peers.example.org" },
      badStep: "ignored-setting",
      message:
        "The invitation would hold a setting no exchange can use: a setting " +
        "Alcove does not have (fill_char) in a transform step of linkage key " +
        "1. Your partner's Alcove would refuse it. Set up a new exchange.",
    },
    {
      form: "servers, and a transform step past those named",
      endpoint: BAD_SERVERS,
      badStep: true,
      message:
        "The invitation would hold settings no exchange can use: the " +
        "coordination server's address; the coordination server's path; the " +
        "address of a TURN server; and 1 more. Your partner's Alcove would " +
        "refuse it. Correct the server under Connection settings on this " +
        "exchange's page. To correct a transform step, set up a new exchange.",
    },
    {
      form: "a server's character",
      endpoint: { channel: "webrtc", host: "peers\u200b.example.org" },
      badStep: false,
      message:
        "The invitation cannot be used: the coordination server's address " +
        "holds a control, text-direction, or zero-width character. Your " +
        "partner's Alcove would refuse it. Correct the server under " +
        "Connection settings on this exchange's page. Then try again.",
    },
    {
      form: "an SFTP server, which Connection settings does not edit",
      endpoint: { channel: "sftp", host: "sftp://sftp.example.org" },
      badStep: false,
      message:
        "The invitation would hold a setting no exchange can use: the SFTP " +
        "server's address. Your partner's Alcove would refuse it. Set up a " +
        "new exchange.",
    },
  ])(
    "a mint refused for $form gives the remedy that corrects it",
    async ({ endpoint, badStep, message }) => {
      const { stated, kinds } = await mintRefusal(endpoint, badStep);
      const failed = fold([
        { type: "reinvite-started", site: "recovery" },
        { type: "reinvite-failed", cause: "unusable-setting", stated, kinds },
      ]);
      expect(managedReinviteFailureAt(failed, "recovery")).toEqual({
        title: "Could not create a fresh invitation",
        message,
      });
    },
  );

  test("a long refused sentence is shown whole", () => {
    const stated = `The invitation would hold settings: ${"s".repeat(600)}.`;
    const failed = fold([
      { type: "reinvite-started", site: "recovery" },
      {
        type: "reinvite-failed",
        cause: "unusable-setting",
        stated,
        kinds: ["transformStep"],
      },
    ]);
    expect(managedReinviteFailureAt(failed, "recovery")?.message).toBe(
      `${stated} Your partner's Alcove would refuse it. Set up a new exchange.`,
    );
  });

  test("a failed mint's alert goes at the next mint or run start", () => {
    const failed = fold([
      { type: "reinvite-started", site: "recovery" },
      { type: "reinvite-failed", cause: "saved-server-refused" },
    ]);
    expect(
      managedReinviteFailureAt(
        fold([{ type: "reinvite-started", site: "recovery" }], failed),
        "recovery",
      ),
    ).toBeUndefined();
    expect(
      managedReinviteFailureAt(
        fold([{ type: "run-started" }], failed),
        "recovery",
      ),
    ).toBeUndefined();
  });

  test("a mint whose secret was replaced under it says nothing was saved", () => {
    const failed = fold([
      { type: "reinvite-started", site: "detail" },
      { type: "reinvite-failed", cause: "secret-changed" },
    ]);
    expect(managedReinviteFailureAt(failed, "detail")).toEqual({
      title: "Could not create a fresh invitation",
      message:
        "This exchange's shared secret changed while the invitation was " +
        "being made, so nothing was saved and no invitation was made. Try " +
        "again.",
    });
  });

  test.each([
    {
      form: "the exchange can take a terms update",
      held: record(),
      remedy:
        "Apply a terms update from your partner that corrects this, or set " +
        "up a new exchange.",
    },
    {
      form: "the shared secret has expired",
      held: record({ expires: "2026-10-01T00:00:00.000Z" }),
      remedy: "Set up a new exchange.",
    },
    {
      form: "the terms name no identity",
      held: record({
        exchangeFile: {
          ...record().exchangeFile,
          linkageTerms: {
            ...record().exchangeFile.linkageTerms,
            identity: "",
          },
        },
      }),
      remedy: "Set up a new exchange.",
    },
  ])(
    "a mint refused over the saved terms says what to do where $form",
    ({ held, remedy }) => {
      const failed = fold([
        { type: "reinvite-started", site: "recovery" },
        {
          type: "reinvite-failed",
          ...managedReinviteTermsRefusal(
            held,
            ["legal agreement expired on 2000-01-01"],
            Date.parse("2026-10-08T00:00:00.000Z"),
          ),
        },
      ]);
      expect(managedReinviteFailureAt(failed, "recovery")).toEqual({
        title: "Could not create a fresh invitation",
        message:
          "Every exchange under these terms would be refused: legal " +
          `agreement expired on 2000-01-01. ${remedy}`,
      });
    },
  );

  test("a mint a run held goes back to idle with no failure", () => {
    const held = fold([
      { type: "reinvite-started", site: "recovery" },
      { type: "reinvite-held-by-run" },
    ]);
    expect(held.reinvite.request).toEqual({ kind: "idle" });
    expect(managedReinviteFailureAt(held, "recovery")).toBeUndefined();
  });

  test("a run start leaves a mint in flight running", () => {
    const started = fold([
      { type: "reinvite-started", site: "recovery" },
      { type: "run-started" },
    ]);
    expect(managedReinviteInFlight(started)).toBe(true);
  });
});

describe("the standing condition's section", () => {
  test("is hidden with no condition and nothing cleared", () => {
    expect(
      managedStandingConditionShown(
        MANAGED_RECOVERY_INITIAL,
        undefined,
        undefined,
      ),
    ).toBe(false);
  });

  test("shows a condition beside no failure or a failure on another tier", () => {
    expect(
      managedStandingConditionShown(
        MANAGED_RECOVERY_INITIAL,
        STORAGE_VIEW,
        undefined,
      ),
    ).toBe(true);
    expect(
      managedStandingConditionShown(
        MANAGED_RECOVERY_INITIAL,
        STORAGE_VIEW,
        CONFIRM_FAILURE,
      ),
    ).toBe(true);
  });

  test("steps aside for a live failure on the condition's own tier", () => {
    expect(
      managedStandingConditionShown(
        MANAGED_RECOVERY_INITIAL,
        STORAGE_VIEW,
        REINVITE_FAILURE,
      ),
    ).toBe(false);
  });

  test("keeps its place once cleared, even with the condition gone", () => {
    const cleared = fold([
      { type: "standing-clear-started" },
      { type: "standing-cleared", since: RAISED_AT },
    ]);
    expect(managedStandingConditionShown(cleared, undefined, undefined)).toBe(
      true,
    );
    expect(
      managedStandingConditionShown(cleared, STORAGE_VIEW, REINVITE_FAILURE),
    ).toBe(true);
  });

  test("shows a condition raised since the clearance as one not cleared", () => {
    const cleared = fold([
      { type: "standing-clear-started" },
      { type: "standing-cleared", since: RAISED_AT },
    ]);
    const raisedSince = { ...STORAGE_VIEW, since: LATER_AT };
    expect(managedStandingConditionSettled(cleared, undefined)).toBe(true);
    expect(managedStandingConditionSettled(cleared, STORAGE_VIEW)).toBe(true);
    expect(managedStandingConditionSettled(cleared, raisedSince)).toBe(false);
    expect(managedStandingConditionShown(cleared, raisedSince, undefined)).toBe(
      true,
    );
    expect(
      managedStandingConditionShown(cleared, raisedSince, REINVITE_FAILURE),
    ).toBe(false);
  });

  test("is replaced by a composed re-invite", () => {
    const composed = fold([
      { type: "standing-clear-started" },
      { type: "standing-cleared", since: RAISED_AT },
      { type: "reinvite-started", site: "recovery" },
      { type: "reinvite-composed", reinvite: REINVITE },
    ]);
    expect(
      managedStandingConditionShown(composed, STORAGE_VIEW, undefined),
    ).toBe(false);
  });
});

describe("a page opened on an expired secret", () => {
  const composed = fold([
    { type: "reinvite-started", site: "recovery" },
    { type: "reinvite-composed", reinvite: REINVITE },
  ]);

  test("stays one until a run or a fresh invitation is under way", () => {
    expect(
      managedPageOnExpiredSecret(MANAGED_RECOVERY_INITIAL, true, false),
    ).toBe(true);
    expect(
      managedPageOnExpiredSecret(MANAGED_RECOVERY_INITIAL, true, true),
    ).toBe(false);
    expect(managedPageOnExpiredSecret(composed, true, false)).toBe(false);
  });

  test("is not one whose secret expired after it was opened", () => {
    expect(
      managedPageOnExpiredSecret(MANAGED_RECOVERY_INITIAL, false, false),
    ).toBe(false);
  });
});

describe("the one place that offers a fresh invitation", () => {
  const EXPIRED_FAILURE: ManagedRunFailure = {
    ...REINVITE_FAILURE,
    kind: "expired",
  };
  const FAILURES = [
    undefined,
    EXPIRED_FAILURE,
    REINVITE_FAILURE,
    CONFIRM_FAILURE,
    RETRY_FAILURE,
  ];

  test("is none while the two-outcome question has no answer, whatever the failure", () => {
    for (const failure of FAILURES)
      for (const onExpiredSecret of [true, false])
        expect(
          managedReinvitePlace({
            onExpiredSecret,
            gateUnanswered: true,
            failure,
            confirmed: false,
          }),
        ).toBeUndefined();
  });

  test("is the expired secret's on a page opened on one, whatever the failure", () => {
    for (const failure of FAILURES)
      for (const confirmed of [true, false])
        expect(
          managedReinvitePlace({
            onExpiredSecret: true,
            gateUnanswered: false,
            failure,
            confirmed,
          }),
        ).toBe("expired-notice");
  });

  test.each([
    ["an expired secret", EXPIRED_FAILURE, false, "failure"],
    [
      "another failure a re-invite recovers",
      REINVITE_FAILURE,
      false,
      "failure",
    ],
    ["a failure the partner confirmed", CONFIRM_FAILURE, true, "failure"],
    ["a suspected compromise", CONFIRM_FAILURE, false, "standing"],
    ["a failure a run recovers", RETRY_FAILURE, false, "standing"],
    ["no failure", undefined, false, "standing"],
  ] as const)("elsewhere, with %s", (_state, failure, confirmed, place) => {
    expect(
      managedReinvitePlace({
        onExpiredSecret: false,
        gateUnanswered: false,
        failure,
        confirmed,
      }),
    ).toBe(place);
  });
});

describe("the two-outcome question", () => {
  const UNEXPLAINED_VIEW: ManagedStandingConditionView = {
    ...STORAGE_VIEW,
    tier: "unexplained",
    clearance: "confirmation",
  };
  const suspected = (...answers: ReadonlyArray<"written" | "failed">) =>
    fold([
      { type: "compromise-answered", answer: "writing", run: undefined },
      ...answers.map(
        (answer) => ({ type: "compromise-answered", answer }) as const,
      ),
    ]);

  test.each([
    ["the standing condition", UNEXPLAINED_VIEW, undefined],
    ["the live failure", undefined, CONFIRM_FAILURE],
    [
      "the live failure on the condition's tier",
      UNEXPLAINED_VIEW,
      CONFIRM_FAILURE,
    ],
    ["the condition beside another failure", UNEXPLAINED_VIEW, RETRY_FAILURE],
  ])("stands at %s until an answer is given", (_site, view, failure) => {
    const unanswered = (state: ManagedRecoveryState) =>
      managedGateUnanswered(state, view, failure, false);
    expect(unanswered(MANAGED_RECOVERY_INITIAL)).toBe(true);
    expect(unanswered(suspected())).toBe(false);
    expect(unanswered(suspected("written"))).toBe(false);
    expect(unanswered(suspected("failed"))).toBe(false);
  });

  test("is answered by the partner's confirmation, once that is stored", () => {
    expect(
      managedGateUnanswered(
        MANAGED_RECOVERY_INITIAL,
        UNEXPLAINED_VIEW,
        CONFIRM_FAILURE,
        true,
      ),
    ).toBe(false);
    const clearing: ManagedRecoveryAction = { type: "standing-clear-started" };
    for (const [end, unanswered] of [
      [{ type: "standing-clear-failed" }, true],
      [{ type: "standing-cleared", since: RAISED_AT }, false],
    ] as const)
      expect(
        managedGateUnanswered(
          fold([clearing, end]),
          UNEXPLAINED_VIEW,
          undefined,
          false,
        ),
      ).toBe(unanswered);
  });

  test("is asked of a condition raised after the one the partner confirmed, whatever the failure", () => {
    const cleared = fold([
      { type: "standing-clear-started" },
      { type: "standing-cleared", since: RAISED_AT },
      { type: "run-started" },
    ]);
    const raisedSince = { ...UNEXPLAINED_VIEW, since: LATER_AT };
    for (const failure of [
      undefined,
      RETRY_FAILURE,
      REINVITE_FAILURE,
      CONFIRM_FAILURE,
    ])
      expect(managedGateUnanswered(cleared, raisedSince, failure, false)).toBe(
        true,
      );
    expect(
      managedGateUnanswered(cleared, undefined, RETRY_FAILURE, false),
    ).toBe(false);
  });

  test("is asked of a later condition also after a suspected compromise was answered", () => {
    const cleared = fold([
      { type: "compromise-answered", answer: "writing", run: undefined },
      { type: "compromise-answered", answer: "written" },
      { type: "standing-clear-started" },
      { type: "standing-cleared", since: RAISED_AT },
    ]);
    expect(cleared.compromiseAnswer).toBe("none");
    expect(
      managedGateUnanswered(
        cleared,
        { ...UNEXPLAINED_VIEW, since: LATER_AT },
        undefined,
        false,
      ),
    ).toBe(true);
  });

  test("is not asked where nothing is unexplained", () => {
    for (const view of [undefined, STORAGE_VIEW])
      for (const failure of [undefined, REINVITE_FAILURE, RETRY_FAILURE])
        expect(
          managedGateUnanswered(MANAGED_RECOVERY_INITIAL, view, failure, false),
        ).toBe(false);
  });
});

describe("a confirmation through the composed surface reducer", () => {
  test("does not carry from run 1's failure to run 2's", () => {
    const failAt = (runNumber: number) => ({
      alert: CONFIRM_FAILURE,
      runNumber,
    });
    let state = managedRunSurfaceReducer(MANAGED_RUN_SURFACE_INITIAL, {
      type: "run-started",
    });
    state = managedRunSurfaceReducer(state, {
      type: "confirmation-granted",
      runNumber: 1,
    });
    expect(managedConfirmationGranted(state.recovery, failAt(1))).toBe(true);

    state = managedRunSurfaceReducer(state, { type: "run-started" });
    expect(managedConfirmationGranted(state.recovery, failAt(2))).toBe(false);
  });
});
