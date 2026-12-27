import { describe, expect, test } from "vitest";

import { sharedSigningKeyParagraphs } from "@console/sharedSigningKeyModel";

import type { SharedSigningKey } from "@psi/jobClient/signingIdentityClient";
import type { SigningKeyInUse } from "@psi/receiptsModel";

const MOUNTED: SigningKeyInUse = {
  account: {
    folder: "/run/signing",
    fileName: "alcove-signing-identity.json",
    mountedInImage: true,
    inSharedFolder: true,
    inSharedFolderUncertain: false,
    alsoInWorkingFolder: false,
  },
  onWindows: false,
};
const PICKED: SigningKeyInUse = {
  location: { mount: "secrets", subPath: ["id.json"] },
  onWindows: false,
};
const NAMED: SigningKeyInUse = {
  ...MOUNTED,
  location: { mount: "configuration", identityFile: "keys/ours.json" },
};

const WORKING_PLACE = ".alcove-signing-identity.json in your working folder";
const FOLDER_PLACE = "alcove-signing-identity.json in /run/signing";

describe("what the warning before Start says of a key the partner can read", () => {
  test.each<[string, SigningKeyInUse, SharedSigningKey["place"], string]>([
    [
      "the working folder's key",
      { onWindows: false },
      "workingFolder",
      WORKING_PLACE,
    ],
    ["the signing folder's key", MOUNTED, "signingFolder", FOLDER_PLACE],
    ["a picked key", PICKED, "picked", "secrets / id.json"],
    ["a key alcove.yaml names", NAMED, "configuration", "keys/ours.json"],
    [
      "a key an alcove.yaml not in use here names",
      PICKED,
      "configuration",
      "the signing key file your alcove.yaml names",
    ],
  ])("names %s, and gives the same steps", (_name, key, place, named) => {
    expect(sharedSigningKeyParagraphs([{ place }], key)).toEqual([
      `A folder this exchange shares holds your signing key: ${named}. Your ` +
        "partner can read its private key and sign as you, and may already " +
        "have a copy.",
      "You can still start. Move its file, and any other signing key of " +
        "yours, out of the shared folder. If you " +
        "sign with this key or a copy of it, replace it: move every copy of " +
        "it away, make a new key in a folder your partner does not sync, and " +
        "name the new file in alcove.yaml if alcove.yaml names the old one. " +
        "Each partner must then trust the new key's fingerprint. If you sign " +
        "with another key, ask any partner who trusts this one to trust that " +
        "key instead.",
    ]);
  });

  test("names several files in the plural, which copies of one key can be", () => {
    expect(
      sharedSigningKeyParagraphs(
        [{ place: "workingFolder" }, { place: "signingFolder" }],
        MOUNTED,
      ),
    ).toEqual([
      "A folder this exchange shares holds signing key files of yours: " +
        `${WORKING_PLACE}; ${FOLDER_PLACE}. Your partner can read their ` +
        "private keys and sign as you, and may already have copies.",
      "You can still start. Move these files, and any other signing key of " +
        "yours, out of the shared folder. If " +
        "you sign with one of these keys or a copy of one, replace it: move " +
        "every copy of it away, make a new key in a folder your partner does " +
        "not sync, and name the new file in alcove.yaml if alcove.yaml names " +
        "the old one. Each partner must then trust the new key's " +
        "fingerprint. If you sign with another key, ask any partner who " +
        "trusts one of these to trust that key instead.",
    ]);
  });
});
