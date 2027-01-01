import { Text } from "@mantine/core";

import {
  HostKeyQuestion,
  SAVED_HOST_KEY_TRUST_EFFECT,
} from "@exchange/HostKeyConfirmDialog";
import { askOverPages } from "@utils/questionOverPages";
import styles from "@styles/app.module.css";

import { TermsChangeQuestion } from "./ManagedTermsChange";

import type { BrowserHostKeyTrustDeps } from "@psi/transport/browserSsh/browserHostKeyTrust";
import type { ManagedTermsWeighed } from "@psi/managed/managedTermsDecision";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

/** A terms change the partner proposed mid-run, asked while the partner's run
 * waits at the terms exchange. */
export interface ManagedTermsChangeQuestion {
  change: TermsChange;
  /** What accepting them does, where the run stops for the change. */
  weighed: ManagedTermsWeighed | undefined;
  /** Whether the change is stored for the exchange's page, where the run only
   * stops. */
  kept: boolean;
  /** Why accepting turns off the matched-key column, absent where it does
   * not. */
  matchingKeyTurnedOff: MatchingKeyUnavailableReason | undefined;
}

/** The exchange a question is about, named by its label, which the operator
 * gave it. */
function AboutExchange({ label }: { label: string }) {
  return (
    <Text size="sm" mb="sm" className={styles.wrapLongText}>
      {label === ""
        ? "This is about an exchange you have not named."
        : `This is about your exchange "${label}".`}
    </Text>
  );
}

/** Ask, over whichever page is open, whether to take on the terms the partner
 * of the exchange `label` proposed. `withdrawn` answers no. */
export function askAboutTermsChange(
  label: string,
  question: ManagedTermsChangeQuestion,
  withdrawn: AbortSignal,
): Promise<boolean> {
  return askOverPages(
    (answer) => (
      <TermsChangeQuestion
        about={<AboutExchange label={label} />}
        {...question}
        onAnswer={answer}
      />
    ),
    withdrawn,
  );
}

/**
 * Ask, over whichever page is open, whether to trust the key an SFTP server of
 * the exchange `label` presented, for `establishBrowserHostKeyTrust` and
 * `checkManagedSftpServerKey`. `withdrawn` answers no.
 */
export function askAboutServerKey(
  label: string,
  withdrawn?: AbortSignal,
): BrowserHostKeyTrustDeps["confirmPresentedKey"] {
  return (presented, server, saved = []) =>
    askOverPages(
      (answer) => (
        <HostKeyQuestion
          asked={{ presented, server, saved }}
          trustEffect={SAVED_HOST_KEY_TRUST_EFFECT}
          about={<AboutExchange label={label} />}
          onAnswer={answer}
        />
      ),
      withdrawn,
    );
}
