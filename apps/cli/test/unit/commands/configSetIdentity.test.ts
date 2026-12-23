import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";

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

import {
  identityFileChangeNotice,
  readGivenIdentity,
  refuseUnloadedReplacement,
} from "../../../src/commands/configSetIdentity";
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
      "name an identity file with alcove config set --config-file=" +
      `${pathAsShellWord(configPath)} --identity-file PATH. A partner who ` +
      `pinned ${fingerprint} refuses your signed exchanges until they ` +
      "check your new fingerprint with you and trust it on their side with " +
      "alcove config set --partner-fingerprint, or accept a new invitation " +
      "you create with alcove invite.",
  );
});

const throughMissingFolder = (file: string): string =>
  `${path.dirname(file)}${path.sep}gone${path.sep}..${path.sep}${path.basename(file)}`;

test("an --identity-file named with a .. through a missing folder is read where it resolves", async () => {
  const identity = await generateSigningIdentity("Test Party");
  const file = path.join(dir, "id.json");
  saveSigningIdentity(file, identity);
  const read = await readGivenIdentity(throughMissingFolder(file));
  expect(read).toMatchObject({
    kind: "found",
    fingerprints: {
      certificate: await computeCertificateFingerprint(identity.certificate),
    },
  });
  expect(fs.existsSync(path.join(dir, "gone"))).toBe(false);
});

test("a missing --identity-file named through a missing folder is refused naming where it resolves", () => {
  const given = `${dir}${path.sep}gone${path.sep}..${path.sep}absent.json`;
  expect(() =>
    refuseUnloadedReplacement({
      configPath: path.join(dir, "alcove.yaml"),
      stated: path.join(dir, "old.json"),
      given,
      read: { kind: "missing" },
    }),
  ).toThrow(
    `which resolves to ${path.join(fs.realpathSync(dir), "absent.json")}`,
  );
});

test("the identity a configuration names through a missing folder is read where it resolves", async () => {
  const identity = await generateSigningIdentity("Test Party");
  const old = path.join(dir, "old.json");
  saveSigningIdentity(old, identity);
  const fingerprint = await computeCertificateFingerprint(identity.certificate);
  const notice = await identityFileChangeNotice({
    configPath: path.join(dir, "alcove.yaml"),
    before: throughMissingFolder(old),
    after: undefined,
    afterRead: undefined,
  });
  expect(notice).toContain(`A partner who pinned ${fingerprint} refuses`);
  expect(fs.existsSync(path.join(dir, "gone"))).toBe(false);
});
