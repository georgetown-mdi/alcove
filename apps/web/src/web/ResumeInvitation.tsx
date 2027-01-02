import { useEffect, useId, useRef, useState } from "react";

import {
  Box,
  Button,
  FileButton,
  Group,
  PasswordInput,
  VisuallyHidden,
} from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  AFTER_EVERY_LINE_MS,
  fileDialogWaitMs,
  useSpokenAfterOthers,
} from "@components/useDeferredAnnouncement";
import {
  MAX_SIGNING_IDENTITY_FILE_BYTES,
  OVERSIZE_IDENTITY_FILE_MESSAGE,
  RESUME_IDENTITY_FILE_STEP,
  getSigningIdentity,
  loadExpectedSigningIdentityFile,
  resumeIdentityFailureMessage,
} from "@psi/signingIdentityStore";
import {
  RESUME_OTHER_IDENTITY_MESSAGE,
  RESUME_SIGNING_IDENTITY_MISSING_MESSAGE,
  resumeSigning,
} from "@psi/browserSigning";
import { TRANSPORT_RAIL_NOTES, isCliTransport } from "@psi/transportChooser";
import {
  TURN_PROVIDER_TOKEN_LABEL,
  runNeedsTurnToken,
  turnProviderTokenProblem,
} from "@psi/transport/providerTurn";
import {
  focusHeadingWhenGone,
  focusNotMovedFrom,
} from "@components/focusWhenGone";
import { BusyButton } from "@components/BusyButton";
import { DATA_FILE_ACCEPT } from "@components/csvIntake";
import { ErrorAfterLeavingField } from "@components/ErrorAfterLeavingField";
import { SpokenAlert } from "@components/SpokenAlert";
import { dateTimeLabel } from "@psi/formatting";
import styles from "@styles/app.module.css";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import {
  clearPendingInvitation,
  onInvitationExpiry,
  resumeFromChosenFile,
  usePendingInvitationRecord,
} from "@exchange/pendingInvitation";
import { TopBar } from "@exchange/TopBar";
import { WorkShell } from "@exchange/WorkShell";
import { downloadAcceptKit } from "@exchange/createFromSteps";
import { sftpSignInStep } from "@exchange/sftpSignIn";
import { timelineSteps } from "@exchange/exchangeRun";
import { useBeforeUnloadPrompt } from "@exchange/useUnloadGuard";

import { SftpSignInFields } from "./SftpSignInFields";
import { TURN_PROVIDER_TOKEN_RESUMED } from "./TurnProviderFields";
import { WebInviterExchangeSection } from "./WebInviterExchangeSection";
import { useWebInviterExchange } from "./useWebInviterExchange";

import type { AlertContent } from "@components/csvIntake";
import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { GeneratedInvitation } from "@psi/invitation";
import type { HostedSftpRunState } from "@exchange/hostedSftpRun";
import type { PendingInvitation } from "@exchange/pendingInvitation";
import type { ResumeSigning } from "@psi/browserSigning";
import type { SftpSignIn } from "@exchange/sftpSignIn";

/**
 * The offer, on the inviter's file step, to wait again on an invitation this
 * tab created before a reload: the partner's link still works for as long as
 * the invitation does, so choosing the same file again listens on it. The
 * file must have the columns, in order, and the number of rows of the file
 * the invitation was created from. An invitation created to sign its receipt
 * resumes signing with the same identity. Where that identity is no longer in
 * this browser, the offer says so in place of the file choice and takes that
 * identity's file, matched by certificate fingerprint and stored as the
 * signed-receipt card's load stores it; a file holding another identity
 * stores nothing. An invitation whose own relay names a Cloudflare TURN key
 * takes its API token again before the file, and one over SFTP the password or
 * private key file it signs in with. When the invitation expires, the offer
 * removes the kept entry and gives way to a sentence saying so.
 */
