import { Text } from "@mantine/core";

import { LEGAL_AGREEMENT_FIELD_NOT_STATED } from "@alcove/consent/invitationSummary";
import { LEGAL_AGREEMENT_LABELS } from "@alcove/consent/termsSettingLabels";

import styles from "@styles/app.module.css";

import type { AcceptorLegalAgreementDisplay } from "./acceptorModel";

/** The legal-agreement values an invitation attaches, shown beside the consent
 * attestation. Display only: consent is gated on the checkbox and name alone. */
export function LegalAgreementFieldset({
  agreement,
}: {
  agreement: AcceptorLegalAgreementDisplay;
}) {
  return (
    <fieldset className={styles.fieldset}>
      <legend>Legal agreement</legend>
      <p className={`${styles.small} ${styles.sub}`}>
        Check these values against your signed agreement before you accept.
      </p>
      <Text size="sm">
        {LEGAL_AGREEMENT_LABELS.reference}:{" "}
        <span className={styles.mono}>{agreement.reference}</span>
      </Text>
      <Text size="sm">
        {LEGAL_AGREEMENT_LABELS.purpose}:{" "}
        {agreement.purpose ?? LEGAL_AGREEMENT_FIELD_NOT_STATED}
      </Text>
      <Text size="sm">
        {LEGAL_AGREEMENT_LABELS.expirationDate}:{" "}
        {agreement.expirationDate === undefined ? (
          LEGAL_AGREEMENT_FIELD_NOT_STATED
        ) : (
          <span className={styles.mono}>{agreement.expirationDate}</span>
        )}
      </Text>
      {agreement.alteredForDisplay && (
        <p className={`${styles.small} ${styles.sub}`}>
          Some characters here are shown as escape codes because they fall
          outside plain ASCII, so these values may not read exactly as they do
          in your document.
        </p>
      )}
    </fieldset>
  );
}
