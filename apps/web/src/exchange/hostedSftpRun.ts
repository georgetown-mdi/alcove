/**
 * A one-off browser SFTP run on the hosted build, on either side of the
 * invitation: the connection typed for it, the relay it dials, the password or
 * key held in memory for the run, and the server key a person confirmed, kept in
 * this page's memory for later attempts on the same invitation
 * (docs/spec/SFTP_CONNECTION.md, The browser SFTP path).
 */

import { useState } from "react";

import { DEFAULT_PEER_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";

import {
  PARTNER_FILE_TOO_OLD_RUN_NOTICE,
  PARTNER_RUN_ENDED_ACCEPTING_RUN_NOTICE,
  PARTNER_RUN_ENDED_RUN_NOTICE,
} from "@psi/runWarnings";
import { establishBrowserHostKeyTrust } from "@psi/transport/browserSsh/browserHostKeyTrust";
import { invitationUsable } from "@psi/formatting";
import { serverRefusalRetry } from "@psi/transport/serverRefusalRetry";
import { sftpReconnectNotices } from "@psi/transport/sftpReconnectNotice";
import { untilAborted } from "@psi/untilAborted";
import { withRunPeerWait } from "@psi/transport/sftpRunPeerWait";

import { NO_SFTP_SIGN_IN, emptySftpSignIn, sftpCredential } from "./sftpSignIn";
import { keptSftpRunRecord } from "./keptSftpRuns";
import { useHostKeyConfirmation } from "./HostKeyConfirmDialog";
import { useServerRefusalNotice } from "./ServerRefusalNotice";

import type { BrowserHostKeyTrustDeps } from "@psi/transport/browserSsh/browserHostKeyTrust";
import type { OnServerRefusalWait } from "@psi/transport/serverRefusalRetry";
import type { PersonSshCredential } from "@psi/transport/browserSsh/browserSshClient";
import type { ReactElement } from "react";
import type { RunConnection } from "@psi/transport/runConnection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { SftpSignIn } from "./sftpSignIn";

/** What a confirmed server key is kept for. */
export interface ConfirmedHostKeyScope {
  /** The invitation the run belongs to, compared by identity. */
  invitation: object;
  /** The invitation's expiry; past it, the key is not recalled. */
  expires: string | undefined;
  relayUrl: string;
  connection: SFTPConnectionConfig;
}

function connectionKey(scope: ConfirmedHostKeyScope): string {
  const {
    host,
    port,
    path,
    inboundPath,
    outboundPath,
    username,
    hostKeyFingerprint,
  } = scope.connection.server;
  return JSON.stringify([
    scope.relayUrl,
    host,
    port,
    path,
    inboundPath,
    outboundPath,
    username,
    hostKeyFingerprint,
  ]);
}

/**
 * The one server key confirmed in this page, for the invitation, relay and
 * connection it was confirmed under. It is never written to storage, so it
 * goes when the page closes; a different invitation, relay or connection, or
 * the invitation's expiry, drops it.
 */
export class ConfirmedHostKeyMemory {
  #kept: { invitation: object; key: string; fingerprint: string } | undefined;

  /** The fingerprint kept for `scope`, or undefined where none is. */
  recall(
    scope: ConfirmedHostKeyScope,
    now: Date = new Date(),
  ): string | undefined {
    const kept = this.#kept;
    if (
      kept === undefined ||
      kept.invitation !== scope.invitation ||
      kept.key !== connectionKey(scope) ||
      (scope.expires !== undefined && !invitationUsable(scope.expires, now))
    ) {
      this.#kept = undefined;
      return undefined;
    }
    return kept.fingerprint;
  }

  /** Keep `fingerprint` for `scope`, replacing any key kept before. */
  keep(scope: ConfirmedHostKeyScope, fingerprint: string): void {
    this.#kept = {
      invitation: scope.invitation,
      key: connectionKey(scope),
      fingerprint,
    };
  }
}

/** A {@link ConfirmedHostKeyMemory} that lasts as long as the component. */
function useConfirmedHostKeyMemory(): ConfirmedHostKeyMemory {
  const [memory] = useState(() => new ConfirmedHostKeyMemory());
  return memory;
}

/**
 * Raised where a hosted SFTP run would connect at or after its invitation's
 * expiry. The cause is the server's refusal where the next try would come too
 * late; with no cause, the invitation has expired.
 */
export class InvitationExpiresBeforeSignInError extends Error {
  constructor(refusal?: unknown) {
    super(
      "the invitation expires before this run can connect to the SFTP server",
      refusal === undefined ? undefined : { cause: refusal },
    );
    this.name = "InvitationExpiresBeforeSignInError";
  }
}

