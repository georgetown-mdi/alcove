import { describe, expect, test } from "vitest";

import { sharedSigningKeyParagraphs } from "@console/sharedSigningKeyModel";

import type { SharedSigningKey } from "@psi/jobClient/signingIdentityClient";
import type { SigningFolderIdentity } from "@psi/jobClient/workInputClient";
import type { SigningKeyInUse } from "@psi/receiptsModel";

const SIGNING_FOLDER: SigningFolderIdentity = {
  folder: "/run/signing",
  fileName: "alcove-signing-identity.json",
  mountedInImage: true,
  inSharedFolder: true,
  inSharedFolderUncertain: false,
  alsoInWorkingFolder: false,
};
const WINDOWS_ACCOUNT: SigningFolderIdentity = {
  folder: "C:\\Users\\dana\\AppData\\Local\\alcove",
  fileName: "alcove-signing-identity.json",
  inSharedFolder: true,
  inSharedFolderUncertain: false,
  alsoInWorkingFolder: false,
};

const MOVE_OUT = "To replace it, move its file out of the shared folder.";
const NEW_FINGERPRINT =
  "Each partner must then trust the new key's fingerprint.";

const WORKING_FOLDER: SigningKeyInUse = { onWindows: false };

const signing = (place: SharedSigningKey["place"]): SharedSigningKey => ({
  place,
  signs: true,
});

