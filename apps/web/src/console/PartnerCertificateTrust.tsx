import { useState } from "react";

import { Button, Group, Text } from "@mantine/core";

import styles from "@styles/app.module.css";
import { trustJobPartnerCertificate } from "@psi/jobClient/partnerCertificateTrustClient";

import {
  PARTNER_CERTIFICATE_TRUST_FAILURE,
  TRUSTED_PRESENTED_FINGERPRINT_STEP,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
} from "./partnerCertificateRefusal";

import type { DivergentPartnerCertificate } from "@alcove/core";

import type { PartnerCertificateTrustOutcome } from "@psi/jobClient/partnerCertificateTrustClient";

type TrustState =
  | { status: "idle" }
  | { status: "trusting" }
  | {
      status: "failed";
      outcome: Exclude<PartnerCertificateTrustOutcome, "trusted">;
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
  onTrusted,
}: {
  jobId: string;
  /** The two fingerprints the run's refusal stated. */
  refused: DivergentPartnerCertificate;
  /** Whether the working folder already pins the presented fingerprint. */
  trusted: boolean;
  onTrusted: () => void;
}) {
  const [state, setState] = useState<TrustState>({ status: "idle" });

  async function trust(): Promise<void> {
    setState({ status: "trusting" });
    const outcome = await trustJobPartnerCertificate(jobId);
    if (outcome === "trusted") {
      setState({ status: "idle" });
      onTrusted();
    } else setState({ status: "failed", outcome });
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
      {trusted ? (
        <Text size="sm" mt="xs" role="status">
          {TRUSTED_PRESENTED_FINGERPRINT_STEP}
        </Text>
      ) : (
        <>
          <Group mt="sm">
            <Button
              className={styles.wrapLabel}
              loading={state.status === "trusting"}
              onClick={() => void trust()}
            >
              {TRUST_PRESENTED_FINGERPRINT_LABEL}
            </Button>
          </Group>
          {state.status === "failed" && (
            <Text size="sm" mt="xs" role="status">
              {PARTNER_CERTIFICATE_TRUST_FAILURE[state.outcome]}
            </Text>
          )}
        </>
      )}
    </>
  );
}
