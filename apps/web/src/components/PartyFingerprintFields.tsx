import { Text, TextInput } from "@mantine/core";

import styles from "@styles/app.module.css";

import type { ReactNode } from "react";

/** The label of the first fingerprint box on both Verify pages. */
export const OWN_FINGERPRINT_LABEL =
  "Your fingerprint (one party's, if you are neither party)";

/** The label of the second fingerprint box on both Verify pages. */
export const PARTNER_FINGERPRINT_LABEL =
  "Your partner's fingerprint (the other party's, if you are neither party)";

/** Where a fingerprint that checks a receipt comes from. */
export const FINGERPRINT_SOURCE_NOTE =
  "Get each fingerprint from its owner, not from the receipt or the report " +
  "you are checking.";

/** One box of {@link PartyFingerprintFields}. */
export interface PartyFingerprintField {
  value: string;
  onChange: (value: string) => void;
  description: string;
  /** Why the value cannot be used, shown under the box. */
  problem?: string;
}

/**
 * The two fingerprint boxes a signed receipt is checked with, one for each
 * party. `beforeOwn` and `beforePartner` are controls that fill in for the
 * box they sit above.
 */
export function PartyFingerprintFields({
  own,
  partner,
  disabled = false,
  beforeOwn,
  beforePartner,
}: {
  own: PartyFingerprintField;
  partner: PartyFingerprintField;
  disabled?: boolean;
  beforeOwn?: ReactNode;
  beforePartner?: ReactNode;
}) {
  const box = (label: string, field: PartyFingerprintField) => (
    <TextInput
      label={label}
      description={field.description}
      classNames={{ input: styles.mono }}
      value={field.value}
      error={field.problem}
      errorProps={{ role: "alert" }}
      disabled={disabled}
      onChange={(event) => field.onChange(event.currentTarget.value)}
    />
  );
  return (
    <>
      <Text size="sm">{FINGERPRINT_SOURCE_NOTE}</Text>
      {beforeOwn}
      {box(OWN_FINGERPRINT_LABEL, own)}
      {beforePartner}
      {box(PARTNER_FINGERPRINT_LABEL, partner)}
    </>
  );
}
