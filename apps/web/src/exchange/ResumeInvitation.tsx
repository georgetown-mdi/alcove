import { useEffect, useId, useState } from "react";

import { Alert, Button, FileButton, Group } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import {
  RESUME_SIGNING_IDENTITY_MISSING_MESSAGE,
  resumeSigning,
} from "@psi/browserSigning";
import { alertRoleFor } from "@theme";
import { dateTimeLabel } from "@psi/formatting";
import { getSigningIdentity } from "@psi/signingIdentityStore";
import styles from "@styles/app.module.css";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import {
  clearPendingInvitation,
  onInvitationExpiry,
  resumeFromChosenFile,
  usePendingInvitationRecord,
} from "./pendingInvitation";
import { InviterExchangeSection } from "./InviterExchangeSection";
import { TopBar } from "./TopBar";
import { WorkShell } from "./WorkShell";
import { timelineSteps } from "./exchangeRun";
import { useBeforeUnloadPrompt } from "./useUnloadGuard";
import { useInviterExchange } from "./useInviterExchange";

import type { AlertContent } from "@components/csvIntake";
import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { GeneratedInvitation } from "@psi/invitation";
import type { PendingInvitation } from "./pendingInvitation";
import type { ResumeSigning } from "@psi/browserSigning";

/**
 * The offer, on the inviter's file step, to wait again on an invitation this
 * tab created before a reload: the partner's link still works for as long as
 * the invitation does, so choosing the same file again listens on it. The
 * file must have the columns, in order, and the number of rows of the file
 * the invitation was created from. An invitation created to sign its receipt
 * resumes signing with the same identity, and where that identity is no
 * longer in this browser the offer says so in place of the file choice. When
 * the invitation expires, the offer removes the kept entry and gives way to a
 * sentence saying so.
 */
