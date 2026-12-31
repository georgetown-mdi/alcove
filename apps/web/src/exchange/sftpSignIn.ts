/**
 * What a person gives a browser SFTP run to sign in with: a password, or a
 * private key read from their own file. A page holds it in memory only.
 */

import { BrowserSftpKeyFileMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";

import type { KeyFileKeyPair } from "@psi/transport/browserSsh/keyFileKeyPair";
import type { PersonSshCredential } from "@psi/transport/browserSsh/browserSshClient";

/** The person's choice, with what they gave for it. Choosing the other one
 * drops what was given for the first. */
export type SftpSignIn =
  | { method: "password"; password: string }
  | {
      method: "key-file";
      /** The opened file; absent until it is open. */
      keyFile?: { name: string; key: KeyFileKeyPair };
    };

/** Which of the two `credential` is. */
export function sftpSignInMethod(
  credential: PersonSshCredential,
): SftpSignIn["method"] {
  return credential.key === undefined ? "password" : "key-file";
}

/** The choice of `method` with nothing given for it. */
export function emptySftpSignIn(method: SftpSignIn["method"]): SftpSignIn {
  return method === "password" ? { method, password: "" } : { method };
}

/** What keeping each in this browser means, beside the choice to keep it. */
export const KEPT_SIGN_IN_NOTE: Readonly<Record<SftpSignIn["method"], string>> =
  {
    "key-file":
      "Anyone who can open this browser profile can sign in with a saved key; the browser does not let it be exported, and the file and its passphrase are not saved.",
    password:
      "Anyone who can open this browser profile can read a saved password; a private key file is safer.",
  };

/** What a page starts with. */
export const NO_SFTP_SIGN_IN: SftpSignIn = emptySftpSignIn("password");

/** The step still to take before `signIn` can be used, with no full stop;
 * undefined where there is none. */
export function sftpSignInStep(signIn: SftpSignIn): string | undefined {
  if (signIn.method === "password")
    return signIn.password === "" ? "Enter the password" : undefined;
  return signIn.keyFile === undefined
    ? "Choose and open your private key file"
    : undefined;
}

/** The error beside the sign-in fields of a run that cannot start yet. */
export function sftpSignInError(signIn: SftpSignIn): string | undefined {
  const step = sftpSignInStep(signIn);
  return step === undefined ? undefined : `${step} for the SFTP account.`;
}

/**
 * The credential the SSH client signs in with.
 *
 * @throws {BrowserSftpKeyFileMissingError} where no key file is open. The
 *   transport refuses an empty password itself.
 */
export function sftpCredential(signIn: SftpSignIn): PersonSshCredential {
  if (signIn.method === "password") return { password: signIn.password };
  if (signIn.keyFile === undefined) throw new BrowserSftpKeyFileMissingError();
  return { key: signIn.keyFile.key };
}
