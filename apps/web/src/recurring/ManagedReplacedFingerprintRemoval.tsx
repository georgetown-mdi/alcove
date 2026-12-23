import { useState } from "react";

import { Alert } from "@mantine/core";

import { ManagedReplacedFingerprintChangedError } from "@psi/managed/managedRecordPartnerCertificate";
import { removeManagedExchangeReplacedFingerprint } from "@psi/managed/managedExchangeStore";

import { AsyncConfirmButton } from "@components/AsyncConfirmButton";
import { alertRoleFor } from "@theme";
import styles from "@styles/app.module.css";

import {
  REMOVE_REPLACED_FINGERPRINT_LABEL,
  REMOVE_REPLACED_FINGERPRINT_TITLE,
  REPLACED_FINGERPRINT_NOT_REMOVED_TITLE,
  replacedFingerprintChangedMessage,
  replacedFingerprintRemovalLine,
} from "./managedDetailModel";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { PartnerPredecessor } from "@alcove/core/config/signing";
import type { StatusColour } from "@theme";

/**
 * The Remove control beside the partner's replaced fingerprint in the
 * configuration view, behind a one-line confirmation naming it. The write
 * compares the stored replaced fingerprint with the one this page shows
 * ({@link removeManagedExchangeReplacedFingerprint}); where a run recorded a
 * newer move in between, it writes nothing, the confirmation closes, and the
 * page reads the exchange again and says why. `onChanged` is told after
 * either outcome, so the page reads the stored exchange again.
 */
export function ManagedReplacedFingerprintRemoval({
  record,
  onChanged,
}: {
  record: ManagedExchangeRecord;
  onChanged: () => void;
}) {
  const [refusal, setRefusal] = useState<{
    shown: PartnerPredecessor;
    found: PartnerPredecessor | undefined;
  } | null>(null);
  const shown = record.exchangeFile.signing?.partnerPredecessor;

  async function remove(): Promise<void> {
    if (shown === undefined) return;
    setRefusal(null);
    try {
      await removeManagedExchangeReplacedFingerprint(record.id, shown);
    } catch (error) {
      if (!(error instanceof ManagedReplacedFingerprintChangedError))
        throw error;
      setRefusal({ shown, found: error.found });
    }
    onChanged();
  }

  const refusalColour: StatusColour =
    refusal?.found === undefined ? "info" : "error";

  return (
    <>
      {refusal !== null && (
        <Alert
          role={alertRoleFor(refusalColour)}
          color={refusalColour}
          title={REPLACED_FINGERPRINT_NOT_REMOVED_TITLE}
          mb="sm"
        >
          {replacedFingerprintChangedMessage(refusal.shown, refusal.found)}
        </Alert>
      )}
      {shown !== undefined && (
        <AsyncConfirmButton
          triggerLabel={REMOVE_REPLACED_FINGERPRINT_LABEL}
          triggerAriaLabel={REMOVE_REPLACED_FINGERPRINT_TITLE}
          title={REMOVE_REPLACED_FINGERPRINT_TITLE}
          confirmLabel="Remove the fingerprint"
          failureTitle={REPLACED_FINGERPRINT_NOT_REMOVED_TITLE}
          failureText="The replaced fingerprint was not removed. Nothing changed; try again."
          onConfirm={remove}
          placeTrigger={(trigger) => (
            <div className={styles.savedRowActions}>{trigger}</div>
          )}
        >
          <p>{replacedFingerprintRemovalLine(shown.fingerprint)}</p>
        </AsyncConfirmButton>
      )}
    </>
  );
}