export function ResumeInvitationOffer({
  pending,
  onResume,
  onDiscard,
}: {
  pending: PendingInvitation;
  /** Run the invitation on the file chosen again, signing with `signer`
   * where it is defined. */
  onResume: (
    invitation: GeneratedInvitation,
    signer: BrowserSigningIdentity | undefined,
  ) => void;
  onDiscard: () => void;
}) {
  const headingId = useId();
  const [reading, setReading] = useState(false);
  const [alert, setAlert] = useState<AlertContent>();
  const [expired, setExpired] = useState(false);
  const [signing, setSigning] = useState<ResumeSigning>();
  const { fileName, signingFingerprint } = pending;
  const { expires } = pending.invitation;

  useEffect(() => {
    let cancelled = false;
    setSigning(undefined);
    void resumeSigning(signingFingerprint, getSigningIdentity).then(
      (resolved) => {
        if (!cancelled) setSigning(resolved);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [signingFingerprint]);

  useEffect(
    () =>
      onInvitationExpiry(expires, () => {
        clearPendingInvitation();
        setExpired(true);
      }),
    [expires],
  );

  async function readChosenFile(file: File | null) {
    if (file === null) return;
    if (signing === undefined || signing.kind === "identity-missing") return;
    setReading(true);
    setAlert(undefined);
    try {
      const outcome = await resumeFromChosenFile(pending, file);
      if (outcome.kind === "resumed") {
        onResume(
          outcome.invitation,
          signing.kind === "signed" ? signing.identity : undefined,
        );
        return;
      }
      if (outcome.kind === "expired") {
        setExpired(true);
        return;
      }
      setAlert(
        outcome.kind === "unreadable"
          ? {
              title: "The file could not be read",
              message:
                "Alcove could not read this file as a CSV. Choose " +
                `${fileName}, the file the invitation was created from, or ` +
                "discard the invitation and create a new one.",
            }
          : {
              title: "This file does not match the invitation",
              message:
                `The invitation was created from ${fileName}, and this ` +
                "file's columns or number of rows differ from it. Choose " +
                "the file with the same columns, in the same order, and the " +
                "same number of rows, or discard the invitation and create " +
                "a new one.",
            },
      );
    } finally {
      setReading(false);
    }
  }

  const identityMissing = signing?.kind === "identity-missing";

  if (expired)
    return (
      <p className={styles.callout} role="status">
        Your earlier invitation has expired, so your partner&apos;s link will
        not connect. Create a new invitation below.
      </p>
    );

  return (
    <section className={styles.callout} aria-labelledby={headingId}>
      <h2 id={headingId}>Your invitation is still open</h2>
      <p className={styles.small}>
        You created an invitation your partner can accept until{" "}
        <span className={styles.mono}>
          {dateTimeLabel(new Date(pending.invitation.expires))}
        </span>
        {identityMissing ? (
          "."
        ) : (
          <>
            . To wait for your partner again, choose the file you created it
            from, <span className={styles.mono}>{fileName}</span>. It must have
            the same columns, in the same order, and the same number of rows.
          </>
        )}
      </p>
      {identityMissing && (
        <p className={styles.small}>
          {RESUME_SIGNING_IDENTITY_MISSING_MESSAGE}
        </p>
      )}
      <Group>
        {!identityMissing && (
          <FileButton
            accept=".csv,text/csv"
            onChange={(file) => void readChosenFile(file)}
            disabled={signing === undefined}
            inputProps={{ "aria-label": `Choose ${fileName} again` }}
          >
            {(props) => (
              <Button
                {...props}
                loading={reading}
                disabled={signing === undefined}
              >
                Choose the file again
              </Button>
            )}
          </FileButton>
        )}
        <Button variant="default" disabled={reading} onClick={onDiscard}>
          Discard the invitation
        </Button>
      </Group>
      <p className={styles.small}>
        Discarding it means your partner&apos;s link will not connect. You can
        then create a new invitation below.
      </p>
      {alert !== undefined && (
        <Alert
          color="error"
          role={alertRoleFor("error")}
          icon={<IconAlertCircle aria-hidden />}
          title={alert.title}
          mt="sm"
        >
          {alert.message}
        </Alert>
      )}
    </section>
  );
}

/**
 * In place of the offer, on the inviter's file step, where another tab of this
 * browser -- a duplicate of this one -- keeps or offers the same invitation:
 * one tab waits on it, so this one points there, and checks again on request.
 */
export function ResumeInvitationElsewhere({
  onCheckAgain,
}: {
  /** Look again for the invitation; settles once the look is done. */
  onCheckAgain: () => Promise<void>;
}) {
  const headingId = useId();
  const [checking, setChecking] = useState(false);
  async function checkAgain() {
    setChecking(true);
    try {
      await onCheckAgain();
    } finally {
      setChecking(false);
    }
  }
  return (
    <section className={styles.callout} aria-labelledby={headingId}>
      <h2 id={headingId}>Your invitation is open in another tab</h2>
      <p className={styles.small}>
        Another tab in this browser has the invitation you created open, so this
        tab does not offer to wait on it. Continue in that tab. To wait on it
        here instead, close that tab and choose Check again, or create a new
        invitation below.
      </p>
      <Group>
        <Button
          variant="default"
          loading={checking}
          onClick={() => void checkAgain()}
        >
          Check again
        </Button>
      </Group>
    </section>
  );
}

/**
 * The run on an invitation the operator chose to wait on again after a
 * reload: the inviter's share, run, and completion screens for that
 * invitation alone. Its setup steps are not restored, so leaving the run --
 * starting over, or choosing a fresh invitation -- returns to them empty.
 */
export function ResumedInvitationRun({
  invitation,
  inviterName,
  fileName,
  csvDelimiter,
  signer,
  onLeave,
}: {
  invitation: GeneratedInvitation;
  inviterName: string;
  fileName: string;
  csvDelimiter?: string;
  /** The identity the invitation was created to sign its receipt with;
   * absent, the run signs none. */
  signer?: BrowserSigningIdentity;
  /** Leave this run for a fresh setup. */
  onLeave: () => void;
}) {
  const {
    run,
    outputs,
    failure,
    runRecord,
    warnings,
    listeningUntil,
    tryAgain,
  } = useInviterExchange({
    invitation,
    inviterName,
    channel: "browser",
    inputSource: undefined,
    sftpConfigured: false,
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(signer !== undefined ? { signer: signer.handle } : {}),
  });
  usePendingInvitationRecord({
    invitation,
    context: {
      inviterName,
      fileName,
      ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
      ...(signer !== undefined
        ? { signingFingerprint: signer.fingerprint }
        : {}),
    },
    outputs,
    failure,
  });
  useBeforeUnloadPrompt(outputs === undefined && failure === undefined);
  useAppShellUpdateHold(
    true,
    outputs === undefined && failure === undefined ? "run" : "results",
  );

  return (
    <WorkShell
      topBar={
        <TopBar
          navLabel="Exchange progress"
          steps={timelineSteps(run)}
          transportNote="Browser"
        />
      }
    >
      <InviterExchangeSection
        invitation={invitation}
        inviterName={inviterName}
        run={run}
        outputs={outputs}
        failure={failure}
        runRecord={runRecord}
        warnings={warnings}
        partnerAcceptsByCli={false}
        serverJob={false}
        jobId={undefined}
        reattached={undefined}
        reattaching={false}
        listeningUntil={listeningUntil}
        resumableAfterReload
        resumed
        onTryAgain={tryAgain}
        onStartOver={onLeave}
        onReviewAppliedTerms={onLeave}
        onAbandon={() => undefined}
      />
    </WorkShell>
  );
}
