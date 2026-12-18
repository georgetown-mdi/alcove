import { PasswordInput, Stack, TextInput } from "@mantine/core";

import styles from "@styles/app.module.css";

import {
  TURN_PROVIDER_KEY_ID_LABEL,
  TURN_PROVIDER_TOKEN_LABEL,
} from "@psi/transport/providerTurn";

import type {
  TurnProviderErrors,
  TurnProviderText,
} from "./managedConnectionSettingsModel";

/** What the section states above its fields. */
export const TURN_PROVIDER_INTRO =
  "To relay through your own Cloudflare account, enter a Cloudflare TURN " +
  "key. Each run asks Cloudflare for a TURN credential with it, and " +
  "Cloudflare learns this computer's network address.";

/** What the token field states about where the token is kept. */
export const TURN_PROVIDER_TOKEN_AT_REST =
  "The token is saved in this browser, where anyone who can open this " +
  "browser profile can read it. Use a TURN key made for this browser alone.";

/** The token field's status line: whether this browser holds a token for
 * the saved key. */
export function turnProviderTokenStatus(
  savedKeyId: string | undefined,
  tokenSaved: boolean | undefined,
): string | undefined {
  if (savedKeyId === undefined || tokenSaved === undefined) return undefined;
  return tokenSaved
    ? "A token is saved for this key. Enter a new one to replace it."
    : "No token is saved in this browser for this key, so runs stop " +
        "before connecting. Enter it and save.";
}

/**
 * A saved exchange's Cloudflare TURN key: its id, and its API token, which
 * starts blank and is never shown once saved.
 */
export function ManagedTurnProviderFields({
  text,
  errors,
  status,
  onChange,
}: {
  text: TurnProviderText;
  errors: TurnProviderErrors;
  /** {@link turnProviderTokenStatus}'s line, absent while unread. */
  status?: string;
  onChange: (change: Partial<TurnProviderText>) => void;
}) {
  return (
    <Stack gap="xs">
      <p className={styles.small}>{TURN_PROVIDER_INTRO}</p>
      <TextInput
        label={TURN_PROVIDER_KEY_ID_LABEL}
        value={text.keyId}
        error={errors.keyId}
        errorProps={{ role: "alert" }}
        onChange={(event) => onChange({ keyId: event.currentTarget.value })}
      />
      <PasswordInput
        label={TURN_PROVIDER_TOKEN_LABEL}
        description={`${status !== undefined ? `${status} ` : ""}${TURN_PROVIDER_TOKEN_AT_REST}`}
        autoComplete="off"
        value={text.token}
        error={errors.token}
        errorProps={{ role: "alert" }}
        onChange={(event) => onChange({ token: event.currentTarget.value })}
      />
    </Stack>
  );
}
