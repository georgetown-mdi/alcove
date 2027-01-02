import { useEffect, useRef } from "react";

import { Anchor, Button, Text, Textarea, VisuallyHidden } from "@mantine/core";
import { Link } from "@tanstack/react-router";

import { PASTE_INVITATION_FIELD_ID } from "@psi/invitation";

import { AppPage } from "@components/AppPage";
import { BusyButton } from "@components/BusyButton";
import { NewTabLink } from "@components/NewTabLink";
import { SpokenText } from "@components/SpokenText";
import styles from "@styles/app.module.css";

import { HOME_HEADLINE, HOME_TAGLINE } from "./homeCopy";
import { userGuideUrl } from "./userGuide";

import type { LobbyInvitation } from "./useLobbyInvitation";
import type { ReactNode } from "react";

/** The paste card's heading, which names the invitation field. */
const PASTE_INVITATION_HEADING_ID = "paste-invitation-heading";

/** What each app's start page adds to the shared one. */
export interface LobbyProps {
  /** Whether the page takes the wide column. */
  wide?: boolean;
  /** The panel about an exchange an earlier visit started, under the page's own
   * heading. */
  earlierExchange?: ReactNode;
  /** The working folder's card, above the cards that start an exchange. */
  workingFolder?: ReactNode;
  invitation: LobbyInvitation;
  /** The control that opens an invitation file, under the paste field. */
  invitationFileChooser: ReactNode;
  /** Whether that control opens the system's file dialog. A refused file is
   * then spoken once the dialog has closed, and not by an alert. */
  fileDialogOpens?: boolean;
  /** The card for an exchange with no invitation, beside the other two. */
  withoutInvitation?: ReactNode;
  onExampleData: () => void;
  exampleDataPending?: boolean;
  /** What the example-data link does, in the sentences after it. */
  exampleDataNote?: ReactNode;
  /** What the page says where example data could not be set up. */
  exampleDataFailure?: ReactNode;
  /** How this app runs an exchange, after how the matching works. */
  howItRuns: string;
  /** The pointers that come first under "More options". */
  otherWaysToRun?: ReactNode;
  /** Where this app sets a relay, last under "More options". */
  relayPointer?: string;
}

/**
 * The start page both apps show: two primary actions side by side -- invite a
 * partner to a one-off exchange, or paste an invitation you were sent -- then the
 * first-visit help, the how-it-works explanation, and the pointers to other
 * pages. Each app's own page passes what only it shows.
 */
export function Lobby({
  wide = false,
  earlierExchange,
  workingFolder,
  invitation,
  invitationFileChooser,
  fileDialogOpens = false,
  withoutInvitation,
  onExampleData,
  exampleDataPending = false,
  exampleDataNote,
  exampleDataFailure,
  howItRuns,
  otherWaysToRun,
  relayPointer,
}: LobbyProps) {
  // Focus the field when the fragment names it.
  const invitationFieldRef = useRef<HTMLTextAreaElement>(null);
  const fileErrorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (window.location.hash === `#${PASTE_INVITATION_FIELD_ID}`)
      invitationFieldRef.current?.focus();
  }, []);

  return (
    <AppPage>
      <main
        className={
          wide
            ? `${styles.lobby} ${styles.lobbyFullWidth} ${styles.lobbyWide}`
            : `${styles.lobby} ${styles.lobbyFullWidth}`
        }
      >
        <h1>{HOME_HEADLINE}</h1>
        <p className={styles.tagline}>{HOME_TAGLINE}</p>
        {earlierExchange}
        {workingFolder}
        <VisuallyHidden component="h2">
          Start a private data exchange
        </VisuallyHidden>
        <div className={styles.lobbyActions}>
          <div className={styles.actionCard}>
            <h3>Invite a partner</h3>
            <p className={`${styles.small} ${styles.sub}`}>
              Choose a file, confirm what you disclose, and share an invitation.
            </p>
            <p>
              <Button component={Link} to="/exchange">
                Create an invitation
              </Button>
            </p>
          </div>
          <div className={styles.actionCard}>
            <h3 id={PASTE_INVITATION_HEADING_ID}>Have an invitation?</h3>
            <Textarea
              id={PASTE_INVITATION_FIELD_ID}
              ref={invitationFieldRef}
              aria-labelledby={PASTE_INVITATION_HEADING_ID}
              placeholder="Paste the invitation link or text"
              rows={2}
              value={invitation.pasted}
              readOnly={invitation.reviewingPaste}
              error={invitation.pasteError}
              errorProps={{
                role: "alert",
                style: { whiteSpace: "pre-line" },
              }}
              onChange={(event) =>
                invitation.setPasted(event.currentTarget.value)
              }
            />
            {/* One element: the card is a three-row subgrid, and a fourth
                child would be laid over the third. */}
            <div className={styles.actionCardRow}>
              <p>
                <BusyButton
                  variant="outline"
                  busy={invitation.reviewingPaste}
                  onClick={() => void invitation.reviewPasted()}
                >
                  Review invitation
                </BusyButton>
              </p>
              {invitationFileChooser}
              {invitation.fileError !== undefined && (
                <>
                  <Text
                    ref={fileErrorRef}
                    role={fileDialogOpens ? undefined : "alert"}
                    c="error"
                    size="sm"
                    style={{ whiteSpace: "pre-line" }}
                  >
                    {invitation.fileError}
                  </Text>
                  {fileDialogOpens && <SpokenText parts={[fileErrorRef]} />}
                </>
              )}
            </div>
          </div>
          {withoutInvitation}
        </div>
        <p className={`${styles.sub} ${styles.small}`}>
          First time here? Follow the{" "}
          <NewTabLink inherit href={userGuideUrl()}>
            step-by-step instructions
          </NewTabLink>{" "}
          to run an exchange.
        </p>
        <p className={`${styles.sub} ${styles.small}`}>
          <Anchor
            inherit
            component="button"
            type="button"
            aria-disabled={exampleDataPending}
            onClick={exampleDataPending ? undefined : onExampleData}
          >
            See how it works with example data
          </Anchor>
          {exampleDataNote !== undefined && <>. {exampleDataNote}</>}
        </p>
        {exampleDataFailure}
        <div className={styles.howItWorks}>
          <h2 className={styles.lobbyHelpHeading}>How it works</h2>
          <p>
            {`Alcove encrypts the fields you match on and compares them using a method called private set intersection, so neither of you sees the other's records that don't match. ${howItRuns}`}
          </p>
        </div>
        <h2 className={styles.lobbyHelpHeading}>More options</h2>
        {otherWaysToRun}
        <p className={`${styles.sub} ${styles.small}`}>
          Have an exchange record to check? Open it on the{" "}
          <Anchor inherit component={Link} to="/verify">
            Verify an exchange record
          </Anchor>{" "}
          page.
        </p>
        {relayPointer !== undefined && (
          <p className={`${styles.sub} ${styles.small}`}>{relayPointer}</p>
        )}
      </main>
    </AppPage>
  );
}
