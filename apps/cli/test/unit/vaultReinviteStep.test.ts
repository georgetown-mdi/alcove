// A run whose key is in Vault names the Vault step wherever a key-file run
// would say to create a key file with `alcove invite`, which that run never
// reads. An online setup that left no configuration names `alcove invite` and
// `alcove accept` with its Vault flags, which write one.

import { describe, expect, test } from "vitest";

import { NEW_INVITATION_REMEDY } from "@alcove/session/auth";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { REPRESENTATIVE_FAILURE_CAUSES } from "@alcove/failure-causes/testing/failureCauseSamples";

import {
  failureRemedy,
  keyFileStateStep,
  keyFileWriteFailure,
  markRemedyContext,
  remedyForCause,
  type KeyFileWriteFailureKind,
} from "../../src/failureRemedy";
import {
  invitationKeyRefusalError,
  rotationInFlightNotice,
} from "../../src/keyFile";
import type { KeyStore } from "../../src/keyStore";
import { newInvitationRemedy, newSetupRemedy } from "../../src/keyStoreWords";

const VAULT_LOCATION =
  "the Vault secret secret/alcove/agency-b at https://vault.example.org:8200";
const vaultStore = { kind: "vault", location: VAULT_LOCATION } as KeyStore;
const fileStore = { kind: "file", location: "/k/.alcove.key" } as KeyStore;

// The step by what the run knows of the secret: a held key is replaced by
// `alcove accept`, an empty secret gets its key through `alcove exchange
// --invitation` (an offline accept writes a key file there), and a run that
// cannot tell states both.
const HOLDS_KEY_STEP =
  "Run 'alcove accept INVITATION' with a new invitation from your partner, " +
  "which replaces the key in the secret.";
const EMPTY_STEP =
  "Run 'alcove exchange --invitation INVITATION' with a new invitation from " +
  "your partner, which writes the key to the secret.";
const EITHER_STEP =
  "Run 'alcove accept INVITATION' with a new invitation from your partner if " +
  "the secret holds a key, which replaces it, or 'alcove exchange " +
  "--invitation INVITATION' with that invitation if the secret holds none, " +
  "which writes the key to it.";
const NO_CONFIGURATION_STEP =
  "Ask your partner for a new invitation and accept it with 'alcove accept' " +
  "and the same Vault flags as this run, or create one with 'alcove invite' " +
  "and those flags and have your partner accept it.";

function expectsVaultStep(text: string, step: string): void {
  expect(text).toContain(step);
  expect(text).not.toContain("alcove invite");
  expect(text).not.toMatch(/delete/i);
}

describe("the new-invitation step", () => {
  test("a Vault run's names the step for what it knows of the secret, and the key file's stays as the library states it", () => {
    expect(newInvitationRemedy("vault", "holds-key")).toBe(HOLDS_KEY_STEP);
    expect(newInvitationRemedy("vault", "empty")).toBe(EMPTY_STEP);
    expect(newInvitationRemedy("vault", "unknown")).toBe(EITHER_STEP);
    expect(newInvitationRemedy("vault")).toBe(EITHER_STEP);
    expect(newInvitationRemedy("file", "empty")).toBe(NEW_INVITATION_REMEDY);
    expect(newInvitationRemedy()).toBe(NEW_INVITATION_REMEDY);
  });

  test("with no configuration on disk, a Vault run's names the setup commands with its flags, and the key file's stays as the library states it", () => {
    expect(newSetupRemedy("vault")).toBe(NO_CONFIGURATION_STEP);
    expect(newSetupRemedy("file")).toBe(NEW_INVITATION_REMEDY);
  });
});

