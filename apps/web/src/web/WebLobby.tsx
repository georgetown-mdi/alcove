import { useEffect, useRef, useState } from "react";

import { Anchor, FileButton } from "@mantine/core";
import { Link } from "@tanstack/react-router";

import {
  listManagedExchanges,
  openManagedExchangeDatabase,
} from "@psi/managed/managedExchangeStore";
import { listManagedLocalState } from "@psi/managed/managedLocalState";

import { isInstalledRuntime } from "@utils/installedRuntime";

import { BusyButton } from "@components/BusyButton";
import { NewTabLink } from "@components/NewTabLink";
import { loadSavedExchanges } from "@recurring/savedExchangesLoad";
import styles from "@styles/app.module.css";

import { HOSTED_FILE_ASSURANCE } from "@exchange/fileAssurance";
import { INSTRUCTIONS_URL } from "@exchange/userGuide";
import { Lobby } from "@exchange/Lobby";
import { readInvitationFile } from "@exchange/invitationFile";
import { useLobbyInvitation } from "@exchange/useLobbyInvitation";

/** Where a hosted user enters a relay: each exchange's Connection
 * settings. */
export const HOSTED_RELAY_POINTER =
  "Can't connect to your partner? Ask your IT team for a relay server " +
  "address and enter it under Connection settings on an invitation or a " +
  "saved exchange's page.";

/**
 * The web app's start page ({@link Lobby}). It has its own route at `/quick` and
 * is also the home route's first-run landing (an empty or unavailable managed
 * store at `/` renders it directly, with no redirect); the recurring-exchange
 * list lives at `/saved`, which this screen links to.
 */
export function WebLobby() {
  const invitation = useLobbyInvitation();
  const resetFileChoice = useRef<() => void>(null);

  // Whether this browser already holds a saved recurring exchange, read once
  // on mount. Gates the "run it again" pointer below; the restore-from-backup
  // pointer stands regardless (see savedExchangesLoad / /saved). Stays undefined
  // until the async store read settles, so the pointer slot renders nothing
  // rather than flashing the wrong empty-state copy (the /quick path reaches
  // this screen with a populated store).
  const [hasSavedExchanges, setHasSavedExchanges] = useState<boolean>();
  useEffect(() => {
    let live = true;
    void loadSavedExchanges({
      openStore: openManagedExchangeDatabase,
      listExchanges: listManagedExchanges,
      listLocalState: listManagedLocalState,
      now: Date.now,
    }).then((result) => {
      if (live)
        setHasSavedExchanges(result.kind === "ready" && result.rows.length > 0);
    });
    return () => {
      live = false;
    };
  }, []);

  return (
    <Lobby
      invitation={invitation}
      fileDialogOpens
      invitationFileChooser={
        <p>
          <FileButton
            resetRef={resetFileChoice}
            onChange={(file) => {
              resetFileChoice.current?.();
              if (file !== null)
                void invitation.reviewFile(readInvitationFile(file));
            }}
          >
            {(props) => (
              <BusyButton
                {...props}
                variant="subtle"
                busy={invitation.readingFile}
              >
                Open an invitation file
              </BusyButton>
            )}
          </FileButton>
        </p>
      }
      // A full navigation, not the SPA Link: the inviter reads `?demo=1` from
      // the real URL on mount, and the route has no typed search schema to
      // hold it.
      onExampleData={() => window.location.assign("/exchange?demo=1")}
      exampleDataNote="This opens the invite screen with sample data loaded. To run both sides, open the invitation in another tab of this browser, where accepting it offers the sample partner file. To accept it in a different browser, download the partner CSV from the invite screen and choose it there."
      howItRuns={`${HOSTED_FILE_ASSURANCE} A coordination server helps the two sides find each other. It never sees your data.`}
      otherWaysToRun={
        <>
          {!isInstalledRuntime() && (
            <p className={`${styles.sub} ${styles.small}`}>
              For SFTP, a shared folder, or scheduled runs on your own servers,
              see the{" "}
              <NewTabLink inherit href={INSTRUCTIONS_URL}>
                instructions for the other ways to use Alcove
              </NewTabLink>
              .
            </p>
          )}
          {hasSavedExchanges === undefined ? null : hasSavedExchanges ? (
            <p className={`${styles.sub} ${styles.small}`}>
              Saved an exchange to run again? Run it, or restore it from a
              backup file or an alcove.yaml, on the{" "}
              <Anchor inherit component={Link} to="/saved">
                Recurring exchanges
              </Anchor>{" "}
              page.
            </p>
          ) : (
            <p className={`${styles.sub} ${styles.small}`}>
              Have a backup file or an alcove.yaml from a saved exchange?
              Restore it on the{" "}
              <Anchor inherit component={Link} to="/saved">
                Recurring exchanges
              </Anchor>{" "}
              page.
            </p>
          )}
        </>
      }
      relayPointer={HOSTED_RELAY_POINTER}
    />
  );
}
