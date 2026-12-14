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
  alreadyProvisionedError,
  rotationInFlightNotice,
} from "../../src/keyFile";
import type { KeyStore } from "../../src/keyStore";
import { newInvitationRemedy } from "../../src/keyStoreWords";

const VAULT_LOCATION =
  "the Vault secret secret/alcove/agency-b at https://vault.example.org:8200";
const vaultStore = { kind: "vault", location: VAULT_LOCATION } as KeyStore;
const fileStore = { kind: "file", location: "/k/.alcove.key" } as KeyStore;

const VAULT_STEP =
  "Run 'alcove accept INVITATION' with a new invitation from your partner, " +
  "which replaces the key in the secret.";

function expectsVaultStep(text: string): void {
  expect(text).toContain(VAULT_STEP);
  expect(text).not.toContain("alcove invite");
  expect(text).not.toMatch(/delete/i);
}

describe("the new-invitation step", () => {
  test("a Vault run's names the Vault step, and the key file's stays as core states it", () => {
    expect(newInvitationRemedy("vault")).toBe(VAULT_STEP);
    expect(newInvitationRemedy("file")).toBe(NEW_INVITATION_REMEDY);
    expect(newInvitationRemedy()).toBe(NEW_INVITATION_REMEDY);
  });
});

describe("a Vault run's remedies", () => {
  const unusable = REPRESENTATIVE_FAILURE_CAUSES["shared-secret-unusable"];
  const unusableError = (): Error =>
    markFailureCause(new Error(failureCauseSentence(unusable)), unusable);

  test("the shared-secret-unusable remedy names the Vault step", () => {
    const remedy = remedyForCause(unusable, {
      arrivalWait: "exchange",
      keyStoreKind: "vault",
    });
    expect(remedy).toBe(VAULT_STEP);
    expectsVaultStep(remedy ?? "");
  });

  test("the command boundary's remedy follows the store the run marked", () => {
    expectsVaultStep(
      failureRemedy(markKeyStoreKind(unusableError(), "vault")) ?? "",
    );
    expect(failureRemedy(markKeyStoreKind(unusableError(), "file"))).toBe(
      NEW_INVITATION_REMEDY,
    );
    expect(failureRemedy(unusableError())).toBe(NEW_INVITATION_REMEDY);
  });

  test("an authentication failure with the secret unchanged names the Vault step", () => {
    const step = keyFileStateStep(
      { standing: "unchanged", onlineSetup: false, keyStoreKind: "vault" },
      { kind: "failed", errorStatesItsStep: false, authenticationFailed: true },
    );
    expectsVaultStep(step ?? "");
    expect(step).toContain("a retry with this Vault secret fails the same way");
  });

  test.each<KeyFileWriteFailureKind>([
    "responder-store-no-heal",
    "partner-store",
    "partner-store-no-heal",
  ])("the %s write failure names the Vault step", (kind) => {
    expectsVaultStep(keyFileWriteFailure(kind, vaultStore).message);
    expect(keyFileWriteFailure(kind, fileStore).message).toContain(
      NEW_INVITATION_REMEDY,
    );
  });

  test("an earlier run's rotation marker names no invite step for either store", () => {
    for (const store of [vaultStore, fileStore])
      expect(
        rotationInFlightNotice(store, "2026-01-02T00:00:00.000Z"),
      ).not.toContain("alcove invite");
  });

  test("the already-provisioned refusal names alcove accept, which takes a new invitation into the secret", () => {
    const message = alreadyProvisionedError(vaultStore).message;
    expect(message).not.toContain("alcove invite");
    expect(message).not.toContain("delete the secret");
    expect(message).toContain(
      "To take a new invitation into this secret, run 'alcove accept' with " +
        "it, which replaces the secret in place. Or drop --invitation to run " +
        "with the stored key.",
    );
  });
});
