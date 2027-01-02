import { useEffect, useId, useRef, useState } from "react";

import { Alert, Checkbox, TextInput } from "@mantine/core";
import { IconAlertCircle, IconInfoCircle } from "@tabler/icons-react";

import { BusyButton } from "@components/BusyButton";
import { FocusedAlert } from "@components/FocusedAlert";
import { focusNotMovedFrom } from "@components/focusWhenGone";
import styles from "@styles/app.module.css";

import { UNUSABLE_FILE_HELD, separatorHeld } from "./inviterScreenModel";
import { HeldReasonLine } from "./HeldReasonLine";
import { LegalAgreementFieldset } from "./LegalAgreementFieldset";
import { acceptorLegalAgreementDisplay } from "./acceptorModel";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { AlertContent } from "@components/csvIntake";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { HeldReason } from "@psi/heldReason";
import type { ReactNode } from "react";

/** What each app's consent step takes from the screen and passes on. */
export interface AcceptorConsentStepProps {
  invitation: AcceptableInvitation;
  consented: boolean;
  onConsent: (consented: boolean) => void;
  name: string;
  nameError: string | undefined;
  onName: (name: string) => void;
  delimiterChoice: CsvDelimiterChoice;
  /** Whether a submit found no file chosen. */
  fileMissing: boolean;
  parseAlert: AlertContent | undefined;
  /** What the read removed from the file's header; undefined where nothing. */
  sanitizedNotice: AlertContent | undefined;
  /** Whether the run refuses the pair of duplicate-matching settings, which
   * holds the accept. */
  pairRefused: boolean;
  /** Whether the consent gate would pass. */
  ready: boolean;
  onAccept: () => void;
}

/**
 * Step 2 of the accept: the legal agreement to check, the consent attestation,
 * this party's name and its file. Each app passes in how it takes the file and
 * what it says about it.
 */
export function AcceptorConsentStep({
  invitation,
  consented,
  onConsent,
  name,
  nameError,
  onName,
  delimiterChoice,
  fileMissing,
  parseAlert,
  sanitizedNotice,
  pairRefused,
  ready,
  onAccept,
  runNote,
  consentLabel = "I have reviewed the terms my partner proposed and I consent to this exchange",
  statedName,
  intake,
  parsing = false,
  fileUnread = false,
  sharedFolder,
  fileAssurance,
  fileMissingText,
}: AcceptorConsentStepProps & {
  /** Where the app runs the exchange, added to the step's opening. */
  runNote?: string;
  consentLabel?: string;
  /** What stands in for the name field where the name is stated elsewhere. */
  statedName?: ReactNode;
  /** How this app takes the file, with its delimiter control. */
  intake: ReactNode;
  /** Whether the chosen file is being read. */
  parsing?: boolean;
  /** Whether the file chosen last could not be used, as {@link intake} or the
   * alert says. */
  fileUnread?: boolean;
  /** The shared folder to confirm with the partner. */
  sharedFolder?: ReactNode;
  /** Where the file goes. */
  fileAssurance: string;
  /** What to do where a submit found no file chosen. */
  fileMissingText: string;
}) {
  const legalAgreement = acceptorLegalAgreementDisplay(invitation.terms);
  // Each thing the gate reads, in the order the step asks for it. What is still
  // to be done waits; the rest was refused.
  function heldBy(): HeldReason | undefined {
    if (pairRefused)
      return {
        line: "Go back to the terms and resolve the duplicate-matching settings to continue.",
        kind: "refused",
      };
    if (parsing) return undefined;
    if (ready) return fileUnread ? UNUSABLE_FILE_HELD : undefined;
    if (!consented)
      return {
        line: "Check the box above to consent before you continue.",
        kind: "waiting",
      };
    if (statedName === undefined && name.trim() === "")
      return {
        line: "Enter your name or agency above to continue.",
        kind: "waiting",
      };
    return nameError !== undefined
      ? { line: nameError, kind: "refused" }
      : separatorHeld(delimiterChoice);
  }
  const held = heldBy();
  const heldReasonId = useId();
  // The refusal of a press takes the focus, a second one the same as the first.
  const [presses, setPresses] = useState(0);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const fileMissingRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusNotMovedFrom(acceptRef.current)) fileMissingRef.current?.focus();
  }, [fileMissing, presses]);
  const parseAlertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusNotMovedFrom(acceptRef.current)) parseAlertRef.current?.focus();
  }, [parseAlert]);
  return (
    <>
      <p className={`${styles.eyebrow} ${styles.stepEyebrow}`}>Step 2 of 3</p>
      <h1 tabIndex={-1}>Consent &amp; your file</h1>
      <p className={`${styles.small} ${styles.sub}`}>
        This invitation should have reached you over a trusted channel.
        {runNote !== undefined && ` ${runNote}`}
      </p>
      {legalAgreement !== undefined && (
        <LegalAgreementFieldset agreement={legalAgreement} />
      )}
      <Checkbox
        mt="md"
        checked={consented}
        onChange={(event) => onConsent(event.currentTarget.checked)}
        label={consentLabel}
      />
      {statedName ?? (
        <TextInput
          mt="md"
          withAsterisk
          required
          label="Your name or agency"
          description="Your partner sees this name"
          value={name}
          maxLength={200}
          error={nameError}
          onChange={(event) => onName(event.currentTarget.value)}
        />
      )}
      {intake}
      {sharedFolder}
      <p className={`${styles.small} ${styles.sub}`}>{fileAssurance}</p>
      {fileMissing && (
        <FocusedAlert
          key={presses}
          ref={fileMissingRef}
          color="error"
          title="Choose a data file"
          icon={<IconAlertCircle aria-hidden />}
          mt="md"
        >
          {fileMissingText}
        </FocusedAlert>
      )}
      {parseAlert !== undefined && (
        <FocusedAlert
          ref={parseAlertRef}
          color="error"
          title={parseAlert.title}
          icon={<IconAlertCircle aria-hidden />}
          mt="md"
        >
          <span style={{ whiteSpace: "pre-line" }}>{parseAlert.message}</span>
        </FocusedAlert>
      )}
      {sanitizedNotice !== undefined && (
        <Alert
          role="note"
          color="info"
          title={sanitizedNotice.title}
          icon={<IconInfoCircle aria-hidden />}
          mt="md"
        >
          {sanitizedNotice.message}
        </Alert>
      )}
      <div className={styles.workFoot}>
        <BusyButton
          ref={acceptRef}
          busy={parsing}
          disabled={!ready || held !== undefined}
          aria-describedby={held === undefined ? undefined : heldReasonId}
          onClick={() => {
            setPresses((count) => count + 1);
            onAccept();
          }}
        >
          Accept and continue
        </BusyButton>
        {/* The pair refusal is among them, since browser history can
            restore this step past the review step's own disabled
            Continue: the control that clears it is back on the terms. */}
        {held !== undefined && (
          <HeldReasonLine id={heldReasonId} reason={held} />
        )}
      </div>
    </>
  );
}
