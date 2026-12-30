// Each run-ending path of the CLI states its step through the remedy module:
// the command boundary and the terminal event for a catalog cause, the failure
// site and the signal handler for what the run left its key file holding, and
// the failure site for the lines it logs beside a failure.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { statesItsOwnNextStep } from "@alcove/errors/errors";
import {
  failureCauseError,
  failureCauseFromUntrusted,
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
  type FailureCause,
} from "@alcove/failure-causes/failureCause";
import { REPRESENTATIVE_FAILURE_CAUSES } from "@alcove/failure-causes/testing/failureCauseSamples";

import { buildErrorEvent } from "../../src/eventStream";
import {
  bothSweptStep,
  keyFileNotSavedRemedy,
  keyFileSavedConfigNotWrittenRemedy,
  keyFileStateStep,
  keyFileWriteFailure,
  metYoungestOfSeveralStep,
  missingReceiptWarning,
  remedyForCause,
  type RotationStanding,
  type RunEnding,
  type SignedRunFacts,
} from "../../src/failureRemedy";
import { fileKeyStore } from "../../src/keyStore";
import { previousSecretKeptWarning } from "../../src/protocol";
import { renderFailureForOperator } from "../../src/util/exit";
import {
  CATALOG_STEP_PARTS,
  LOADED_KEY_FILE_PROBLEMS,
  withKeyFileProblem,
} from "../keyFileFaults";

const causeError = (cause: FailureCause): Error =>
  markFailureCause(new Error(failureCauseSentence(cause)), cause);

describe("a representative cause of each kind", () => {
  test.each(Object.values(REPRESENTATIVE_FAILURE_CAUSES))(
    "$kind states the catalog's sentence, then the CLI's remedy where it has one, at the command boundary and on the terminal event",
    (cause) => {
      const remedy = remedyForCause(cause);
      const expected =
        remedy === undefined
          ? failureCauseSentence(cause)
          : `${failureCauseSentence(cause)}\n${remedy}`;
      expect(renderFailureForOperator(causeError(cause))).toBe(expected);
      const event = buildErrorEvent(causeError(cause), "run");
      expect(event.message).toBe(expected);
      expect(event.nextStep).toBe(remedy);
      expect(event.recoveryHint).toBe(remedy === undefined ? undefined : true);
      // The cause as a supervisor reads it off the stream.
      expect(
        failureCauseFromUntrusted(JSON.parse(JSON.stringify(event.cause))),
      ).toEqual(cause);
    },
  );
});

const FAILED: RunEnding = { kind: "failed", errorStatesItsStep: false };
const FAILED_STEP_STATED: RunEnding = {
  kind: "failed",
  errorStatesItsStep: true,
};
const INTERRUPTED: RunEnding = { kind: "interrupted" };

const step = (
  standing: RotationStanding,
  ending: RunEnding,
  onlineSetup?: { kept: boolean },
): string | undefined =>
  keyFileStateStep(
    {
      standing,
      onlineSetup: onlineSetup && {
        state: "key-not-saved",
        accepting: true,
        ...onlineSetup,
      },
      keyStoreKind: "file",
    },
    ending,
  );

