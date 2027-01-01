import { Text } from "@mantine/core";

import {
  HostKeyQuestion,
  SAVED_HOST_KEY_TRUST_EFFECT,
} from "@exchange/HostKeyConfirmDialog";
import { askOverPages } from "@utils/questionOverPages";
import styles from "@styles/app.module.css";

import { TermsChangeQuestion } from "./ManagedTermsChange";
import { withUnverifiedPartnerName } from "./managedDetailModel";

import type {
  ManagedTermsChanged,
  ManagedTermsWeighed,
} from "@psi/managed/managedTermsDecision";
import type { BrowserHostKeyTrustDeps } from "@psi/transport/browserSsh/browserHostKeyTrust";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

/** A terms change the partner proposed mid-run, asked while the partner's run
 * waits at the terms exchange. */
export interface ManagedTermsChangeQuestion {
  change: TermsChange;
  /** What accepting them does, where the run stops for the change. */
  weighed: ManagedTermsWeighed | undefined;
  /** What the change does to the exchange, where the run continues under it. */
  continuesAs: ManagedTermsChanged | undefined;
  /** Whether the change is stored for the exchange's page, where the run only
   * stops. */
  kept: boolean;
  /** Why accepting turns off the matched-key column, absent where it does
   * not. */
  matchingKeyTurnedOff: MatchingKeyUnavailableReason | undefined;
}

/** What names the exchange a question is about. */
export interface AskedExchange {
  /** The operator's own name for it, empty where they gave none. */
  label: string;
  /** The partner's name from the last run here, escaped for display. */
  partnerName: Displayable | undefined;
}

/** The exchange a question is about, named by its label, or where it has none,
 * by its partner's name. */
function AboutExchange({ label, partnerName }: AskedExchange) {
  return (
    <Text size="sm" mb="sm" className={styles.wrapLongText}>
      {label !== ""
        ? `This is about your exchange "${label}".`
        : partnerName !== undefined
          ? `This is about your exchange ${withUnverifiedPartnerName(partnerName)}.`
          : "This is about an exchange you have not named."}
    </Text>
  );
}

/** Ask, over whichever page is open, whether to take on the terms the partner
 * of `exchange` proposed. `withdrawn` answers no. */
export function askAboutTermsChange(
  exchange: AskedExchange,
  question: ManagedTermsChangeQuestion,
  withdrawn: AbortSignal,
): Promise<boolean> {
  return askOverPages(
    (answer) => (
      <TermsChangeQuestion
        about={<AboutExchange {...exchange} />}
        {...question}
        onAnswer={answer}
      />
    ),
    withdrawn,
  );
}

/**
 * Ask, over whichever page is open, whether to trust the key an SFTP server of
 * `exchange` presented, for `establishBrowserHostKeyTrust` and
 * `checkManagedSftpServerKey`. `withdrawn` answers no.
 */
export function askAboutServerKey(
  exchange: AskedExchange,
  withdrawn?: AbortSignal,
): BrowserHostKeyTrustDeps["confirmPresentedKey"] {
  return (presented, server, saved = []) =>
    askOverPages(
      (answer) => (
        <HostKeyQuestion
          asked={{ presented, server, saved }}
          trustEffect={SAVED_HOST_KEY_TRUST_EFFECT}
          about={<AboutExchange {...exchange} />}
          onAnswer={answer}
        />
      ),
      withdrawn,
    );
}
