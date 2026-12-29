import { useEffect, useState } from "react";

import { Text } from "@mantine/core";

import { CopyableCode } from "@components/CopyableCode";
import { REPLACE_SFTP_SIGN_IN_KEY_STEP } from "@psi/managed/managedFailureCopy";
import { browserSftpSignInFailure } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { managedSftpAuthorizedKeysLine } from "@psi/managed/managedSftpClientKey";

import styles from "@styles/app.module.css";

/** What the panel adds where the configuration names the command line's own
 * credential. */
export const COMMAND_LINE_CREDENTIAL_NOTE =
  "The configuration's own SFTP credential is for Alcove on the command " +
  "line, and this browser cannot read it. Keep it: this line is added to the " +
  "account beside it, and each signs in on its own.";

/** What the panel shows: nothing yet, the line, nothing for an exchange that
 * does not run over SFTP here, that the stored key is not one a run can use,
 * or that the read failed, which says nothing about whether a key is held. */
type SignInKeyRead =
  | { kind: "reading" }
  | { kind: "held"; line: string }
  | { kind: "none" }
  | { kind: "unusable" }
  | { kind: "readFailed" };

/**
 * The `authorized_keys` line of the client key an exchange that runs over
 * SFTP signs in with, on its page, for the operator to pass to the server's
 * administrator. An exchange imported from a file gets its key here, before
 * its first run. The private key stays in this browser; the line is its
 * public half. Where the configuration names the command line's own
 * credential, the panel says this key signs in beside it.
 */
export function ManagedSftpSignInKey({
  id,
  commandLineCredential = false,
}: {
  id: string;
  /** Whether the configuration names a credential the command line signs
   * in with, which this browser does not read. */
  commandLineCredential?: boolean;
}) {
  const [read, setRead] = useState<SignInKeyRead>({ kind: "reading" });
  useEffect(() => {
    let live = true;
    void managedSftpAuthorizedKeysLine(id).then(
      (line) => {
        if (live)
          setRead(
            line === undefined ? { kind: "none" } : { kind: "held", line },
          );
      },
      (error: unknown) => {
        if (live)
          setRead({
            kind:
              browserSftpSignInFailure(error) === "key-unusable"
                ? "unusable"
                : "readFailed",
          });
      },
    );
    return () => {
      live = false;
    };
  }, [id]);

  if (read.kind === "reading" || read.kind === "none") return null;
  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>SFTP sign-in key</h2>
      {read.kind === "held" && (
        <>
          <p className={styles.small}>
            Runs sign in to the SFTP server with a key kept in this browser. The
            server&apos;s administrator adds this line to the account&apos;s
            authorized_keys file once, before the first run.
          </p>
          {commandLineCredential && (
            <p className={styles.small}>{COMMAND_LINE_CREDENTIAL_NOTE}</p>
          )}
          <CopyableCode code={read.line} ariaLabel="authorized_keys line" />
        </>
      )}
      {read.kind === "unusable" && (
        <Text size="sm" c="error">
          This browser cannot use the sign-in key it keeps for this exchange.{" "}
          {REPLACE_SFTP_SIGN_IN_KEY_STEP}
        </Text>
      )}
      {read.kind === "readFailed" && (
        <Text size="sm" c="error">
          The sign-in key could not be read; reload the page to try again.
        </Text>
      )}
    </div>
  );
}