describe("the key-file state step", () => {
  test("an interrupt states the failure site's wording for each standing", () => {
    expect(step("partner-may-lag", INTERRUPTED)).toBe(
      "The shared secret was already rotated and saved before the exchange " +
        "was interrupted. Retry the exchange with the same key file; if " +
        "authentication fails on retry, ask your partner for a new invitation.",
    );
    expect(step("both-stored", INTERRUPTED)).toBe(
      "The shared secret was already rotated and saved before the exchange " +
        "was interrupted. Your partner saved it too, so retry the exchange " +
        "with the same key file.",
    );
    expect(step("partner-may-lead", INTERRUPTED)).toBe(
      "This side had not saved the next shared secret when the exchange was " +
        "interrupted, and your partner may already have saved it. Retry the " +
        "exchange with the existing key file; if authentication fails on " +
        "retry, ask your partner for a new invitation.",
    );
    expect(step("unchanged", INTERRUPTED)).toBeUndefined();
  });

  test.each(["partner-may-lead", "partner-may-lag", "both-stored"] as const)(
    "%s reads the same on a failure and an interrupt but for when it happened",
    (standing) => {
      const failed = step(standing, FAILED)!;
      expect(failed).toContain("this error");
      expect(step(standing, INTERRUPTED)).toBe(
        failed
          .replace("this error occurred", "the exchange was interrupted")
          .replace("this error", "the exchange was interrupted"),
      );
    },
  );

  test("a failure that states its own step gets the secret's state without a retry", () => {
    expect(step("partner-may-lead", FAILED_STEP_STATED)).toBe(
      "This side had not saved the next shared secret when this error " +
        "occurred, and your partner may already have saved it, so the next " +
        "run may need a new invitation from your partner.",
    );
    expect(step("partner-may-lag", FAILED_STEP_STATED)).toBeUndefined();
    expect(step("both-stored", FAILED_STEP_STATED)).toBeUndefined();
  });

  test("an authentication failure on a run that rotated nobody names a new invitation", () => {
    const line = step("unchanged", {
      ...FAILED_STEP_STATED,
      authenticationFailed: true,
    });
    expect(line).toMatch(
      /^Authentication failed, and a retry with this key file fails the same way\. /,
    );
    expect(line).toContain("new invitation");
    expect(line).not.toContain("host key");
    expect(step("unchanged", FAILED)).toBeUndefined();
  });

  test("an authentication failure names its cause first where it is known", () => {
    const verification = failureCauseSentence({ kind: "partner-not-verified" });
    const line = step("unchanged", {
      ...FAILED_STEP_STATED,
      authenticationFailed: true,
      partnerNotVerified: true,
    })!;
    expect(line.startsWith(`${verification} A retry with this key file `)).toBe(
      true,
    );
  });

  test("a refused host key never names a new invitation", () => {
    const refused = { ...FAILED_STEP_STATED, hostKeyRefused: true };
    for (const standing of [
      "unchanged",
      "partner-may-lag",
      "both-stored",
    ] as const)
      expect(step(standing, refused)).toBeUndefined();
    expect(step("partner-may-lead", refused)).toBe(
      "This side had not saved the next shared secret when this error " +
        "occurred, and your partner may already have saved it. Once the " +
        "server's administrator has confirmed its host key, run the exchange " +
        "again with the existing key file.",
    );
  });

  test("an online setup behind its partner states the unsaved key file on either ending", () => {
    for (const kept of [true, false]) {
      expect(step("partner-may-lead", INTERRUPTED, { kept })).toBe(
        keyFileNotSavedRemedy(INTERRUPTED),
      );
      expect(step("partner-may-lead", FAILED_STEP_STATED, { kept })).toBe(
        keyFileNotSavedRemedy(FAILED_STEP_STATED),
      );
    }
  });

  test("a key file saved before its configuration takes the place of the rotation line", () => {
    const setup = {
      keyPath: "/k/.alcove.key",
      configPath: "/k/alcove.yaml",
      state: "configuration-not-written",
      writeFailed: false,
    } as const;
    expect(
      keyFileStateStep(
        {
          standing: "partner-may-lag",
          onlineSetup: setup,
          keyStoreKind: "file",
        },
        INTERRUPTED,
      ),
    ).toBe(keyFileSavedConfigNotWrittenRemedy(setup, INTERRUPTED));
  });
});

