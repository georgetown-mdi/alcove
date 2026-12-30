import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createPublicKey } from "node:crypto";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { tmpdir } from "node:os";

import { KEY_FILE_PASSPHRASE } from "../sshKeyFilePassphrase.ts";

/**
 * SSH private key files as people have them, made for one test by OpenSSH's
 * `ssh-keygen` and OpenSSL's `openssl` and removed at once: none is in the
 * repository. Loaded by Node's type stripping as well as by Vite.
 */

/** `ssh-keygen`'s arguments for each kind of key. */
export const SSH_KEYGEN_KINDS = {
  ed25519: ["-t", "ed25519"],
  rsa: ["-t", "rsa", "-b", "2048"],
  "ecdsa-p256": ["-t", "ecdsa", "-b", "256"],
  "ecdsa-p384": ["-t", "ecdsa", "-b", "384"],
  "ecdsa-p521": ["-t", "ecdsa", "-b", "521"],
} as const;

/** Which file to make. */
export interface SshKeyFileSpec {
  kind: keyof typeof SSH_KEYGEN_KINDS;
  /** Encrypt it under `KEY_FILE_PASSPHRASE`. */
  encrypted?: boolean;
  /** Further `ssh-keygen` arguments, such as `-Z <cipher>`. */
  keygen?: ReadonlyArray<string>;
  /** Write the key again with this `openssl` command, its arguments but for the
   * files and the passphrase; an Ed25519 key is then OpenSSL's own. */
  openssl?: ReadonlyArray<string>;
}

/** A made key file. */
export interface SshKeyFile {
  text: string;
  /** Its public key as an `authorized_keys` line, not read from `text` by the
   * code under test. */
  publicLine: string;
}

function run(program: string, args: ReadonlyArray<string>): string {
  return execFileSync(program, args, { encoding: "utf8", stdio: "pipe" });
}

/** The `authorized_keys` line of an Ed25519 PKCS#8 key, by `node:crypto`. */
function ed25519PublicLine(pkcs8: string): string {
  const { x } = createPublicKey(pkcs8).export({ format: "jwk" });
  const field = (bytes: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(bytes.length);
    return Buffer.concat([length, bytes]);
  };
  const blob = Buffer.concat([
    field(Buffer.from("ssh-ed25519")),
    field(Buffer.from(x as string, "base64url")),
  ]);
  return `ssh-ed25519 ${blob.toString("base64")}`;
}

/** Make one key file. */
export function makeSshKeyFile({
  kind,
  encrypted = false,
  keygen = [],
  openssl,
}: SshKeyFileSpec): SshKeyFile {
  const dir = mkdtempSync(path.join(tmpdir(), "alcove-key-file-"));
  try {
    const made = path.join(dir, "made");
    const keygenPassphrase =
      encrypted && openssl === undefined ? KEY_FILE_PASSPHRASE : "";
    let publicLine: string;
    if (openssl !== undefined && kind === "ed25519") {
      run("openssl", ["genpkey", "-algorithm", "ed25519", "-out", made]);
      publicLine = ed25519PublicLine(readFileSync(made, "utf8"));
    } else {
      run("ssh-keygen", [
        "-q",
        ...SSH_KEYGEN_KINDS[kind],
        // OpenSSL reads no OpenSSH-format file.
        ...(openssl === undefined ? keygen : ["-m", "PEM"]),
        ...["-N", keygenPassphrase, "-C", "", "-f", made],
      ]);
      publicLine = readFileSync(`${made}.pub`, "utf8").trim();
    }
    if (openssl === undefined)
      return { text: readFileSync(made, "utf8"), publicLine };
    const written = path.join(dir, "written");
    run("openssl", [
      ...openssl,
      ...["-in", made, "-out", written],
      ...(encrypted ? ["-passout", `pass:${KEY_FILE_PASSPHRASE}`] : []),
    ]);
    return { text: readFileSync(written, "utf8"), publicLine };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let toolsAvailable: boolean | undefined;

/** Whether this machine has the `ssh-keygen` and `openssl` these files need: a
 * LibreSSL `openssl` makes no Ed25519 key. */
export function sshKeyFileToolsAvailable(): boolean {
  if (toolsAvailable !== undefined) return toolsAvailable;
  try {
    makeSshKeyFile({ kind: "ed25519" });
    makeSshKeyFile({ kind: "ed25519", openssl: ["pkey"] });
    toolsAvailable = true;
  } catch {
    toolsAvailable = false;
  }
  return toolsAvailable;
}
