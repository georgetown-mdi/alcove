import { useEffect, useState } from "react";

import { VisuallyHidden } from "@mantine/core";

import {
  clearPendingInvitation,
  offerPendingInvitation,
  usePendingInvitationRecord,
} from "@exchange/pendingInvitation";

import { useHostedSftpRun } from "@exchange/hostedSftpRun";

import {
  ResumeInvitationDropped,
  ResumeInvitationElsewhere,
  ResumeInvitationOffer,
  ResumedInvitationRun,
} from "./ResumeInvitation";

import type { GeneratedInvitation, InviterRunBasis } from "@psi/invitation";
import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { PendingInvitation } from "@exchange/pendingInvitation";
import type { ReactElement } from "react";

/** What is spoken once the kept invitation is discarded. */
export const INVITATION_DISCARDED =
  "The invitation was discarded. Your partner's link will not connect.";

/**
 * A hosted browser run keeps its invitation in this tab's session storage
 * while it can still be waited on, so a reload offers to wait on it again
 * rather than leave the partner holding a link nothing answers.
 */
export function useResumableInvitation({
  offered,
  invitation,
  onResumed,
  record,
}: {
  /** Whether the page offers an invitation kept earlier. */
  offered: boolean;
  /** What the page's run is on; from then on nothing kept earlier is
   * offered. */
  invitation: InviterRunBasis | undefined;
  /** Drop the SFTP sign-in and the TURN key's API token the page itself holds,
   * since the kept invitation's run takes the page's place. */
  onResumed: () => void;
  /** The page's own invitation to keep, and its run's outcome. */
  record: Parameters<typeof usePendingInvitationRecord>[0];
}): {
  /** What the file step shows of a kept invitation. */
  resumeNotices: ReactElement | undefined;
  /** The run of an invitation taken up again, shown in place of the page. */
  resumedRun: ReactElement | undefined;
} {
  const [pending, setPending] = useState<PendingInvitation>();
  const [pendingElsewhere, setPendingElsewhere] = useState(false);
  const [pendingDropped, setPendingDropped] = useState(false);
  const [discarded, setDiscarded] = useState(false);
  const [resumed, setResumed] = useState<{
    invitation: GeneratedInvitation;
    pending: PendingInvitation;
    signer: BrowserSigningIdentity | undefined;
  }>();
  // The API token of the TURN key a kept invitation names, typed again: the
  // kept entry holds the key id alone.
  const [resumeTurnToken, setResumeTurnToken] = useState("");
  // The sign-in of a kept SFTP invitation: the kept entry holds no
  // password or key.
  const hostedSftp = useHostedSftpRun();
  const dropSecrets = () => {
    setResumeTurnToken("");
    hostedSftp.dropSignIn();
  };
  useEffect(() => {
    if (!offered) return;
    let cancelled = false;
    void offerPendingInvitation(new Date()).then((offer) => {
      if (cancelled || offer === undefined) return;
      if (offer.kind === "offer") setPending(offer.pending);
      else if (offer.kind === "dropped-relay-url") setPendingDropped(true);
      else setPendingElsewhere(true);
    });
    return () => {
      cancelled = true;
    };
  }, [offered]);
  async function checkPendingInvitationAgain() {
    const offer = await offerPendingInvitation(new Date());
    if (offer?.kind === "open-elsewhere") return;
    setPendingElsewhere(false);
    if (offer?.kind === "offer") setPending(offer.pending);
    else if (offer?.kind === "dropped-relay-url") setPendingDropped(true);
  }
  useEffect(() => {
    if (invitation === undefined) return;
    setPending(undefined);
    setPendingElsewhere(false);
    setPendingDropped(false);
    dropSecrets();
  }, [invitation]);
  usePendingInvitationRecord(record);

  return {
    resumeNotices:
      invitation === undefined ? (
        <>
          <VisuallyHidden role="status">
            {discarded && INVITATION_DISCARDED}
          </VisuallyHidden>
          {pending !== undefined && (
            <ResumeInvitationOffer
              pending={pending}
              turnToken={resumeTurnToken}
              onTurnTokenChange={setResumeTurnToken}
              sftpSignIn={hostedSftp.signIn}
              onSftpSignInChange={hostedSftp.setSignIn}
              onResume={(resumedOne, signer) => {
                hostedSftp.commit(pending.hostedSftp);
                setResumed({ invitation: resumedOne, pending, signer });
                onResumed();
              }}
              onExpired={dropSecrets}
              onDiscard={() => {
                clearPendingInvitation();
                setPending(undefined);
                dropSecrets();
                setDiscarded(true);
              }}
            />
          )}
          {pendingElsewhere && (
            <ResumeInvitationElsewhere
              onCheckAgain={checkPendingInvitationAgain}
            />
          )}
          {pendingDropped && <ResumeInvitationDropped />}
        </>
      ) : undefined,
    resumedRun:
      resumed === undefined ? undefined : (
        <ResumedInvitationRun
          invitation={resumed.invitation}
          inviterName={resumed.pending.inviterName}
          fileName={resumed.pending.fileName}
          {...(resumed.pending.csvDelimiter !== undefined
            ? { csvDelimiter: resumed.pending.csvDelimiter }
            : {})}
          {...(resumed.signer !== undefined ? { signer: resumed.signer } : {})}
          turnToken={resumeTurnToken}
          onTurnTokenChange={setResumeTurnToken}
          {...(resumed.pending.hostedSftp !== undefined ? { hostedSftp } : {})}
          onLeave={() => {
            clearPendingInvitation();
            setPending(undefined);
            setResumed(undefined);
            hostedSftp.commit(undefined);
            dropSecrets();
          }}
        />
      ),
  };
}