describe("a Vault run's remedies", () => {
  const unusable = REPRESENTATIVE_FAILURE_CAUSES["shared-secret-unusable"];
  const unusableError = (): Error =>
    markFailureCause(new Error(failureCauseSentence(unusable)), unusable);

  test("the shared-secret-unusable remedy, which cannot tell whether the secret holds a key, names both steps", () => {
    const remedy = remedyForCause(unusable, {
      arrivalWait: "exchange",
      keyStoreKind: "vault",
    });
    expect(remedy).toBe(EITHER_STEP);
    expectsVaultStep(remedy ?? "", EITHER_STEP);
  });

  test("the command boundary's remedy follows the store the run marked", () => {
    expectsVaultStep(
      failureRemedy(
        markRemedyContext(unusableError(), { keyStoreKind: "vault" }),
      ) ?? "",
      EITHER_STEP,
    );
    expect(
      failureRemedy(
        markRemedyContext(unusableError(), { keyStoreKind: "file" }),
      ),
    ).toBe(NEW_INVITATION_REMEDY);
    expect(failureRemedy(unusableError())).toBe(NEW_INVITATION_REMEDY);
  });

  test("the shared-secret-unusable remedy of an online setup with no configuration names the setup commands, not alcove exchange", () => {
    const remedy =
      failureRemedy(
        markRemedyContext(unusableError(), {
          keyStoreKind: "vault",
          noConfiguration: true,
        }),
      ) ?? "";
    expect(remedy).toBe(NO_CONFIGURATION_STEP);
    expect(remedy).not.toContain("alcove exchange");
    expect(
      failureRemedy(
        markRemedyContext(unusableError(), {
          keyStoreKind: "file",
          noConfiguration: true,
        }),
      ),
    ).toBe(NEW_INVITATION_REMEDY);
  });

  test("a secret found expired in Vault holds a key, so its step names accept alone", () => {
    const remedy =
      failureRemedy(
        markRemedyContext(unusableError(), {
          keyStoreKind: "vault",
          expiredInStore: true,
        }),
      ) ?? "";
    expect(remedy).toBe(
      "Both parties must re-invite to establish a new shared secret: " +
        `r${HOLDS_KEY_STEP.slice(1)}`,
    );
    expectsVaultStep(remedy, remedy);
  });

  test("the shared-secret-unusable remedy of an online setup that kept its configuration is the one without a setup", () => {
    expect(
      failureRemedy(
        markRemedyContext(unusableError(), {
          keyStoreKind: "vault",
          noConfiguration: false,
        }),
      ),
    ).toBe(EITHER_STEP);
  });

  test("an authentication failure with the secret unchanged names accept, since the run read its key from the secret", () => {
    const step = keyFileStateStep(
      { standing: "unchanged", keyStoreKind: "vault" },
      { kind: "failed", errorStatesItsStep: false, authenticationFailed: true },
    );
    expectsVaultStep(step ?? "", HOLDS_KEY_STEP);
    expect(step).toContain("a retry with this Vault secret fails the same way");
  });

  test("an online setup's authentication failure from a kept configuration names exchange --invitation, since it saved no key", () => {
    const step = keyFileStateStep(
      {
        standing: "unchanged",
        onlineSetup: { state: "key-not-saved", kept: true, accepting: true },
        keyStoreKind: "vault",
      },
      { kind: "failed", errorStatesItsStep: false, authenticationFailed: true },
    );
    expectsVaultStep(step ?? "", EMPTY_STEP);
  });

  test("an online setup from a kept configuration that ended before it saved a key names exchange --invitation", () => {
    const step = keyFileStateStep(
      {
        standing: "partner-may-lead",
        onlineSetup: { state: "key-not-saved", kept: true, accepting: true },
        keyStoreKind: "vault",
      },
      { kind: "failed", errorStatesItsStep: false },
    );
    expectsVaultStep(step ?? "", EMPTY_STEP);
  });

  // With the Vault flags on a new exchange there is no configuration on disk,
  // so the step is a setup command, which writes one, not `alcove exchange`.
  test.each([
    ["an authentication failure", "unchanged", true],
    ["a run that ended before it saved a key", "partner-may-lead", false],
  ] as const)(
    "an online setup with no configuration names the setup command again on %s",
    (_name, standing, authenticationFailed) => {
      const step =
        keyFileStateStep(
          {
            standing,
            onlineSetup: {
              state: "key-not-saved",
              kept: false,
              accepting: true,
            },
            keyStoreKind: "vault",
          },
          { kind: "failed", errorStatesItsStep: false, authenticationFailed },
        ) ?? "";
      expect(step).toContain(NO_CONFIGURATION_STEP);
      expect(step).not.toContain("alcove exchange");
    },
  );

  test.each<[KeyFileWriteFailureKind, string]>([
    ["responder-store-no-heal", EITHER_STEP],
    ["partner-store", HOLDS_KEY_STEP],
    ["partner-store-no-heal", HOLDS_KEY_STEP],
  ])(
    "the %s write failure names the step for what it knows of the secret",
    (kind, step) => {
      expectsVaultStep(keyFileWriteFailure(kind, vaultStore).message, step);
      expect(keyFileWriteFailure(kind, fileStore).message).toContain(
        NEW_INVITATION_REMEDY,
      );
    },
  );

  test("the responder-store-no-heal write failure of an online setup with no configuration names the setup commands, not alcove exchange", () => {
    const message = keyFileWriteFailure(
      "responder-store-no-heal",
      vaultStore,
      undefined,
      { kept: false },
    ).message;
    expect(message).toContain(NO_CONFIGURATION_STEP);
    expect(message).not.toContain("alcove exchange");
    expect(
      keyFileWriteFailure("responder-store-no-heal", vaultStore, undefined, {
        kept: true,
      }).message,
    ).toContain(EITHER_STEP);
    expect(
      keyFileWriteFailure("responder-store-no-heal", fileStore, undefined, {
        kept: false,
      }).message,
    ).toContain(NEW_INVITATION_REMEDY);
  });

  test("an earlier run's rotation marker names no invite step for either store", () => {
    for (const store of [vaultStore, fileStore])
      expect(
        rotationInFlightNotice(store, "2026-01-02T00:00:00.000Z"),
      ).not.toContain("alcove invite");
  });

  test.each(["different-invitation", "no-invitation-record"] as const)(
    "the %s refusal of --invitation names alcove accept, which replaces the key in the secret",
    (reason) => {
      const message = invitationKeyRefusalError(vaultStore, reason).message;
      expect(message).not.toContain("alcove invite");
      expect(message).not.toContain("delete the secret");
      expect(message).toContain(
        "To replace that key with this invitation's, run 'alcove accept' " +
          "with this invitation.",
      );
      expect(message).toContain(
        "To run with the key it holds, drop --invitation.",
      );
    },
  );
});