describe("what the warning before Start says of a key the partner can read", () => {
  test("names the key, what the partner can do, and that a copy may exist", () => {
    expect(
      sharedSigningKeyParagraphs([signing("workingFolder")], WORKING_FOLDER)[0],
    ).toBe(
      "A folder this exchange shares holds your signing key: " +
        ".alcove-signing-identity.json in your working folder. Your partner " +
        "can read its private key and sign as you, and may already have a copy.",
    );
    expect(
      sharedSigningKeyParagraphs([signing("signingFolder")], {
        account: SIGNING_FOLDER,
        onWindows: false,
      })[0],
    ).toContain("alcove-signing-identity.json in /run/signing.");
    expect(
      sharedSigningKeyParagraphs(
        [{ place: "workingFolder", signs: false }, signing("signingFolder")],
        {
          account: SIGNING_FOLDER,
          onWindows: false,
        },
      )[0],
    ).toContain("holds your signing keys: ");
  });

  test.each<[string, SigningKeyInUse, SharedSigningKey["place"], string]>([
    [
      "the working folder's key in the container",
      WORKING_FOLDER,
      "workingFolder",
      "Mount a folder of its own, one your partner does not sync, at /run/signing, and start the console again. Then create a new key.",
    ],
    [
      "the mounted signing folder's key",
      { account: SIGNING_FOLDER, onWindows: false },
      "signingFolder",
      "Mount a folder of its own, one your partner does not sync, at /run/signing, and start the console again. Then create a new key.",
    ],
    [
      "the working folder's key on Windows, whose account folder takes the new one",
      { onWindows: true },
      "workingFolder",
      "Then create a new key: the console keeps it in your Windows account's own folder.",
    ],
    [
      "the Windows account's key",
      { account: WINDOWS_ACCOUNT, onWindows: true },
      "signingFolder",
      "Start the console again with ALCOVE_SIGNING_DIR set to a folder of its own that your partner does not sync. Then create a new key.",
    ],
    [
      "a key picked in the secrets folder",
      {
        location: { mount: "secrets", subPath: ["id.json"] },
        onWindows: false,
      },
      "picked",
      "Make a new key in a folder your partner does not sync, and choose that file.",
    ],
    [
      "a key alcove.yaml names",
      {
        location: { mount: "signingFolder", subPath: ["ours.json"] },
        account: SIGNING_FOLDER,
        onWindows: false,
      },
      "picked",
      "Make a new key in a folder your partner does not sync, and name that file in alcove.yaml.",
    ],
  ])(
    "says how to replace %s, and lets the person start",
    (_name, key, shared, steps) => {
      expect(sharedSigningKeyParagraphs([signing(shared)], key)[1]).toBe(
        `You can still start. ${MOVE_OUT} ${steps} ${NEW_FINGERPRINT}`,
      );
    },
  );

  test("a shared copy of the signing folder's key is replaced with it", () => {
    expect(
      sharedSigningKeyParagraphs([signing("workingFolder")], {
        account: SIGNING_FOLDER,
        onWindows: false,
      })[1],
    ).toBe(
      "You can still start. To replace it, move its file out of the shared " +
        "folder, and move its copy, alcove-signing-identity.json in " +
        "/run/signing, somewhere else. Then create a new key. " +
        NEW_FINGERPRINT,
    );
  });

  test("a shared key this exchange does not sign with needs no replacement", () => {
    expect(
      sharedSigningKeyParagraphs([{ place: "workingFolder", signs: false }], {
        account: SIGNING_FOLDER,
        onWindows: false,
      })[1],
    ).toBe(
      "You can still start. This exchange does not sign with that key. Move " +
        "its file out of the shared folder, or remove it if you do not use " +
        "it. Any partner who trusts its fingerprint should trust the key you " +
        "sign with afterwards instead.",
    );
  });

  const WORKING_PLACE = ".alcove-signing-identity.json in your working folder";
  const FOLDER_PLACE = "alcove-signing-identity.json in /run/signing";
  const MOUNTED: SigningKeyInUse = {
    account: SIGNING_FOLDER,
    onWindows: false,
  };
  const REPLACE_MOUNTED =
    "Mount a folder of its own, one your partner does not sync, at " +
    `/run/signing, and start the console again. Then create a new key. ${NEW_FINGERPRINT}`;
  const UNUSED_ONE =
    "Move its file out of the shared folder, or remove it if you do not use " +
    "it. Any partner who trusts its fingerprint should trust the key you " +
    "sign with afterwards instead.";

  test("one key in use and one not are each advised on, the unused one first", () => {
    expect(
      sharedSigningKeyParagraphs(
        [{ place: "workingFolder", signs: false }, signing("signingFolder")],
        MOUNTED,
      ),
    ).toEqual([
      "A folder this exchange shares holds your signing keys: " +
        `${WORKING_PLACE}; ${FOLDER_PLACE}. Your partner can read their ` +
        "private keys and sign as you, and may already have copies.",
      "You can still start. This exchange does not sign with " +
        `${WORKING_PLACE}. ${UNUSED_ONE}`,
      `This exchange signs with ${FOLDER_PLACE}. ${MOVE_OUT} ${REPLACE_MOUNTED}`,
    ]);
  });

  test("two keys the exchange does not sign with are named in the plural", () => {
    expect(
      sharedSigningKeyParagraphs(
        [
          { place: "workingFolder", signs: false },
          { place: "signingFolder", signs: false },
        ],
        MOUNTED,
      ),
    ).toEqual([
      "A folder this exchange shares holds your signing keys: " +
        `${WORKING_PLACE}; ${FOLDER_PLACE}. Your partner can read their ` +
        "private keys and sign as you, and may already have copies.",
      "You can still start. This exchange does not sign with those keys. " +
        "Move their files out of the shared folder, or remove the ones you " +
        "do not use. Any partner who trusts one of their fingerprints should " +
        "trust the key you sign with afterwards instead.",
    ]);
  });

  test("a key alcove.yaml names is replaced there, not at the default", () => {
    expect(
      sharedSigningKeyParagraphs(
        [{ place: "workingFolder", signs: true, namedInFile: true }],
        MOUNTED,
      )[1],
    ).toBe(
      `You can still start. ${MOVE_OUT} Make a new key in a folder your ` +
        "partner does not sync, and name that file in alcove.yaml. " +
        NEW_FINGERPRINT,
    );
  });

  test("a key the console cannot tell the use of is called neither used nor unused", () => {
    expect(
      sharedSigningKeyParagraphs([{ place: "workingFolder" }], MOUNTED),
    ).toEqual([
      `A folder this exchange shares holds your signing key: ${WORKING_PLACE}. ` +
        "Your partner can read its private key and sign as you, and may " +
        "already have a copy.",
      "You can still start. The console could not tell which signing key your " +
        "alcove.yaml names. Move its file out of the shared folder. If this " +
        "exchange signs with it, make a new key in a folder your partner does " +
        `not sync, and name that file in alcove.yaml. ${NEW_FINGERPRINT}`,
    ]);
    expect(
      sharedSigningKeyParagraphs(
        [{ place: "workingFolder" }, { place: "signingFolder" }],
        MOUNTED,
      ),
    ).toEqual([
      "A folder this exchange shares holds your signing keys: " +
        `${WORKING_PLACE}; ${FOLDER_PLACE}. Your partner can read their ` +
        "private keys and sign as you, and may already have copies.",
      "You can still start. The console could not tell which signing key your " +
        "alcove.yaml names. Move their files out of the shared folder. If " +
        "this exchange signs with one of them, make a new key in a folder " +
        "your partner does not sync, and name that file in alcove.yaml. " +
        NEW_FINGERPRINT,
    ]);
  });

  test("two copies of the key in use are one key to replace", () => {
    expect(
      sharedSigningKeyParagraphs(
        [signing("workingFolder"), signing("signingFolder")],
        MOUNTED,
      ),
    ).toEqual([
      "A folder this exchange shares holds your signing key in more than one " +
        `place: ${WORKING_PLACE}; ${FOLDER_PLACE}. Your partner can read its ` +
        "private key and sign as you, and may already have a copy.",
      "You can still start. To replace it, move each of its files out of the " +
        `shared folder. ${REPLACE_MOUNTED}`,
    ]);
  });
});
