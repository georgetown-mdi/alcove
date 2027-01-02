import { ConfigRowList } from "@components/ConfigRowList";
import { useState } from "react";

import { termsChangeRows } from "@alcove/consent/termsChangeRows";
import { termsStatingDeclaredPayloadSend } from "@alcove/linkage-terms/metadata";

import { DisclosureSection } from "@components/DisclosureSection";
import { InvitationTerms } from "@components/InvitationTerms";

import styles from "@styles/app.module.css";

import {
  NEW_TERMS_FRAMING,
  NEW_TERMS_LABEL,
  NEW_TERMS_LESS_CERTAIN_REMEDY,
} from "./managedTermsReviewModel";
import { managedTermsChangeSummary } from "./managedTermsSummaryRows";

import type {
  ManagedTermsChanged,
  ManagedTermsDecision,
} from "@psi/managed/managedTermsDecision";

/** What a partner's changed terms change, a sentence for each difference. */
export function ManagedTermsSummary({
  decision,
}: {
  decision: ManagedTermsChanged;
}) {
  return (
    <div className={styles.termsSummary}>
      <ConfigRowList
        rows={termsChangeRows(managedTermsChangeSummary(decision))}
      />
    </div>
  );
}

/** The new terms, shown as an invitation's are, closed until asked for. */
export function ManagedNewTerms({
  decision: { exchangeFile },
}: {
  decision: ManagedTermsDecision;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DisclosureSection label={NEW_TERMS_LABEL} open={open} onToggle={setOpen}>
      {open && (
        <InvitationTerms
          linkageTerms={termsStatingDeclaredPayloadSend(
            exchangeFile.linkageTerms,
            exchangeFile.metadata ?? [],
          )}
          allowedRelays={undefined}
          partnerDeclaresOwnDeduplicate
          perspective="proposing"
          headingOrder={3}
          framing={NEW_TERMS_FRAMING}
          lessCertainRemedy={NEW_TERMS_LESS_CERTAIN_REMEDY}
        />
      )}
    </DisclosureSection>
  );
}
