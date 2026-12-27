import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSigningIdentity } from "@alcove/core/records/signingIdentity";
import { commandsToCopyBeneath } from "@alcove/errors/commandsToCopy";
import { OperatorConfigError, UsageError } from "@alcove/errors/errors";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";
import type { SigningIdentityLocation } from "@alcove/party-files/signingIdentityLocation";

import {
  loadCertificateModeIdentity,
  loadExistingCertificateModeIdentity,
} from "../../src/certificateModeIdentity";
import { pathAsShellWord } from "../platformPaths";

const NAME = "Agency B";

let dir: string;
let identityPath: string;
let configPath: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-certificate-mode-"));
  identityPath = path.join(dir, "signing-identity.json");
  configPath = path.join(dir, "alcove.yaml");
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const named = (): SigningIdentityLocation => ({
  kind: "located",
  path: identityPath,
  source: "configuration",
});

async function refusalOf(run: Promise<unknown>): Promise<Error> {
  const outcome: unknown = await run.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (outcome instanceof Error) return outcome;
  throw new Error("nothing was refused");
}

describe("the identity a certificate-mode configuration signs with", () => {
  test("is loaded where its certificate is bound to the name in the terms", async () => {
    const saved = await generateSigningIdentity(NAME);
    saveSigningIdentity(identityPath, saved);
    const loaded = await loadCertificateModeIdentity(named(), NAME, configPath);
    expect(loaded.certificate).toEqual(saved.certificate);
  });

  test("is refused where its certificate is bound to another name", async () => {
    saveSigningIdentity(identityPath, await generateSigningIdentity("Other"));
    const refusal = await refusalOf(
      loadCertificateModeIdentity(named(), NAME, configPath),
    );
    expect(refusal).toBeInstanceOf(OperatorConfigError);
    expect(refusal.message).toContain(
      'The signing key is bound to "Other"; linkage_terms.identity is ' +
        `"${NAME}".`,
    );
    expect(commandsToCopyBeneath(refusal)).toBe(
      `  alcove signing fingerprint --config-file=${pathAsShellWord(configPath)} ` +
        `--force --identity=${pathAsShellWord(NAME)}`,
    );
  });

  test("a long name is whole in the command that makes a key for it", async () => {
    const longName = `Agency ${"b".repeat(600)}`;
    saveSigningIdentity(identityPath, await generateSigningIdentity("Other"));
    const refusal = await refusalOf(
      loadCertificateModeIdentity(named(), longName, configPath),
    );
    expect(commandsToCopyBeneath(refusal)).toContain(
      `--identity=${pathAsShellWord(longName)}`,
    );
  });

  test.each(["configuration", "besideConfiguration"] as const)(
    "missing (%s), the command makes a key for the --identity of the run",
    async (source) => {
      const refusal = await refusalOf(
        loadCertificateModeIdentity(
          { ...named(), source },
          NAME,
          configPath,
          undefined,
          undefined,
          NAME,
        ),
      );
      expect(commandsToCopyBeneath(refusal)).toBe(
        `  alcove signing fingerprint --config-file=${pathAsShellWord(configPath)} ` +
          `--identity=${pathAsShellWord(NAME)}`,
      );
    },
  );

  test("missing at the path the configuration names, the refusal names the setting and the command that makes one", async () => {
    const refusal = await refusalOf(
      loadCertificateModeIdentity(named(), NAME, configPath, identityPath),
    );
    expect(refusal).toBeInstanceOf(UsageError);
    expect(refusal.message).toBe(
      "signing is configured (mode: certificate) but no signing key was " +
        `found at ${identityPath}, the path signing.identity_file names; ` +
        "point signing.identity_file at the file you already hold, or create " +
        "one there with the command below. If you lost the file a partner " +
        "pinned, they must trust your new fingerprint on their side, from " +
        "their refusal of it",
    );
    expect(commandsToCopyBeneath(refusal)).toBe(
      `  alcove signing fingerprint --config-file=${pathAsShellWord(configPath)}`,
    );
  });

  test("missing at a path the configuration writes another way, the refusal gives that spelling too", async () => {
    const refusal = await refusalOf(
      loadCertificateModeIdentity(
        named(),
        NAME,
        configPath,
        "signing-identity.json",
      ),
    );
    expect(refusal.message).toContain(
      `found at ${identityPath}, the path signing.identity_file ` +
        "'signing-identity.json' names; point",
    );
  });

  test("missing at a default location, the refusal names no setting to correct and offers to run unsigned", async () => {
    const refusal = await refusalOf(
      loadCertificateModeIdentity(
        { ...named(), source: "besideConfiguration" },
        NAME,
        configPath,
      ),
    );
    expect(refusal).toBeInstanceOf(UsageError);
    expect(refusal.message).toContain(
      `found at ${identityPath}, beside your configuration.`,
    );
    expect(refusal.message).toContain('set signing.mode to "none"');
    expect(refusal.message).not.toContain("signing.identity_file");
  });
});

describe("the identity of a caller that does not need the file yet", () => {
  test("a missing file is no refusal, and its name is not checked", async () => {
    const assertMatchesTerms = vi.fn();
    expect(
      await loadExistingCertificateModeIdentity(
        identityPath,
        NAME,
        undefined,
        assertMatchesTerms,
      ),
    ).toBe(undefined);
    expect(assertMatchesTerms).not.toHaveBeenCalled();
  });

  test("a file bound to another name gets the caller's own refusal", async () => {
    saveSigningIdentity(identityPath, await generateSigningIdentity("Other"));
    const own = new UsageError("the caller's own remedy");
    expect(
      await refusalOf(
        loadExistingCertificateModeIdentity(
          identityPath,
          NAME,
          undefined,
          (certificate, termsIdentity) => {
            expect([certificate.identity, termsIdentity]).toEqual([
              "Other",
              NAME,
            ]);
            throw own;
          },
        ),
      ),
    ).toBe(own);
  });

  test("a malformed file is refused, naming the path as the configuration writes it", async () => {
    fs.writeFileSync(identityPath, "{", { mode: 0o600 });
    const refusal = await refusalOf(
      loadExistingCertificateModeIdentity(
        identityPath,
        NAME,
        "signing-identity.json",
        vi.fn(),
      ),
    );
    expect(refusal).toBeInstanceOf(UsageError);
    expect(refusal.message).toContain(
      "signing.identity_file 'signing-identity.json': ",
    );
  });
});
