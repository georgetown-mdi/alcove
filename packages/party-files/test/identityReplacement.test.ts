import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { saveSigningIdentity } from "../src/signingIdentityFile.ts";

vi.mock("../src/signingIdentityLocation.ts", async () => {
  const actual = await vi.importActual<
    typeof import("../src/signingIdentityLocation.ts")
  >("../src/signingIdentityLocation.ts");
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
} from "../src/identityReplacement.ts";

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
      "name an identity file with 'alcove config set --config-file=" +
      `${configPath} signing.identity_file=PATH'. A partner who ` +
      `pinned ${fingerprint} refuses your signed exchanges until they ` +
      "check your new fingerprint with you and trust it on their side with " +
      "'alcove config set signing.partner_fingerprint=FINGERPRINT', or accept " +
      "a new invitation you create with 'alcove invite'.",
  );
});

const throughMissingFolder = (file: string): string =>
  `${path.dirname(file)}${path.sep}gone${path.sep}..${path.sep}${path.basename(file)}`;

test("an identity file given with a .. through a missing folder is read where it resolves", async () => {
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

test("a missing identity file given through a missing folder is refused naming where it resolves", () => {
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

test("a replaced identity file that does not load is named without a command it does not print", async () => {
  const configPath = path.join(dir, "alcove.yaml");
  const old = path.join(dir, "old.json");
  const after = path.join(dir, "new.json");
  fs.writeFileSync(old, "not json", { mode: 0o600 });
  saveSigningIdentity(after, await generateSigningIdentity("Test Party"));
  const notice = await identityFileChangeNotice({
    configPath,
    before: old,
    after,
    afterRead: await readGivenIdentity(after),
  });
  expect(notice).toContain(
    `The identity it named before, at ${old}, is damaged or is not a ` +
      "signing identity, so the two cannot be shown to be the same identity.",
  );
  expect(notice).not.toContain("command below");
});
