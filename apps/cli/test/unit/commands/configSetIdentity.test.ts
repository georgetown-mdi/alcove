import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core";

vi.mock("../../../src/signingIdentityLocation", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/signingIdentityLocation")
  >("../../../src/signingIdentityLocation");
  return {
    ...actual,
    locateOwnSigningIdentity: () => ({
      kind: "unavailable",
      unmountedFolder: "/signing",
    }),
  };
});

import { identityFileChangeNotice } from "../../../src/commands/configSetIdentity";
import { saveSigningIdentity } from "../../../src/signingIdentityFile";
import { pathAsShellWord } from "../../platformPaths";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-config-set-identity-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a removal with no default location says a signed exchange cannot run until an identity file is named", async () => {
  const configPath = path.join(dir, "alcove.yaml");
  const old = path.join(dir, "old.json");
  const identity = await generateSigningIdentity("Test Party");
  saveSigningIdentity(old, identity);
  const fingerprint = await computeCertificateFingerprint(identity.certificate);
  expect(
    await identityFileChangeNotice({
      configPath,
      before: old,
      after: undefined,
      afterRead: undefined,
    }),
  ).toBe(
    "signing.identity_file is removed, and there is no default location " +
      "for a signing identity, so a signed exchange cannot run until you " +
      "name an identity file with alcove config set --config-file " +
      `${pathAsShellWord(configPath)} --identity-file PATH. A partner who ` +
      `pinned ${fingerprint} refuses your signed exchanges until they ` +
      "check your new fingerprint with you and trust it on their side with " +
      "alcove config set --partner-fingerprint, or accept a new invitation " +
      "you create with alcove invite.",
  );
});