export function ResumeInvitationOffer({
  pending,
  turnToken,
  onTurnTokenChange,
  sftpSignIn,
  onSftpSignInChange,
  onResume,
  onExpired,
  onDiscard,
}: {
  pending: PendingInvitation;
  /** The API token typed for the TURN key the invitation's run mints from,
   * which the kept entry does not hold. */
  turnToken: string;
  onTurnTokenChange: (token: string) => void;
  /** What the invitation's SFTP run signs in with, which the kept entry does
   * not hold. */
  sftpSignIn: SftpSignIn;
  onSftpSignInChange: (signIn: SftpSignIn) => void;
  /** Run the invitation on the file chosen again, signing with `signer`
   * where it is defined. */
  onResume: (
    invitation: GeneratedInvitation,
    signer: BrowserSigningIdentity | undefined,
  ) => void;
  /** Drop what was typed or opened for the invitation, which has expired. */
  onExpired: () => void;
  onDiscard: () => void;
}) {
  const headingId = useId();
  const [reading, setReading] = useState(false);
  const [alert, setAlert] = useState<AlertContent>();
  const [expired, setExpired] = useState(false);
  const [signing, setSigning] = useState<ResumeSigning>();
  const [loadingIdentity, setLoadingIdentity] = useState(false);
  const [identityRefusal, setIdentityRefusal] = useState<{
    title?: string;
    message: string;
  }>();
  const [loadedIdentityName, setLoadedIdentityName] = useState<string>();
  const loadedIdentityText =
    loadedIdentityName === undefined ? "" : `Loaded "${loadedIdentityName}".`;
  // After the move of the focus below, which would cut it off.
  const spokenLoadedIdentity = useSpokenAfterOthers(
    loadedIdentityText,
    AFTER_EVERY_LINE_MS,
  );
  const identityChosenAt = useRef<number>(undefined);
  const resetIdentityChoice = useRef<() => void>(null);
  const chooseFileButton = useRef<HTMLButtonElement>(null);
  const secretField = useRef<HTMLElement>(null);
  const takeSecretField = (node: HTMLElement | null) => {
    secretField.current = node;
  };
  const { fileName, signingFingerprint } = pending;
  const sftpServer = pending.hostedSftp?.connection.server;
  const { expires, ownRelay } = pending.invitation;
  const turnKeyId = runNeedsTurnToken(pending.invitation)
    ? ownRelay?.provider?.keyId
    : undefined;
  const tokenProblem =
    turnKeyId === undefined ? undefined : turnProviderTokenProblem(turnToken);
  const secretMissing =
    tokenProblem !== undefined ||
    (sftpServer !== undefined && sftpSignInStep(sftpSignIn) !== undefined);

  useEffect(() => {
    if (loadedIdentityName === undefined) return;
    const timer = setTimeout(() => {
      // The pressed button stays in its place as "Choose file again".
      if (!focusNotMovedFrom(chooseFileButton.current)) return;
      if (secretMissing) secretField.current?.focus();
      else chooseFileButton.current?.focus();
    }, fileDialogWaitMs(identityChosenAt.current));
    return () => clearTimeout(timer);
    // On the load alone: typing the secret must not move the focus.
  }, [loadedIdentityName]);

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
        onExpired();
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
        onExpired();
        return;
      }
      if (outcome.kind === "not-loaded") {
        setAlert({
          title: "The file could not be read",
          message: outcome.message,
        });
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

  async function loadIdentityFile(file: File | null) {
    if (file === null || signingFingerprint === undefined) return;
    identityChosenAt.current = performance.now();
    resetIdentityChoice.current?.();
    if (file.size > MAX_SIGNING_IDENTITY_FILE_BYTES) {
      setIdentityRefusal({
        title: "The signing key was not added",
        message: `${OVERSIZE_IDENTITY_FILE_MESSAGE} ${RESUME_IDENTITY_FILE_STEP}`,
      });
      return;
    }
    setIdentityRefusal(undefined);
    setLoadingIdentity(true);
    try {
      let source: string;
      try {
        source = await file.text();
      } catch {
        setIdentityRefusal({
          title: "The signing key was not added",
          message:
            "This browser could not read that file. Choose it again, or " +
            "discard the invitation.",
        });
        return;
      }
      const loaded = await loadExpectedSigningIdentityFile(
        source,
        signingFingerprint,
      );
      if (loaded.kind === "other-identity") {
        setIdentityRefusal({ message: RESUME_OTHER_IDENTITY_MESSAGE });
        return;
      }
      setSigning({ kind: "signed", identity: loaded.identity });
      setLoadedIdentityName(loaded.identity.name);
    } catch (error) {
      setIdentityRefusal({
        title: "The signing key was not added",
        message: resumeIdentityFailureMessage(error),
      });
    } finally {
      setLoadingIdentity(false);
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
      {loadedIdentityText !== "" && (
        <p className={styles.small}>{loadedIdentityText}</p>
      )}
      <VisuallyHidden role="status">{spokenLoadedIdentity}</VisuallyHidden>
      {turnKeyId !== undefined && !identityMissing && (
        <>
          <p className={styles.small}>
            This invitation uses your Cloudflare TURN key{" "}
            <span className={styles.mono}>{turnKeyId}</span>. Enter its API
            token before you choose the file.
          </p>
          <ErrorAfterLeavingField
            input={PasswordInput}
            ref={takeSecretField}
            label={TURN_PROVIDER_TOKEN_LABEL}
            description={TURN_PROVIDER_TOKEN_RESUMED}
            autoComplete="off"
            visibilityToggleFocusable
            value={turnToken}
            // The line above asks for the token, so an empty one is no error.
            error={turnToken === "" ? undefined : tokenProblem}
            mb="sm"
            onChange={(event) => onTurnTokenChange(event.currentTarget.value)}
          />
        </>
      )}
      {sftpServer !== undefined && !identityMissing && (
        <>
          <p className={styles.small}>
            This invitation uses the SFTP server{" "}
            <span className={styles.mono}>
              {sanitizeForDisplay(sftpServer.host)}
            </span>{" "}
            with the username{" "}
            <span className={styles.mono}>
              {sanitizeForDisplay(sftpServer.username ?? "")}
            </span>
            . Enter the password or choose your private key file again, then
            choose your CSV file.
          </p>
          <Box mb="sm">
            <SftpSignInFields
              firstRef={takeSecretField}
              signIn={sftpSignIn}
              onChange={onSftpSignInChange}
            />
          </Box>
        </>
      )}
      <Group>
        {identityMissing ? (
          <FileButton
            accept="application/json,.json"
            onChange={(file) => void loadIdentityFile(file)}
            resetRef={resetIdentityChoice}
            disabled={loadingIdentity}
          >
            {(props) => (
              <BusyButton {...props} busy={loadingIdentity}>
                Load signing key file
              </BusyButton>
            )}
          </FileButton>
        ) : (
          <FileButton
            accept={DATA_FILE_ACCEPT}
            onChange={(file) => void readChosenFile(file)}
            disabled={signing === undefined || secretMissing}
            inputProps={{ "aria-label": `Choose ${fileName} again` }}
          >
            {(props) => (
              <BusyButton
                {...props}
                ref={chooseFileButton}
                busy={reading}
                disabled={signing === undefined || secretMissing}
              >
                Choose file again
              </BusyButton>
            )}
          </FileButton>
        )}
        <Button
          variant="default"
          ref={focusHeadingWhenGone}
          disabled={reading || loadingIdentity}
          onClick={onDiscard}
        >
          Discard invitation
        </Button>
      </Group>
      {identityMissing && identityRefusal !== undefined && (
        <SpokenAlert
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title={identityRefusal.title}
          mt="sm"
        >
          {identityRefusal.message}
        </SpokenAlert>
      )}
      <p className={styles.small}>
        Discarding it means your partner&apos;s link will not connect. You can
        then create a new invitation below.
      </p>
      {alert !== undefined && (
        <SpokenAlert
          color="error"
          icon={<IconAlertCircle aria-hidden />}
          title={alert.title}
          mt="sm"
        >
          {alert.message}
        </SpokenAlert>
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
        <BusyButton
          variant="default"
          busy={checking}
          onClick={() => void checkAgain()}
        >
          Check again
        </BusyButton>
      </Group>
    </section>
  );
}

/**
 * In place of the offer, on the inviter's file step, where the invitation
 * this tab kept was removed because a relay url it lists is not valid
 * (`offerPendingInvitation`): it cannot be waited on, so this says why and
 * points to a new one.
 */
export function ResumeInvitationDropped() {
  const headingId = useId();
  return (
    <section className={styles.callout} aria-labelledby={headingId}>
      <h2 id={headingId}>Your earlier invitation was removed</h2>
      <p className={styles.small}>
        The invitation this tab was waiting on lists a relay server url that is
        not valid, so it cannot be waited on again. Create a new invitation
        below and send it to your partner in place of the earlier one.
      </p>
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
  turnToken,
  onTurnTokenChange,
  hostedSftp,
  onLeave,
}: {
  invitation: GeneratedInvitation;
  inviterName: string;
  fileName: string;
  csvDelimiter?: string;
  /** The identity the invitation was created to sign its receipt with;
   * absent, the run signs none. */
  signer?: BrowserSigningIdentity;
  /** The API token typed for the TURN key the invitation names. */
  turnToken: string;
  onTurnTokenChange: (token: string) => void;
  /** The SFTP run the invitation is over; absent where it is over WebRTC. */
  hostedSftp?: HostedSftpRunState;
  /** Leave this run for a fresh setup. */
  onLeave: () => void;
}) {
  const transport = hostedSftp === undefined ? "browser" : "sftp";
  const retainFiles = hostedSftp?.run?.connection.options?.retainFiles === true;
  const endpoint = invitation.connectionEndpoint;
  const [username, setUsername] = useState(
    hostedSftp?.run?.connection.server.username ?? "",
  );
  const {
    run,
    outputs,
    failure,
    runRecord,
    warnings,
    notices,
    listeningUntil,
    tryAgain,
  } = useWebInviterExchange({
    invitation,
    inviterName,
    channel: transport,
    options: { retainFiles, locklessRendezvous: retainFiles },
    ...(hostedSftp?.run !== undefined ? { hostedSftp: hostedSftp.run } : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(signer !== undefined ? { signer: signer.handle } : {}),
    turnToken: { token: turnToken, dropToken: () => onTurnTokenChange("") },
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
      ...(hostedSftp?.run !== undefined ? { hostedSftp: hostedSftp.run } : {}),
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
          transportNote={TRANSPORT_RAIL_NOTES[transport]}
        />
      }
    >
      <WebInviterExchangeSection
        invitation={invitation}
        inviterName={inviterName}
        run={run}
        outputs={outputs}
        failure={failure}
        runRecord={runRecord}
        warnings={warnings}
        notices={notices}
        partnerAcceptsByCli={isCliTransport(transport)}
        {...(endpoint?.channel === "sftp"
          ? {
              onDownloadAcceptKit: () => {
                const { relayUrl: _relay, ...located } = endpoint;
                downloadAcceptKit({
                  endpoint: located,
                  retainFiles,
                  locklessRendezvous: retainFiles,
                });
              },
            }
          : {})}
        listeningUntil={listeningUntil}
        resumableAfterReload
        resumed
        {...(runNeedsTurnToken(invitation)
          ? {
              runSecret: {
                kind: "turn-token",
                value: turnToken,
                onChange: onTurnTokenChange,
              },
            }
          : {})}
        {...(hostedSftp !== undefined
          ? {
              runSecret: {
                kind: "sftp-sign-in",
                value: hostedSftp.signIn,
                onChange: hostedSftp.setSignIn,
                username: {
                  value: username,
                  onChange: (typed) => {
                    setUsername(typed);
                    hostedSftp.setUsername(typed);
                  },
                },
              },
              serverRefusalNotice: hostedSftp.serverRefusalNotice,
            }
          : {})}
        onTryAgain={tryAgain}
        onStartOver={onLeave}
        onAbandon={() => undefined}
      />
      {hostedSftp?.hostKeyDialog}
    </WorkShell>
  );
}
