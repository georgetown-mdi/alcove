/**
 * What a one-off browser SFTP run signs in with: a password, or a private key
 * read from the person's own file. A page holds it in memory only.
 */

import { BrowserSftpKeyFileMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";

import type { BrowserSshCredential } from "@psi/transport/browserSsh/browserSshClient";
import type { KeyFileKeyPair } from "@psi/transport/browserSsh/keyFileKeyPair";

/** The person's choice, with what they gave for it. Choosing the other one
 * drops what was given for the first. */
export type SftpSignIn =
  | { method: "password"; password: string }
  | {
      method: "key-file";
      /** The opened file; absent until it is open. */
      keyFile?: { name: string; key: KeyFileKeyPair };
    };

/** The choice of `method` with nothing given for it. */
export function emptySftpSignIn(method: SftpSignIn["method"]): SftpSignIn {
  return method === "password" ? { method, password: "" } : { method };
}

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
export function sftpCredential(signIn: SftpSignIn): BrowserSshCredential {
  if (signIn.method === "password") return { password: signIn.password };
  if (signIn.keyFile === undefined) throw new BrowserSftpKeyFileMissingError();
  return { key: signIn.keyFile.key };
}
