import { useState } from "react";

import { Button, Group, Text } from "@mantine/core";

import styles from "@styles/app.module.css";
import { trustJobPartnerCertificate } from "@psi/jobClient/partnerCertificateTrustClient";

import {
  PARTNER_CERTIFICATE_TRUST_FAILURE,
  TRUSTED_PRESENTED_FINGERPRINT_STEP,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
  pinChangedStep,
} from "./partnerCertificateRefusal";
import { configurationNotSavedLine } from "./mountedConfiguration";

import type { DivergentPartnerCertificate } from "@alcove/core/exchange/signingChecks";

import type { PartnerCertificateTrustOutcome } from "@psi/jobClient/partnerCertificateTrustClient";

type TrustState =
  | { status: "idle" }
  | { status: "trusting" }
  | {
      status: "failed";
      outcome: Exclude<
        PartnerCertificateTrustOutcome,
        "trusted" | "pin-changed"
      >;
      detail?: string;
    };

/**
 * The run step's trust step for a console run that refused a partner
 * certificate other than the pin: both fingerprints, and one control that
 * asks the console to pin the presented one in the working folder's
 * `alcove.yaml`. The console writes the fingerprint it recorded for the run;
 * the request names none. Once trusted, the seat's retry runs the exchange
 * again.
 */
export function PartnerCertificateTrust({
  jobId,
  refused,
  trusted,
  pinChanged,
  openedRun,
  changeConfiguration = (action) => action(),
  onAnswered,
}: {
  jobId: string;
  /** The two fingerprints the run's refusal stated. */
  refused: DivergentPartnerCertificate;
  /** Whether the working folder already pins the presented fingerprint. */
  trusted: boolean;
  /** Whether the console answered `pin-changed`: the pin on file changed
   * since the run. */
  pinChanged: boolean;
  /** Whether the run was of the `alcove.yaml` the operator opened, whose retry
   * reads the changed file. */
  openedRun: boolean;
  /** Runs the trust request, on a page that starts nothing from the opened
   * configuration until it is answered. */
  changeConfiguration?: (action: () => Promise<void>) => Promise<void>;
  /** Called with the answer that ends the trust step. */
  onAnswered: (outcome: "trusted" | "pin-changed") => void;
}) {
  const [state, setState] = useState<TrustState>({ status: "idle" });

  async function trust(): Promise<void> {
    setState({ status: "trusting" });
    const { outcome, detail } = await trustJobPartnerCertificate(jobId);
    if (outcome === "trusted" || outcome === "pin-changed") {
      setState({ status: "idle" });
      onAnswered(outcome);
    } else setState({ status: "failed", outcome, detail });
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
      {trusted || pinChanged ? (
        <Text size="sm" mt="xs" role="status">
          {trusted
            ? TRUSTED_PRESENTED_FINGERPRINT_STEP
            : pinChangedStep(openedRun)}
        </Text>
      ) : (
        <>
          <Group mt="sm">
            <Button
              className={styles.wrapLabel}
              loading={state.status === "trusting"}
              onClick={() => void changeConfiguration(trust)}
            >
              {TRUST_PRESENTED_FINGERPRINT_LABEL}
            </Button>
          </Group>
          {state.status === "failed" && (
            <Text size="sm" mt="xs" role="status">
              {configurationNotSavedLine({
                message: PARTNER_CERTIFICATE_TRUST_FAILURE[state.outcome],
                detail: state.detail,
              })}
            </Text>
          )}
        </>
      )}
    </>
  );
}
