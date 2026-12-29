import { useEffect, useId, useRef, useState } from "react";

import { Alert, Checkbox, Text, TextInput } from "@mantine/core";
import { IconAlertCircle, IconInfoCircle } from "@tabler/icons-react";

import {
  CSV_DELIMITER_LOCAL_NOTICE,
  CsvDelimiterField,
} from "@components/CsvDelimiterField";
import { BusyButton } from "@components/BusyButton";
import { FocusedAlert } from "@components/FocusedAlert";
import { focusNotMovedFrom } from "@components/focusWhenGone";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";
import styles from "@styles/app.module.css";

import { LegalAgreementFieldset } from "./LegalAgreementFieldset";
import { acceptorLegalAgreementDisplay } from "./acceptorModel";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { AlertContent } from "@components/csvIntake";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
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
  onDelimiterChoice: (choice: CsvDelimiterChoice) => void;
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
  onDelimiterChoice,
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
  sharedFolder,
  fileAssurance,
  fileMissingText,
}: AcceptorConsentStepProps & {
  /** Where the app runs the exchange, added to the step's opening. */
  runNote?: string;
  consentLabel?: string;
  /** What stands in for the name field where the name is stated elsewhere. */
  statedName?: ReactNode;
  /** How this app takes the file. */
  intake: ReactNode;
  /** Whether the chosen file is being read. */
  parsing?: boolean;
  /** The shared folder to confirm with the partner. */
  sharedFolder?: ReactNode;
  /** Where the file goes. */
  fileAssurance: string;
  /** What to do where a submit found no file chosen. */
  fileMissingText: string;
}) {
  const legalAgreement = acceptorLegalAgreementDisplay(invitation.terms);
  const delimiter = resolveCsvDelimiter(delimiterChoice);
  // Each thing the gate reads, in the order the step asks for it.
  const heldReason = pairRefused
    ? "Go back to the terms and resolve the duplicate-matching settings to continue."
    : ready || parsing
      ? undefined
      : !consented
        ? "Check the box above to consent before you continue."
        : statedName === undefined && name.trim() === ""
          ? "Enter your name or agency above to continue."
          : (nameError ?? (delimiter.ok ? undefined : delimiter.refusal));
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
      <p className={styles.eyebrow}>Step 2 of 3</p>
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
          description="Shown to your partner so they can identify you in this exchange"
          value={name}
          maxLength={200}
          error={nameError}
          onChange={(event) => onName(event.currentTarget.value)}
        />
      )}
      <CsvDelimiterField
        choice={delimiterChoice}
        onChange={onDelimiterChoice}
        note={CSV_DELIMITER_LOCAL_NOTICE}
      />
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
        <Alert
          ref={parseAlertRef}
          tabIndex={-1}
          role="alert"
          color="error"
          title={parseAlert.title}
          icon={<IconAlertCircle aria-hidden />}
          mt="md"
        >
          <span style={{ whiteSpace: "pre-line" }}>{parseAlert.message}</span>
        </Alert>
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
          disabled={!ready || pairRefused}
          aria-describedby={heldReason === undefined ? undefined : heldReasonId}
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
        {heldReason !== undefined && (
          <Text id={heldReasonId} size="sm" c="dimmed" mt="xs">
            {heldReason}
          </Text>
        )}
      </div>
    </>
  );
}