/** What a hosted SFTP run connects with, read each time a run starts. */
export interface HostedSftpRun {
  /** The SFTP connection, with no credential in it. */
  connection: SFTPConnectionConfig;
  /** The SFTP relay the run dials. */
  relayUrl: string;
  /** Whether the accepting person entered that relay for this exchange, rather
   * than the invitation naming it. */
  relayEntered?: boolean;
  /** What this run signs in with, held in memory only. */
  signIn: SftpSignIn;
  /** Drops the typed password or the opened key, and {@link signedInWith}.
   * Called beside the update that records the run's failure, so the render that
   * first shows it has neither left to retry with. */
  dropSignIn: () => void;
  /** Drops the typed password or the opened key alone. Called beside the update
   * that records the run's outputs. */
  dropTypedSignIn: () => void;
  /** Drops {@link signedInWith} alone. Called as another run starts, and once
   * a finished run's save is not offered. */
  dropSignedInWith: () => void;
  /** What the run signed in with, for the save to keep: a finished run holds it
   * only while its screen offers the save (`useFinishedRunSecrets`). */
  signedInWith?: PersonSshCredential | undefined;
  /** Whether the page shows the run's own screen, which offers to save the
   * exchange once the run finishes. Absent where it offers no save. */
  saveOffered?: boolean;
  /** Asks the operator whether to trust a server key seen for the first
   * time. */
  confirmPresentedKey: BrowserHostKeyTrustDeps["confirmPresentedKey"];
  /** Shows the wait before the run connects again to a server that refused
   * the relay's connection. */
  onServerRefusalWait: OnServerRefusalWait;
  /** The server key confirmed in this page, if any. */
  confirmedKeys: ConfirmedHostKeyMemory;
  /** Takes the connection a run signed in over, pinned to the server key it
   * checked, and what it signed in with, which a saved exchange keeps. */
  onSignedIn?: (
    connection: SFTPConnectionConfig,
    credential: PersonSshCredential,
  ) => void;
}

/** The connection and relay a run is started on. */
export type CommittedHostedSftp = Pick<
  HostedSftpRun,
  "connection" | "relayUrl" | "relayEntered"
>;

/** `committed` signing in as the account `typed` names, and otherwise as it
 * was. */
function withUsername(
  committed: CommittedHostedSftp,
  typed: string,
): CommittedHostedSftp {
  const { connection } = committed;
  const username = typed.trim();
  return connection.server.username === username
    ? committed
    : {
        ...committed,
        connection: {
          ...connection,
          server: { ...connection.server, username },
        },
      };
}

/** What {@link useHostedSftpRun} holds of a page's hosted SFTP run. */
export interface HostedSftpRunState {
  signIn: SftpSignIn;
  setSignIn: (signIn: SftpSignIn) => void;
  /** Drops the typed password or the opened key, and {@link signedInWith}, and
   * keeps the choice between the two. */
  dropSignIn: () => void;
  /** Fixes the connection and relay as they stand, so an edit made later
   * cannot redirect a run already going. */
  commit: (committed: CommittedHostedSftp | undefined) => void;
  /** Takes the username typed after a refused sign-in, for the next run. */
  setUsername: (typed: string) => void;
  /** What the exchange runs on; undefined until a commit. */
  run: HostedSftpRun | undefined;
  /** The connection the run signed in over, pinned to the key it checked, for
   * the save to keep. */
  signedIn: SFTPConnectionConfig | undefined;
  /** What the run signed in with, until it is dropped. */
  signedInWith: PersonSshCredential | undefined;
  hostKeyDialog: ReactElement;
  serverRefusalNotice: ReactElement;
}

/**
 * A page's hosted SFTP run: what it signs in with, and what the run was started
 * on. The password or the key is kept only in this state. It is dropped when the run fails, so a retry asks for it again,
 * and once the run finishes, but for what the offer to save the exchange can
 * keep. The run reads it each time it starts.
 */
export function useHostedSftpRun(): HostedSftpRunState {
  const [signIn, setSignIn] = useState(NO_SFTP_SIGN_IN);
  const [signedInWith, setSignedInWith] = useState<PersonSshCredential>();
  const dropTypedSignIn = () =>
    setSignIn(({ method }) => emptySftpSignIn(method));
  const dropSignedInWith = () => setSignedInWith(undefined);
  const dropSignIn = () => {
    dropTypedSignIn();
    dropSignedInWith();
  };
  const [committed, setCommitted] = useState<CommittedHostedSftp>();
  const [signedIn, setSignedIn] = useState<SFTPConnectionConfig>();
  const { confirmPresentedKey, dialog: hostKeyDialog } = useHostKeyConfirmation(
    committed?.relayEntered,
  );
  const { onServerRefusalWait, notice: serverRefusalNotice } =
    useServerRefusalNotice();
  const confirmedKeys = useConfirmedHostKeyMemory();
  const run: HostedSftpRun | undefined =
    committed === undefined
      ? undefined
      : {
          ...committed,
          signIn,
          dropSignIn,
          dropTypedSignIn,
          dropSignedInWith,
          signedInWith,
          confirmPresentedKey,
          onServerRefusalWait,
          confirmedKeys,
          onSignedIn: (connection, credential) => {
            setSignedIn(connection);
            setSignedInWith(credential);
          },
        };
  return {
    signIn,
    setSignIn,
    dropSignIn,
    commit: setCommitted,
    setUsername: (typed) =>
      setCommitted((current) => current && withUsername(current, typed)),
    run,
    signedIn,
    signedInWith,
    hostKeyDialog,
    serverRefusalNotice,
  };
}

