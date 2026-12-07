import { useEffect, useState } from "react";

import { Text } from "@mantine/core";

import { CopyableCode } from "@components/CopyableCode";
import { managedSftpAuthorizedKeysLine } from "@psi/managed/managedSftpClientKey";

import styles from "@styles/app.module.css";

/** What the panel shows: nothing yet, the line, that no key is held, or that
 * the read failed, which says nothing about whether a key is held. */
type SignInKeyRead =
  | { kind: "reading" }
  | { kind: "held"; line: string }
  | { kind: "none" }
  | { kind: "readFailed" };

/**
 * The `authorized_keys` line of the client key an exchange that runs over
 * SFTP signs in with, on its page, for the operator to pass to the server's
 * administrator. The private key stays in this browser; the line is its
 * public half.
 */
export function ManagedSftpSignInKey({ id }: { id: string }) {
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
      () => {
        if (live) setRead({ kind: "readFailed" });
      },
    );
    return () => {
      live = false;
    };
  }, [id]);

  if (read.kind === "reading") return null;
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
          <CopyableCode code={read.line} ariaLabel="authorized_keys line" />
        </>
      )}
      {read.kind === "none" && (
        <p className={styles.small}>
          This browser holds no sign-in key for this exchange, so its runs
          cannot sign in. Remove the exchange, then run a one-off exchange over
          SFTP with your partner and save it again.
        </p>
      )}
      {read.kind === "readFailed" && (
        <Text size="sm" c="error">
          The sign-in key could not be read; reload the page to try again.
        </Text>
      )}
    </div>
  );
}
