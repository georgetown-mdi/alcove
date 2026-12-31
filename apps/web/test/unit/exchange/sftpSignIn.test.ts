import { describe, expect, test } from "vitest";

import {
  KEPT_SIGN_IN_NOTE,
  emptySftpSignIn,
  sftpCredential,
  sftpSignInError,
  sftpSignInStep,
} from "@exchange/sftpSignIn";
import { BrowserSftpKeyFileMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";

import type { KeyFileKeyPair } from "@psi/transport/browserSsh/keyFileKeyPair";
import type { SftpSignIn } from "@exchange/sftpSignIn";

const key = { kind: "ed25519" } as KeyFileKeyPair;
const OPENED: SftpSignIn = {
  method: "key-file",
  keyFile: { name: "id_ed25519", key },
};

test("the note beside the box that keeps a sign-in says who can use it", () => {
  expect(KEPT_SIGN_IN_NOTE).toEqual({
    "key-file":
      "Anyone who can open this browser profile, or copy its files, can sign " +
      "in with a saved key. The file and its passphrase are not saved.",
    password:
      "Anyone who can open this browser profile, or copy its files, can read " +
      "a saved password; a private key file is safer.",
  });
});

describe("what a one-off SFTP run signs in with", () => {
  test("a password is asked for only when none is typed; a space is a password", () => {
    const empty = emptySftpSignIn("password");
    expect(sftpSignInStep(empty)).toBe("Enter the password");
    expect(sftpSignInError(empty)).toBe(
      "Enter the password for the SFTP account.",
    );
    const typed: SftpSignIn = { method: "password", password: " " };
    expect(sftpSignInStep(typed)).toBeUndefined();
    expect(sftpSignInError(typed)).toBeUndefined();
  });

  test("a key file is asked for until it is open", () => {
    expect(sftpSignInError(emptySftpSignIn("key-file"))).toBe(
      "Choose and open your private key file for the SFTP account.",
    );
    expect(sftpSignInError(OPENED)).toBeUndefined();
  });

  test("the credential is the chosen one alone", () => {
    expect(sftpCredential({ method: "password", password: "typed" })).toEqual({
      password: "typed",
    });
    expect(sftpCredential(OPENED)).toEqual({ key });
    expect(() => sftpCredential(emptySftpSignIn("key-file"))).toThrow(
      BrowserSftpKeyFileMissingError,
    );
  });
});
