import { useState } from "react";

import { Button, Group, Stack } from "@mantine/core";

import { AllowedRelaysField } from "@components/AllowedRelaysField";
import { CREATED_INVITATION_ALLOWED_RELAYS_SCOPE } from "@psi/transport/relayRestriction";

import {
  availableTransports,
  transportChooserCopy,
} from "@psi/transportChooser";
import { browserSigningProblem } from "@psi/browserSigning";

import { CREATE_INVITATION_LABEL } from "@psi/inviterModel";
import styles from "@styles/app.module.css";

import {
  ReviewCreateSection,
  useTermsIdentity,
} from "@exchange/ReviewCreateSection";
import { ALLOWED_RELAYS_GUIDE_URL } from "@exchange/userGuide";
import { ExchangeFilesCard } from "@exchange/ExchangeFilesCard";
import { SPLIT_PAIR_RETAIN_LOCKED_REASON } from "@exchange/exchangeFilesModel";

import { DefaultRelayNotice } from "./DefaultRelayNotice";
import { ExchangeConnectionSettings } from "./ExchangeConnectionSettings";
import { HostedSftpConnectionFields } from "./HostedSftpConnectionFields";
import { SftpRelaySetting } from "./SftpRelaySetting";
import { SignedReceiptCard } from "./SignedReceiptCard";

import type {
  ConnectionSettingsText,
  ExchangeConnectionErrors,
} from "@recurring/managedConnectionSettingsModel";
import type {
  HostedSftpConnectionErrors,
  HostedSftpConnectionValues,
} from "@exchange/hostedSftpConnection";
import type {
  ReviewCreateGates,
  ReviewCreateStep,
} from "@exchange/ReviewCreateSection";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { ExchangeFilesDraft } from "@exchange/exchangeFilesModel";
import type { HeldReason } from "@psi/heldReason";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { SftpRelayRead } from "@psi/transport/sftpRelaySetting";
import type { SftpSignIn } from "@exchange/sftpSignIn";
import type { TurnKeyEntry } from "./ExchangeConnectionSettings";

/**
 * The web app's review step: {@link ReviewCreateSection} with the settings of a
 * run in this tab. Choosing SFTP shows this browser's SFTP relay and the
 * connection fields, for a run in this tab.
 */
