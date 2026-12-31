import { useEffect, useRef, useState } from "react";

import { Anchor, Checkbox, TextInput, Textarea } from "@mantine/core";
import { IconCircleCheck } from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";

import {
  MAX_AGE_DAYS_LABEL,
  MAX_AGE_FIELD_NAME,
  MAX_AGE_LABEL,
  RETENTION_NOTE_LABEL,
  RETENTION_NOTE_NOTICE_WEB,
  RETENTION_NOTE_PLACEHOLDER,
} from "@psi/receiptsModel";
import { OPT_IN_TOKEN_MAX_AGE_DAYS } from "@psi/tokenMaxAge";
import { probeManagedStoreOpen } from "@psi/managed/managedExchangeStore";

import { BusyButton } from "@components/BusyButton";
import { MANAGED_INPUT_FILE_NAME } from "@psi/managed/managedInputHandle";
import { NamedStepNumberInput } from "@components/NamedStepNumberInput";
import { SpokenAlert } from "@components/SpokenAlert";
import { workingDirectoryGrantSupported } from "@psi/managed/managedWorkingDirectory";

import { KEPT_SIGN_IN_NOTE } from "@exchange/sftpSignIn";

import styles from "@styles/app.module.css";

import {
  LABEL_GUIDANCE,
  MAX_LABEL_LENGTH,
  MAX_TOKEN_MAX_AGE_DAYS,
  labelWithinCap,
  maxAgeCadenceNote,
  maxAgeDaysError,
  retentionNoteError,
  retentionNoteValue,
} from "@exchange/manageOfferModel";

import type {
  ManageOfferChoices,
  ManageOfferStatus,
  TurnTokenSave,
} from "@exchange/manageOfferModel";
import type { AlertContent } from "@components/csvIntake";
import type { SftpSignIn } from "@exchange/sftpSignIn";

/** What saving does with the API token of a run's Cloudflare TURN key, before
 * and after the save. */
export const SAVED_WITH_TURN_TOKEN =
  "The saved exchange keeps your Cloudflare TURN key's API token in this " +
  "browser, where anyone who can open this browser profile, or copy its " +
  "files, can read it.";

/** What saving does where the page no longer holds that token, before and
 * after the save. */
export const SAVED_WITHOUT_TURN_TOKEN =
  "The saved exchange keeps your Cloudflare TURN key id but not its API " +
  "token. Enter the token on the exchange's page, under Connection settings, " +
  "before the next run.";

/** The choice to keep what an SFTP run signed in with, on at first. */
export const KEEP_SFTP_SIGN_IN_LABEL = "Keep my SFTP sign-in for later runs";

/** What a save that keeps the sign-in did with it. */
export const SAVED_WITH_SFTP_SIGN_IN =
  "Your SFTP sign-in is saved with it in this browser, and its later runs " +
  "use it.";

/** What saving does with an SFTP run's sign-in where it is not kept, before and
 * after the save. */
export const SAVED_WITHOUT_SFTP_SIGN_IN =
  "Your SFTP password or private key is not saved with the exchange. You " +
  "give it at each run, and scheduled runs cannot sign in until you save it " +
  "on the exchange's page.";

const TURN_TOKEN_SAVE_TEXT: Readonly<Record<TurnTokenSave, string>> = {
  stored: SAVED_WITH_TURN_TOKEN,
  "not-held": SAVED_WITHOUT_TURN_TOKEN,
};

/** Whether this browser can open the managed store, probed once on mount:
 * `undefined` while the probe is in flight, then the settled answer. The offer
 * holds until it settles so a storage-blocked browser never renders the form and
 * then swaps it for the degrade. */
function useManagedStoreAvailability(): boolean | undefined {
  const [available, setAvailable] = useState<boolean>();
  useEffect(() => {
    let live = true;
    void probeManagedStoreOpen().then((ok) => {
      if (live) setAvailable(ok);
    });
    return () => {
      live = false;
    };
  }, []);
  return available;
}

/**
 * The offer to save this exchange as a recurring one, rendered on both seats'
 * completion surface. Declining is not acting:
 * nothing is stored. Committing deposits a managed-exchange record (the standing
 * terms plus the deposited secret) through {@link onManage}; the host owns the
 * async store write and reports back through {@link status}. The panel renders
 * nothing until the managed-store availability probe settles, showing a fallback
 * state for a storage-blocked browser instead of a form that can only fail at
 * the write.
 */
