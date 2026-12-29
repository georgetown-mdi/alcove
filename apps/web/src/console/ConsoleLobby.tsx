import { useState } from "react";

import { Link, useNavigate } from "@tanstack/react-router";
import { Button } from "@mantine/core";

import {
  readConsoleInvitationFile,
  reviewConsoleInvitationPaste,
} from "@psi/jobClient/invitationFileClient";
import { INVITATION_BROWSE_PURPOSE } from "@alcove/console-job-api/mountBrowsePurpose";
import { addSampleInputs } from "@psi/jobClient/workInputClient";

import { Lobby } from "@exchange/Lobby";
import { NewTabLink } from "@components/NewTabLink";
import { SampleCsvLinks } from "@exchange/SampleCsvLinks";
import { StatusRegion } from "@components/StatusRegion";
import { afterRegionEmptied } from "@components/useDeferredAnnouncement";
import { invitationPasteReview } from "@exchange/invitationFile";
import styles from "@styles/app.module.css";
import { useLobbyInvitation } from "@exchange/useLobbyInvitation";

import { HOSTED_WEB_APP_ADDRESS } from "./signalingServerModel";
import { INVITATION_FILE_CHOOSER_TEXT } from "./invitationFileChooserText";
import { WorkingFolderCard } from "./WorkingFolderCard";
import { WorkingFolderFileChooser } from "./WorkingFolderFileChooser";
import { sampleInputsFailure } from "./ConsoleSampleData";

import type { ReactNode } from "react";

/**
 * The console start page's relay pointer: where a console sets a relay.
 */
const CONSOLE_RELAY_POINTER =
  "If using peer-to-peer, some workplace networks may block the connection. " +
  "Your IT team can give you a relay server address. To use it, create an " +
  "invitation, choose Over WebRTC, run here on its review step, and choose " +
  "Set a relay.";

/**
 * The console's start page ({@link Lobby}), at `/` and `/quick`: the shared page
 * with the working folder above it, the invitation file chosen from that folder,
 * and a third card for an exchange the two parties arranged out of band.
 */
export function ConsoleLobby({
  earlierExchange,
}: {
  /** The exchange an earlier visit left on the console, at `/` alone. */
  earlierExchange?: ReactNode;
}) {
  const navigate = useNavigate();
  // The console's CLI reviews a paste, as it does a file.
  const invitation = useLobbyInvitation(async (pasted, refuseDemoSiteLinks) =>
    invitationPasteReview(
      await reviewConsoleInvitationPaste(pasted),
      refuseDemoSiteLinks,
    ),
  );
  const [chosenFile, setChosenFile] = useState<string>();
  const [addingSamples, setAddingSamples] = useState(false);
  const [sampleFailure, setSampleFailure] = useState<string>();

  // The console reads no file in the browser, so it writes the sample into its
  // folder for the picker to list.
  async function addSamples() {
    setAddingSamples(true);
    setSampleFailure(undefined);
    const failure = sampleInputsFailure(
      await afterRegionEmptied(addSampleInputs()),
    );
    setAddingSamples(false);
    if (failure !== undefined) {
      setSampleFailure(failure);
      return;
    }
    void navigate({ to: "/exchange" });
  }

  return (
    <Lobby
      wide
      earlierExchange={earlierExchange}
      workingFolder={
        <WorkingFolderCard onChanged={() => window.location.assign("/")} />
      }
      invitation={invitation}
      invitationFileChooser={
        <WorkingFolderFileChooser
          purpose={INVITATION_BROWSE_PURPOSE}
          text={INVITATION_FILE_CHOOSER_TEXT}
          chosen={chosenFile}
          onChoose={(name) => {
            if (invitation.readingFile) return;
            setChosenFile(name);
            void invitation.reviewFile(readConsoleInvitationFile(name));
          }}
          onRefresh={() => {
            setChosenFile(undefined);
            invitation.clearFileError();
          }}
        />
      }
      withoutInvitation={
        <div className={styles.actionCard}>
          <h3>Skip the invitation</h3>
          <p className={`${styles.small} ${styles.sub}`}>
            Use an agreed server or shared folder, and run it together with your
            partner.
          </p>
          <p>
            <Button
              component={Link}
              to="/direct"
              variant="outline"
              aria-label="Start an exchange without an invitation"
            >
              Start
            </Button>
          </p>
        </div>
      }
      onExampleData={() => void addSamples()}
      exampleDataPending={addingSamples}
      exampleDataNote={
        <>
          This writes two sample files into your working folder and opens the
          invite screen, where you choose the first one. To run both sides,
          choose WebRTC when you create the invitation, then accept it in the{" "}
          <NewTabLink inherit href={HOSTED_WEB_APP_ADDRESS}>
            public Alcove web app
          </NewTabLink>{" "}
          with the second file.
        </>
      }
      exampleDataFailure={
        <>
          <StatusRegion>
            {sampleFailure !== undefined && (
              <p className={`${styles.sub} ${styles.small}`}>{sampleFailure}</p>
            )}
          </StatusRegion>
          {sampleFailure !== undefined && (
            <p className={`${styles.sub} ${styles.small}`}>
              You can <SampleCsvLinks /> and put it in your folder.
            </p>
          )}
        </>
      }
      howItRuns="This console runs the exchange itself, over an SFTP server, a shared folder, or WebRTC, reading your file from your working folder. Over WebRTC your partner can use the public Alcove web app to invite you or to accept your invitation."
      relayPointer={CONSOLE_RELAY_POINTER}
    />
  );
}
