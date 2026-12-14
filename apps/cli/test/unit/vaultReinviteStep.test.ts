// A run whose key is in Vault names the Vault step wherever a key-file run
// would say to create a key file with `alcove invite`, which that run never
// reads.

import { describe, expect, test } from "vitest";

import {
  failureCauseSentence,
  markFailureCause,
  NEW_INVITATION_REMEDY,
} from "@alcove/core";
import { REPRESENTATIVE_FAILURE_CAUSES } from "@alcove/core/testing";

import {
  failureRemedy,
  keyFileStateStep,
  keyFileWriteFailure,
  markKeyStoreKind,
  remedyForCause,
  type KeyFileWriteFailureKind,
} from "../../src/failureRemedy";
import {
  invitationKeyRefusalError,
  rotationInFlightNotice,
} from "../../src/keyFile";
import type { KeyStore } from "../../src/keyStore";
import { newInvitationRemedy } from "../../src/keyStoreWords";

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

function expectsVaultStep(text: string, step: string): void {
  expect(text).toContain(step);
  expect(text).not.toContain("alcove invite");
  expect(text).not.toMatch(/delete/i);
}

describe("the new-invitation step", () => {
  test("a Vault run's names the step for what it knows of the secret, and the key file's stays as core states it", () => {
    expect(newInvitationRemedy("vault", "holds-key")).toBe(HOLDS_KEY_STEP);
    expect(newInvitationRemedy("vault", "empty")).toBe(EMPTY_STEP);
    expect(newInvitationRemedy("vault", "unknown")).toBe(EITHER_STEP);
    expect(newInvitationRemedy("vault")).toBe(EITHER_STEP);
    expect(newInvitationRemedy("file", "empty")).toBe(NEW_INVITATION_REMEDY);
    expect(newInvitationRemedy()).toBe(NEW_INVITATION_REMEDY);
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
      failureRemedy(markKeyStoreKind(unusableError(), "vault")) ?? "",
      EITHER_STEP,
    );
    expect(failureRemedy(markKeyStoreKind(unusableError(), "file"))).toBe(
      NEW_INVITATION_REMEDY,
    );
    expect(failureRemedy(unusableError())).toBe(NEW_INVITATION_REMEDY);
  });

  test("an authentication failure with the secret unchanged names accept, since the run read its key from the secret", () => {
    const step = keyFileStateStep(
      { standing: "unchanged", onlineSetup: false, keyStoreKind: "vault" },
      { kind: "failed", errorStatesItsStep: false, authenticationFailed: true },
    );
    expectsVaultStep(step ?? "", HOLDS_KEY_STEP);
    expect(step).toContain("a retry with this Vault secret fails the same way");
  });

  test("an online setup's authentication failure names exchange --invitation, since it saved no key", () => {
    const step = keyFileStateStep(
      { standing: "unchanged", onlineSetup: true, keyStoreKind: "vault" },
      { kind: "failed", errorStatesItsStep: false, authenticationFailed: true },
    );
    expectsVaultStep(step ?? "", EMPTY_STEP);
  });

  test("an online setup that ended before it saved a key names exchange --invitation", () => {
    const step = keyFileStateStep(
      {
        standing: "partner-may-lead",
        onlineSetup: true,
        keyStoreKind: "vault",
      },
      { kind: "failed", errorStatesItsStep: false },
    );
    expectsVaultStep(step ?? "", EMPTY_STEP);
  });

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