export function ManageExchangeOffer({
  status,
  refusal,
  signs = false,
  sftp = false,
  signedInWith,
  signInSaved = false,
  turnToken,
  onStoreUnavailable,
  onManage,
}: {
  status: ManageOfferStatus;
  /** What an `error` status was about, when the host could say. Present only
   * where the deposit was refused over something the operator can act on -- a
   * column name the stored document cannot hold -- since a retry then fails
   * identically; undefined keeps the generic try-again copy. */
  refusal?: AlertContent;
  /** Whether the run signed a receipt, which the saved exchange keeps doing
   * with the same identity. */
  signs?: boolean;
  /** Whether the run went over SFTP. */
  sftp?: boolean;
  /** What the SFTP run signed in with, where the page still holds it and the
   * save can keep it. */
  signedInWith?: SftpSignIn["method"] | undefined;
  /** Whether the save under way, or landed, keeps it. */
  signInSaved?: boolean | undefined;
  /** What the save does, or did, with the API token of the Cloudflare TURN key
   * the run used; absent where the saved exchange's runs use none. */
  turnToken?: TurnTokenSave;
  /** Told once where this browser cannot store an exchange, so no save is
   * offered. */
  onStoreUnavailable?: () => void;
  onManage: (choices: ManageOfferChoices) => void;
}) {
  const [label, setLabel] = useState("");
  const [maxAgeEnabled, setMaxAgeEnabled] = useState(false);
  // Held as the NumberInput reports it (a string when cleared or mid-edit), so
  // an invalid state is representable and can block the deposit rather than
  // being coerced to a sentinel that silently drops the opted-in bound.
  const [maxAgeDays, setMaxAgeDays] = useState<number | string>(
    OPT_IN_TOKEN_MAX_AGE_DAYS,
  );
  const [retentionNote, setRetentionNote] = useState("");
  const [keepSignIn, setKeepSignIn] = useState(true);
  const storeAvailable = useManagedStoreAvailability();
  useEffect(() => {
    if (storeAvailable === false) onStoreUnavailable?.();
    // On the probe's answer alone.
  }, [storeAvailable]);

  // The save replaces the form, and the button that had focus with it, so focus
  // moves to the confirmation that stands in its place.
  const confirmationRef = useRef<HTMLParagraphElement>(null);
  const previousStatus = useRef(status);
  useEffect(() => {
    if (status === "deposited" && previousStatus.current !== "deposited")
      confirmationRef.current?.focus();
    previousStatus.current = status;
  }, [status]);

  const signInText = signInSaved
    ? SAVED_WITH_SFTP_SIGN_IN
    : SAVED_WITHOUT_SFTP_SIGN_IN;

  // A deposit only succeeds against a store this browser opened, so the
  // confirmation stands whatever the availability probe below reports.
  if (status === "deposited")
    return (
      <div className={styles.callout}>
        <p className={styles.calloutLead} ref={confirmationRef} tabIndex={-1}>
          <IconCircleCheck
            size={18}
            aria-hidden
            style={{ verticalAlign: "text-bottom", marginRight: 6 }}
          />
          Saved as a recurring exchange.
        </p>
        <p className={styles.small}>
          Its terms and shared secret are saved in this browser so you can run
          it again with the same partner. Find it in your{" "}
          <Anchor inherit component={Link} to="/saved">
            recurring exchanges
          </Anchor>
          .
        </p>
        {turnToken !== undefined && (
          <p className={styles.small}>{TURN_TOKEN_SAVE_TEXT[turnToken]}</p>
        )}
        {sftp && <p className={styles.small}>{signInText}</p>}
      </div>
    );

  // Hold the panel until the probe settles: rendering the form and then swapping it
  // for the degrade would flash a form a storage-blocked browser cannot honor. The
  // surface is a completion screen, so the settle is invisible.
  if (storeAvailable === undefined) return null;

  // The store cannot be opened at all in this browser, so no deposit can land: offer
  // the accurate state instead of a form that only fails at the write. No alarm
  // styling -- the one-off exchange the operator just completed is unaffected.
  if (!storeAvailable)
    return (
      <div className={styles.callout}>
        <h2 className={styles.calloutLead}>Save as a recurring exchange</h2>
        <p className={styles.small}>
          This browser cannot store recurring exchanges - private browsing may
          be blocking storage, or this browser does not support it. Your one-off
          exchange is unaffected.
        </p>
      </div>
    );

  // An enabled policy with an invalid day count blocks the deposit (the field
  // error below names why): resolving it to "no bound" would silently drop the
  // opted-in exposure bound the operator asked for.
  const maxAgeError = maxAgeEnabled ? maxAgeDaysError(maxAgeDays) : undefined;
  const tokenMaxAgeDays =
    maxAgeEnabled && maxAgeError === undefined && typeof maxAgeDays === "number"
      ? maxAgeDays
      : undefined;
  const cadenceNote = maxAgeCadenceNote(tokenMaxAgeDays);
  const labelValid = labelWithinCap(label);
  const retentionError = retentionNoteError(retentionNote);
  const retentionDisposition = retentionNoteValue(retentionNote);
  const depositing = status === "depositing";
  // A refusal names a column of the stored document, which none of this panel's
  // inputs changes, so the deposit is blocked rather than left clickable for the
  // retry the alert says fails identically. The way on is the header row and a
  // fresh exchange, which mounts this panel anew.
  const canManage =
    labelValid &&
    retentionError === undefined &&
    !depositing &&
    refusal === undefined &&
    (!maxAgeEnabled || maxAgeError === undefined);

  return (
    <div className={styles.callout}>
      <h2 className={styles.calloutLead}>Save as a recurring exchange</h2>
      <p className={styles.small}>
        Save this exchange in this browser to run it again with the same
        partner, without a new invitation.
      </p>
      <p className={`${styles.small} ${styles.sub}`}>
        {workingDirectoryGrantSupported()
          ? `After saving, its page lets you choose a folder for each run's ${MANAGED_INPUT_FILE_NAME} and set a schedule.`
          : "You will choose your input file for each run. This browser cannot give a site a folder to read it from."}
      </p>
      {turnToken !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>
          {TURN_TOKEN_SAVE_TEXT[turnToken]}
        </p>
      )}
      {signs && (
        <p className={`${styles.small} ${styles.sub}`}>
          Each run signs a receipt with the key this run signed with, and checks
          your partner's certificate against the one they presented here. You
          can turn receipts off on its page.
        </p>
      )}
      {signedInWith !== undefined && (
        <Checkbox
          label={KEEP_SFTP_SIGN_IN_LABEL}
          description={KEPT_SIGN_IN_NOTE[signedInWith]}
          checked={keepSignIn}
          disabled={depositing}
          onChange={(event) => setKeepSignIn(event.currentTarget.checked)}
          mt="sm"
        />
      )}
      {sftp && !(signedInWith !== undefined && keepSignIn) && (
        <p className={`${styles.small} ${styles.sub}`}>{signInText}</p>
      )}
      <TextInput
        label="Label"
        description={LABEL_GUIDANCE}
        value={label}
        maxLength={MAX_LABEL_LENGTH}
        error={
          labelValid
            ? undefined
            : `Keep the label to ${MAX_LABEL_LENGTH} characters or fewer.`
        }
        onChange={(event) => setLabel(event.currentTarget.value)}
        mt="sm"
      />
      <Checkbox
        label={MAX_AGE_LABEL}
        checked={maxAgeEnabled}
        onChange={(event) => setMaxAgeEnabled(event.currentTarget.checked)}
        mt="sm"
      />
      {maxAgeEnabled && (
        <NamedStepNumberInput
          label={MAX_AGE_DAYS_LABEL}
          stepUnit="day"
          fieldName={MAX_AGE_FIELD_NAME}
          value={maxAgeDays}
          min={1}
          max={MAX_TOKEN_MAX_AGE_DAYS}
          step={1}
          allowDecimal={false}
          error={maxAgeError}
          onChange={setMaxAgeDays}
          mt="xs"
        />
      )}
      {cadenceNote !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>{cadenceNote}</p>
      )}
      <Textarea
        label={RETENTION_NOTE_LABEL}
        description={RETENTION_NOTE_NOTICE_WEB}
        placeholder={RETENTION_NOTE_PLACEHOLDER}
        autosize
        minRows={2}
        maxRows={5}
        value={retentionNote}
        error={retentionError}
        onChange={(event) => setRetentionNote(event.currentTarget.value)}
        mt="sm"
      />
      {status === "error" && (
        <SpokenAlert
          color="error"
          title={refusal?.title ?? "Could not save this recurring exchange"}
          mt="sm"
        >
          {refusal?.message ??
            "The exchange was not stored. Your one-off exchange is unaffected - try again."}
        </SpokenAlert>
      )}
      <BusyButton
        mt="sm"
        className={styles.wrapLabel}
        busy={depositing}
        disabled={!canManage}
        onClick={() =>
          onManage({
            label,
            ...(tokenMaxAgeDays !== undefined ? { tokenMaxAgeDays } : {}),
            ...(retentionDisposition !== undefined
              ? { retentionDisposition }
              : {}),
            ...(signedInWith !== undefined
              ? { keepSftpSignIn: keepSignIn }
              : {}),
          })
        }
      >
        Save as a recurring exchange
      </BusyButton>
    </div>
  );
}