/** What {@link openHostedSftpRun} takes beside the run and its invitation. */
export interface HostedSftpRunOptions {
  signal: AbortSignal;
  /** Shows the person at the page a notice about the run. */
  onRunNotice: (message: string) => void;
  /** Shows a line about the run that asks nothing of the person. */
  onRunInformation?: (message: string) => void;
  /** Takes back a notice or line that no longer describes the run. */
  onRunNoticeWithdrawn?: (message: string) => void;
  /** Takes the time the wait for the partner ends. */
  onWaitUntil?: (until: Date) => void;
  /** This run accepts the invitation, so it meets the inviter's waiting file
   * however old it is. */
  accepting?: boolean;
}

/**
 * Open a hosted SFTP run's connection: use the key confirmed earlier on this
 * invitation where one is kept, otherwise check the server's key with the
 * operator and keep it on a yes, then sign in with the typed password or the
 * opened key and meet the partner in the exchange's folders. The wait for the
 * partner ends at the file-sync peer wait or the invitation's expiry, whichever
 * is first. A server that refuses the relay's connection at either dial is
 * tried again (`serverRefusalRetry`). It first waits for the close of the run
 * before it in the same folder, which shows its failure while its close still
 * writes there, and clears what that run left (`keptSftpRunRecord`). The SSH
 * client loads here, on the first SFTP run.
 *
 * @throws {InvitationExpiresBeforeSignInError} in place of a dial that would
 *   start at or after the invitation's expiry.
 */
export async function openHostedSftpRun(
  hosted: HostedSftpRun,
  invitation: { basis: object; expires: string | undefined },
  {
    signal,
    onRunNotice,
    onRunInformation,
    onRunNoticeWithdrawn,
    onWaitUntil,
    accepting = false,
  }: HostedSftpRunOptions,
): Promise<RunConnection> {
  const credential = sftpCredential(hosted.signIn);
  const runRecord = await keptSftpRunRecord({
    connection: hosted.connection,
    relayUrl: hosted.relayUrl,
    accepting,
  });
  await untilAborted(runRecord.earlierClosed(), signal);
  const { openSftpRunConnection, browserSftpHostKeyProbe } =
    await import("@psi/transport/sftpRunConnection");
  const endpoint = { relayUrl: hosted.relayUrl, ...credential };
  const probe = browserSftpHostKeyProbe(endpoint);
  const dialing = serverRefusalRetry({
    signal,
    onWait: hosted.onServerRefusalWait,
    expiry: {
      expires: invitation.expires,
      expired: () => new InvitationExpiresBeforeSignInError(),
      expiresBeforeRetry: (refusal) =>
        new InvitationExpiresBeforeSignInError(refusal),
    },
  });
  const scope: ConfirmedHostKeyScope = {
    invitation: invitation.basis,
    expires: invitation.expires,
    relayUrl: hosted.relayUrl,
    connection: hosted.connection,
  };
  const kept = hosted.confirmedKeys.recall(scope);
  const { connection, newPin } = await establishBrowserHostKeyTrust(
    kept === undefined
      ? hosted.connection
      : {
          ...hosted.connection,
          server: { ...hosted.connection.server, hostKeyFingerprint: kept },
        },
    { attended: true },
    {
      probe: (unpinned) => dialing(() => probe(unpinned)),
      confirmPresentedKey: hosted.confirmPresentedKey,
    },
  );
  if (newPin !== undefined) hosted.confirmedKeys.keep(scope, newPin);
  signal.throwIfAborted();
  const onReconnect = sftpReconnectNotices(
    onRunInformation,
    onRunNoticeWithdrawn,
  );
  const opened = await dialing(() => {
    const waitUntil = Math.min(
      Date.now() + DEFAULT_PEER_TIMEOUT_MS,
      invitation.expires === undefined
        ? Infinity
        : Date.parse(invitation.expires),
    );
    onWaitUntil?.(new Date(waitUntil));
    return openSftpRunConnection({
      ...endpoint,
      connection: withRunPeerWait(
        connection,
        Math.max(1, waitUntil - Date.now()),
      ),
      signal,
      onReconnect,
      meetYoungestPartnerHello: accepting,
      onPartnerFileTooOld: () => onRunNotice(PARTNER_FILE_TOO_OLD_RUN_NOTICE),
      runRecord,
      onPartnerRunEnded: () =>
        onRunNotice(
          accepting
            ? PARTNER_RUN_ENDED_ACCEPTING_RUN_NOTICE
            : PARTNER_RUN_ENDED_RUN_NOTICE,
        ),
      onHostKeyRefusedAtClose: onRunNotice,
    });
  });
  if (!signal.aborted) hosted.onSignedIn?.(connection, credential);
  return opened;
}
