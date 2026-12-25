import { Checkbox, Stack, Text } from "@mantine/core";
import { useEffect, useRef, useState } from "react";

import { redactAndDisplayPartyIdentity } from "@alcove/core/records/partyIdentityDisplay";
import styles from "@styles/app.module.css";

import {
  LoadSigningKeyButton,
  SigningKeyRefusal,
  loadSigningKeyFile,
} from "../components/LoadSigningKey";

import { TURN_ON_SIGNED_RECEIPTS_LABEL } from "./partnerSignsOfferModel";

import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { HeldSigningKeyNotice } from "./partnerSignsOfferModel";
import type { ReactNode } from "react";

/**
 * The review step's offer of signed receipts for an invitation from a partner
 * who signs them. `lines` say what it takes, and `children` hold the control
 * that takes it and what follows a yes.
 */
export function PartnerSignsOffer({
  lines,
  children,
}: {
  lines: ReadonlyArray<string>;
  children?: ReactNode;
}) {
  return (
    <section>
      <h2>Signed receipts</h2>
      <Stack gap="xs" align="flex-start">
        {lines.map((line) => (
          <Text key={line} size="sm" className={styles.wrapLongText}>
            {line}
          </Text>
        ))}
        {children}
      </Stack>
    </section>
  );
}

/** What the page says in place of the offer where this side has a signing
 * key, with no yes to give. `children` hold a choice among several. */
export function SigningKeysHeld({
  notice: { lines, keys },
  children,
}: {
  notice: HeldSigningKeyNotice;
  children?: ReactNode;
}) {
  return (
    <PartnerSignsOffer lines={lines}>
      {keys.map(({ name, fingerprint }) => (
        <Text key={fingerprint} size="sm" className={styles.wrapAnywhere}>
          {name === undefined
            ? "Fingerprint "
            : `Signs as "${redactAndDisplayPartyIdentity(name)}", fingerprint `}
          <span className={styles.mono}>{fingerprint}</span>
        </Text>
      ))}
      {children}
      <Text size="sm" c="dimmed">
        Send your partner the fingerprint of the key you sign with, so they can
        check that the key is yours.
      </Text>
    </PartnerSignsOffer>
  );
}

/** The offer's yes, setting what the last step's receipts setting holds. */
export function TurnOnSignedReceipts({
  on,
  fixed,
  onChange,
}: {
  on: boolean;
  /** The exchange was started, so its setting no longer changes. */
  fixed: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Checkbox
      label={TURN_ON_SIGNED_RECEIPTS_LABEL}
      checked={on}
      disabled={fixed}
      onChange={(event) => onChange(event.currentTarget.checked)}
    />
  );
}

/** Load a signing key made elsewhere into this browser, in place of making a
 * new one. A load that finishes after the receipt is turned off, or the page
 * moved on, chooses nothing. */
export function LoadEarlierSigningKey({
  chosen,
  onLoaded,
}: {
  chosen: BrowserSigningIdentity | undefined;
  onLoaded: (identity: BrowserSigningIdentity) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string>();
  const unmounted = useRef(false);
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
    };
  }, []);

  async function load(file: File): Promise<void> {
    setBusy(true);
    setRefusal(undefined);
    const loaded = await loadSigningKeyFile(file);
    if (unmounted.current) return;
    setBusy(false);
    if (loaded.kind === "refused") setRefusal(loaded.message);
    else onLoaded(loaded.identity);
  }

  return (
    <>
      <LoadSigningKeyButton
        disabled={busy}
        onFile={(file) => void load(file)}
      />
      {chosen !== undefined && (
        <Text size="sm" role="status" className={styles.wrapLongText}>
          {`You sign as "${chosen.name}".`}
        </Text>
      )}
      {refusal !== undefined && <SigningKeyRefusal message={refusal} />}
    </>
  );
}