export function WebReviewCreateSection({
  sftpSaveFilePreferred,
  exchangeFiles,
  separateFolders = false,
  onExchangeFiles,
  browserSigning,
  browserSigningFixed = false,
  onBrowserSigning,
  onUseCliForSftp,
  onRunHereForSftp,
  hostedSftp,
  allowedRelays,
  connectionSettings,
  ...step
}: ReviewCreateStep & {
  /** Whether the operator chose to run SFTP through their own command-line
   * tool (save-a-file) instead of in this tab. */
  sftpSaveFilePreferred: boolean;
  /** The operator's file-handling choices, of which an SFTP run in this tab
   * takes keeping the files alone. */
  exchangeFiles: ExchangeFilesDraft;
  /** Whether the SFTP connection set up here reads from one folder and writes
   * to another, which turns keeping every exchange file on for the run and
   * fixes that control, `exchangeFiles` keeping the operator's own choice. */
  separateFolders?: boolean;
  onExchangeFiles: (draft: ExchangeFilesDraft) => void;
  /** Whether a browser run signs a receipt, and with which identity: the
   * signed-receipt card, on the browser transport. */
  browserSigning?: BrowserSigningChoice;
  /** Whether the identity is fixed on what a minted invitation states, so the
   * card shows it and offers no change. */
  browserSigningFixed?: boolean;
  onBrowserSigning?: (choice: BrowserSigningChoice) => void;
  /** The operator chose the save-a-file alternative for SFTP. */
  onUseCliForSftp: () => void;
  /** The operator undid that choice to run SFTP in this tab. */
  onRunHereForSftp: () => void;
  /** What the step says first ({@link ReviewCreateSection}). */
  notice?: string | undefined;
  /** The SFTP run in this tab, shown in the SFTP card: the connection
   * fields, what it signs in with, and this browser's SFTP relay. Absent where SFTP
   * does not run in this tab. */
  hostedSftp?: {
    values: HostedSftpConnectionValues;
    errors: HostedSftpConnectionErrors;
    signIn: SftpSignIn;
    /** Why Create holds the run, naming the relay or the first field to
     * fill in or correct; undefined once all are set. */
    held: HeldReason | undefined;
    fixed: boolean;
    onChange: (change: Partial<HostedSftpConnectionValues>) => void;
    onSignInChange: (signIn: SftpSignIn) => void;
    onRelayChange: (setting: SftpRelayRead) => void;
  };
  /** The browser exchange's Allowed relays, shown in the browser transport
   * card: the text the field shows, its error, and whether it is fixed on the
   * list the press of Create took. A line the field refuses holds the create.
   * Absent where the field is not offered. */
  allowedRelays?: {
    value: string;
    error: string | undefined;
    fixed: boolean;
    onChange: (text: string) => void;
  };
  /** The browser exchange's Connection settings, shown in the browser
   * transport card: the values the fields show, their errors, and whether they
   * are fixed on what a created invitation took. A value a field refuses
   * holds the create. Absent where they are not offered. */
  connectionSettings?: {
    values: ConnectionSettingsText;
    /** This site's own coordination server, as the field starts. */
    siteServer: string;
    errors: ExchangeConnectionErrors;
    ownRelay: OwnRelay | undefined;
    fixed: boolean;
    onChange: (change: Partial<ConnectionSettingsText>) => void;
    turnKey: TurnKeyEntry;
  };
}) {
  const { editor } = step;
  const [makingSigningKey, setMakingSigningKey] = useState(false);
  const termsIdentity = useTermsIdentity(editor);
  const available = availableTransports(
    false,
    false,
    false,
    sftpSaveFilePreferred,
  );
  const chooserCopy = transportChooserCopy(
    false,
    false,
    false,
    sftpSaveFilePreferred,
  );
  const transport = editor.transport ?? available.defaultTransport;
  const hostedSftpShown = transport === "sftp" ? hostedSftp : undefined;
  const retainRequiredReason = separateFolders
    ? SPLIT_PAIR_RETAIN_LOCKED_REASON
    : undefined;
  // Read only where this browser conducts the run: a save-a-file transport
  // signs nothing here.
  const offeredSigning = transport === "browser" ? browserSigning : undefined;
  // A list the run would not take is a form problem here, before the
  // invitation names any relay.
  const allowedRelaysBlocked =
    transport === "browser" &&
    allowedRelays !== undefined &&
    allowedRelays.error !== undefined;
  const connectionSettingsBlocked =
    transport === "browser" &&
    connectionSettings !== undefined &&
    Object.keys(connectionSettings.errors).length > 0;
  const gates: ReviewCreateGates = {
    runWithheld: undefined,
    configurationBusy: undefined,
    transportUnavailable: undefined,
    connectionIncomplete: false,
    hostedSftpHeld: hostedSftpShown?.held,
    coordinationServerHeld: undefined,
    connectionSettingsBlocked,
    allowedRelaysBlocked,
    openedRelayBlocked: false,
    splitDirectoryProblem: undefined,
    exchangeFilesProblems: [],
    connectionTuningProblems: [],
    runDiagnosticsProblems: [],
    receiptsProblems: [],
    otherSettingsBlocked: false,
    signingIdentityDivergence:
      offeredSigning !== undefined
        ? browserSigningProblem(offeredSigning, termsIdentity, makingSigningKey)
        : undefined,
  };
  return (
    <ReviewCreateSection
      {...step}
      transport={transport}
      available={available}
      chooserCopy={chooserCopy}
      gates={gates}
      createLabel={CREATE_INVITATION_LABEL}
      signsReceipt={offeredSigning?.kind === "on"}
      transportSettings={
        <>
          {transport === "browser" && (
            <>
              {connectionSettings !== undefined && (
                <>
                  <ExchangeConnectionSettings
                    text={connectionSettings.values}
                    errors={connectionSettings.errors}
                    fixed={connectionSettings.fixed}
                    onChange={connectionSettings.onChange}
                    turnKey={connectionSettings.turnKey}
                    siteServer={connectionSettings.siteServer}
                  />
                  <DefaultRelayNotice
                    ownRelay={connectionSettings.ownRelay}
                    switchedOn={connectionSettings.values.defaultRelayOn}
                  />
                </>
              )}
              {allowedRelays !== undefined && (
                <AllowedRelaysField
                  value={allowedRelays.value}
                  error={allowedRelays.error}
                  fixed={allowedRelays.fixed}
                  liveError
                  onChange={allowedRelays.onChange}
                  scope={CREATED_INVITATION_ALLOWED_RELAYS_SCOPE}
                  guideUrl={ALLOWED_RELAYS_GUIDE_URL}
                  mt="md"
                />
              )}
            </>
          )}
          {transport === "sftp" &&
            (hostedSftp === undefined ? (
              sftpSaveFilePreferred && (
                <Group mt="xs">
                  <Button
                    variant="default"
                    size="xs"
                    className={styles.wrapLabel}
                    onClick={onRunHereForSftp}
                  >
                    Run it in this browser instead
                  </Button>
                </Group>
              )
            ) : (
              <Stack gap="md" mt="xs">
                {!hostedSftp.fixed && (
                  <SftpRelaySetting onChange={hostedSftp.onRelayChange} />
                )}
                <HostedSftpConnectionFields
                  values={hostedSftp.values}
                  errors={hostedSftp.errors}
                  onChange={hostedSftp.onChange}
                  signIn={hostedSftp.signIn}
                  onSignInChange={hostedSftp.onSignInChange}
                  fixed={hostedSftp.fixed}
                />
                {!hostedSftp.fixed && (
                  <Group>
                    <Button
                      variant="default"
                      size="xs"
                      className={styles.wrapLabel}
                      onClick={onUseCliForSftp}
                    >
                      Run it in my own command-line tool instead
                    </Button>
                  </Group>
                )}
              </Stack>
            ))}
        </>
      }
      settingsCards={
        <>
          {hostedSftpShown !== undefined && (
            <ExchangeFilesCard
              draft={exchangeFiles}
              retainRequiredReason={retainRequiredReason}
              retainOnly
              fixed={hostedSftpShown.fixed}
              onChange={onExchangeFiles}
            />
          )}
          {offeredSigning !== undefined && (
            <SignedReceiptCard
              choice={offeredSigning}
              fixed={browserSigningFixed}
              partyName={termsIdentity}
              onMakingKey={setMakingSigningKey}
              onChoice={(choice) => onBrowserSigning?.(choice)}
            />
          )}
        </>
      }
    />
  );
}