describe("a key-file write failure", () => {
  test("states what happened, the path and the write's failure, then its step, and marks the step", () => {
    const err = keyFileWriteFailure(
      "first-store",
      fileKeyStore("/k/.alcove.key"),
      "EACCES: permission denied",
    );
    expect(err.message).toBe(
      "authentication succeeded, but the next shared secret could not be " +
        "saved to /k/.alcove.key: EACCES: permission denied Your partner did " +
        "not save it. Fix the key file's location or permissions, then run " +
        "the same command again; if authentication fails on that run, ask " +
        "your partner for a new invitation.",
    );
    expect(statesItsOwnNextStep(err)).toBe(true);
    expect(renderFailureForOperator(err)).toBe(err.message);
  });

  test.each(LOADED_KEY_FILE_PROBLEMS)(
    "a %s key file is stated with the one step for it, before a run and after one",
    async (problem) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-key-fault-"));
      const keyPath = path.join(dir, ".alcove.key");
      const repair = {
        malformed:
          "repair the key file (do not put an older copy in its place)",
        newer: "run the newer version of Alcove that wrote the key file",
        unreadable:
          "give the user this process runs as permission to read the key file",
        "not-a-file":
          "put this exchange's key file back in its place (not an older copy)",
      }[problem];
      const newSecret =
        "make a new shared secret with your partner: one of you runs alcove " +
        "invite, and the other runs alcove accept with that invitation.";
      const lost = {
        malformed: ` If you cannot, move it aside and ${newSecret}`,
        newer: "",
        unreadable: "",
        "not-a-file":
          " If you cannot, move what is at the key file's path aside and " +
          newSecret,
      }[problem];
      try {
        await withKeyFileProblem(problem, keyPath, async () => {
          const store = fileKeyStore(keyPath);
          const failure = await store
            .markRotationInFlight("A".repeat(43), 0)
            .catch((err: unknown) => err);
          const err = keyFileWriteFailure("rotation-mark", store, failure);
          const shown = renderFailureForOperator(err);
          expect(shown).toContain(`; ${repair} and run the exchange again.`);
          expect(shown).not.toContain("location or permissions");
          for (const part of CATALOG_STEP_PARTS)
            expect(shown).not.toContain(part);
          expect(failureCauseOf(err)).toMatchObject({
            kind: "key-file-unusable",
            problem,
          });
          expect(previousSecretKeptWarning("file", failure)).toBe(
            "This run finished, but could not remove the previous shared " +
              "secret from the key file, which it could not read. Before the " +
              `next run, ${repair}.${lost}`,
          );
        });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  test("a failure with no write of its own runs the step on from the path", () => {
    const err = keyFileWriteFailure(
      "partner-store",
      fileKeyStore("/k/.alcove.key"),
    );
    expect(err.message).toMatch(
      /^Your partner could not save the new shared secret, so the exchange stopped\. This side had already saved it to \/k\/\.alcove\.key, and kept the secret this run used/,
    );
  });

  test("escapes the key file path where the failure is shown", () => {
    const shown = renderFailureForOperator(
      keyFileWriteFailure(
        "first-store",
        fileKeyStore("/k/\x1b[31m.alcove.key"),
        "EIO",
      ),
    );
    expect(shown).not.toContain("\x1b");
    expect(shown).toContain(
      "/k/<1b>[31m.alcove.key: EIO Your partner did not save it.",
    );
  });
});

describe("the both-swept line", () => {
  test("a peer-wait timeout after a delete-mode sweep states the likely cause and the step", () => {
    expect(
      bothSweptStep({ deleteModeSweep: true, peerWaitTimedOut: true }),
    ).toBe(
      "Both sides appear to have cleared the folder at the same time, " +
        "removing each other's files. The folder should be empty now. Run " +
        "the exchange again on both sides, without --sweep-exchange-files.",
    );
  });

  test("states nothing without both facts", () => {
    expect(
      bothSweptStep({ deleteModeSweep: false, peerWaitTimedOut: true }),
    ).toBeUndefined();
    expect(
      bothSweptStep({ deleteModeSweep: true, peerWaitTimedOut: false }),
    ).toBeUndefined();
  });
});

describe("the line naming the youngest partner file a run met", () => {
  const MET = { name: "\x1b[31mp-hello-2.json", count: 3 };

  test("names the file, escaped", () => {
    expect(
      metYoungestOfSeveralStep(
        MET,
        failureCauseError({ kind: "partner-not-verified" }),
      ),
    ).toBe(
      "This run met the youngest of 3 unanswered partner files. It may not " +
        "be your partner's. Ask them to stop their run. Delete all files " +
        "ending in -hello-<number>.json in your folder or folders, if no " +
        "other exchange uses them. Ask them to start again, then accept " +
        "again, with any new invitation. " +
        "The file: \\x1b[31mp-hello-2.json",
    );
  });

  test("states nothing where the run picked none, or ended on anything else", () => {
    const notVerified = failureCauseError({ kind: "partner-not-verified" });
    expect(metYoungestOfSeveralStep(undefined, notVerified)).toBeUndefined();
    expect(metYoungestOfSeveralStep(MET, new Error("x"))).toBeUndefined();
    expect(
      metYoungestOfSeveralStep(
        MET,
        failureCauseError({ kind: "partner-stopped-at-matching" }),
      ),
    ).toBeUndefined();
  });

  test("leaves a peer timeout over a shared name its own step", () => {
    const noShow = {
      kind: "partner-never-arrived",
      channel: "sftp",
      waitedMs: 1000,
    } as const;
    expect(
      metYoungestOfSeveralStep(
        MET,
        failureCauseError({ ...noShow, sharedName: true }),
      ),
    ).toBeUndefined();
    expect(metYoungestOfSeveralStep(MET, failureCauseError(noShow))).toContain(
      "This run met the youngest of 3 unanswered partner files.",
    );
  });
});

describe("the missing-receipt warning", () => {
  const DROPPED: SignedRunFacts = {
    receiptConfigured: true,
    exchangeComplete: false,
    receiptRefused: false,
    localConfigRefused: false,
    fileSyncAtDefault: false,
  };

  test("a signed run that failed before the swap completed names the transport and the inactivity limit", () => {
    expect(missingReceiptWarning(DROPPED)).toBe(
      "A signed receipt was configured for this exchange, but no receipt " +
        "reached this side before the exchange ended and the receipt swap " +
        "did not complete. A partner that presents no signing certificate " +
        "is refused earlier, at the authenticated setup step, so check the " +
        "transport and the peer's own logs rather than the partner's " +
        "signing configuration. If the peer was still working when the " +
        "exchange ended, run again with a longer --inactivity-timeout, or " +
        "raise inactivity_timeout_ms under connection.options in the " +
        "configuration.",
    );
  });

  test("on a file-sync run at the default it says a set value replaces the longer wait", () => {
    expect(
      missingReceiptWarning({ ...DROPPED, fileSyncAtDefault: true }),
    ).toContain(
      "raise inactivity_timeout_ms under connection.options in the " +
        "configuration; a value set either way also replaces the longer wait " +
        "during matching, so set it at least that long.",
    );
  });

  test.each([
    { receiptConfigured: false },
    { exchangeComplete: true },
    { receiptRefused: true },
    { localConfigRefused: true },
  ])("states nothing for %o", (fact) => {
    expect(missingReceiptWarning({ ...DROPPED, ...fact })).toBeUndefined();
  });
});
