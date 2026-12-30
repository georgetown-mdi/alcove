import { useState } from "react";

import { Text } from "@mantine/core";

import {
  endsPartnerCertificateTrust,
  trustJobPartnerCertificate,
} from "@psi/jobClient/partnerCertificateTrustClient";
import { AnswerInPlace } from "@components/AnswerInPlace";
import { StatusRegion } from "@components/StatusRegion";
import styles from "@styles/app.module.css";

import {
  PARTNER_CERTIFICATE_TRUST_FAILURE,
  TRUST_NOT_CONFIRMED,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
  trustAnsweredStep,
} from "./partnerCertificateRefusal";
import { ConfigurationRewriteButton } from "./ConfigurationRewriteButton";
import { configurationNotSavedLine } from "./mountedConfiguration";

import type { ConfigurationRewrites } from "./ConfigurationRewriteButton";
import type { DivergentPartnerCertificate } from "@alcove/exchange/signingChecks";
import type { ExchangeSeat } from "@exchange/exchangeRun";

import type {
  PartnerCertificateTrustEnding,
  PartnerCertificateTrustOutcome,
} from "@psi/jobClient/partnerCertificateTrustClient";

type TrustState =
  | { status: "idle" }
  | { status: "trusting" }
  | {
      status: "failed";
      outcome: Exclude<
        PartnerCertificateTrustOutcome,
        PartnerCertificateTrustEnding
      >;
      detail?: string;
    };

/**
 * The run step's trust step for a console run that refused a partner
 * certificate other than the pin: both fingerprints, and one control that
 * asks the console to pin the presented one in the working folder's
 * `alcove.yaml`. The console writes the fingerprint it recorded for the run;
 * the request names none. Once trusted, the seat's retry runs the exchange
 * again, or the step says how to where the console would refuse that retry.
 */
export function PartnerCertificateTrust({
  jobId,
  seat,
  refused,
  answer,
  openedRun,
  rewrites,
  onAnswered,
  onUnconfirmed,
}: {
  jobId: string;
  /** The seat whose screen this is, which decides the way on it names. */
  seat: ExchangeSeat;
  /** The two fingerprints the run's refusal stated. */
  refused: DivergentPartnerCertificate;
  /** The answer that ended the trust step, which takes the control's place. */
  answer: PartnerCertificateTrustEnding | undefined;
  /** Whether the run was of the `alcove.yaml` the operator opened, whose retry
   * reads the changed file. */
  openedRun: boolean;
  /** How a page that holds the opened configuration makes the trust
   * request. */
  rewrites?: ConfigurationRewrites;
  /** Called with the answer that ends the trust step. */
  onAnswered: (outcome: PartnerCertificateTrustEnding) => void;
  /** Told of a trust the console did not confirm, so the page reads
   * alcove.yaml only once the operator opens it. */
  onUnconfirmed?: () => void;
}) {
  const [state, setState] = useState<TrustState>({ status: "idle" });

  async function trust(): Promise<void> {
    setState({ status: "trusting" });
    const { outcome, detail } = await trustJobPartnerCertificate(jobId);
    if (endsPartnerCertificateTrust(outcome)) {
      setState({ status: "idle" });
      onAnswered(outcome);
    } else {
      setState({ status: "failed", outcome, detail });
      if (outcome === "error") onUnconfirmed?.();
    }
  }

  return (
    <>
      <dl className={styles.small}>
        <dt>Pinned fingerprint</dt>
        <dd className={`${styles.mono} ${styles.wrapAnywhere}`}>
          {refused.pinned}
        </dd>
        <dt>Presented fingerprint</dt>
        <dd className={`${styles.mono} ${styles.wrapAnywhere}`}>
          {refused.presented}
        </dd>
      </dl>
      {answer !== undefined ? (
        <AnswerInPlace>
          <Text size="sm" mt="xs">
            {trustAnsweredStep(answer, openedRun, seat)}
          </Text>
        </AnswerInPlace>
      ) : (
        <>
          <ConfigurationRewriteButton
            label={TRUST_PRESENTED_FINGERPRINT_LABEL}
            loading={state.status === "trusting"}
            rewrites={rewrites}
            write={trust}
          />
          <StatusRegion>
            {state.status === "failed" && (
              <Text size="sm" mt="xs">
                {configurationNotSavedLine({
                  message:
                    state.outcome === "error" &&
                    rewrites?.heldReason !== undefined
                      ? TRUST_NOT_CONFIRMED
                      : PARTNER_CERTIFICATE_TRUST_FAILURE[state.outcome],
                  detail: state.detail,
                })}
              </Text>
            )}
          </StatusRegion>
        </>
      )}
    </>
  );
}
