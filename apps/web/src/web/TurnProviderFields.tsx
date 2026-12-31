import { useState } from "react";

import { Button, Group, PasswordInput, Stack, TextInput } from "@mantine/core";

import {
  TURN_PROVIDER_KEY_ID_LABEL,
  TURN_PROVIDER_TOKEN_LABEL,
} from "@psi/transport/providerTurn";
import { SettingSummaryLine } from "@components/SettingSummaryLine";
import styles from "@styles/app.module.css";
import { useErrorAfterLeaving } from "@components/useErrorAfterLeaving";
import { useOpenCloseFocus } from "@components/useOpenCloseFocus";

import type {
  TurnProviderErrors,
  TurnProviderText,
} from "@recurring/managedConnectionSettingsModel";
import type { Ref } from "react";

/** What the section states above its fields. */
export const TURN_PROVIDER_INTRO =
  "To relay through your own Cloudflare account, enter a Cloudflare TURN " +
  "key. Each run asks Cloudflare for a TURN credential with it, and " +
  "Cloudflare learns this device's network address.";

/** What the token field of a saved exchange states about where the token is
 * kept. */
export const TURN_PROVIDER_TOKEN_AT_REST =
  "The token is saved in this browser, where anyone who can open this " +
  "browser profile, or copy its files, can read it. Use a TURN key made for " +
  "this browser alone.";

/** What the token field of a one-off exchange states instead. */
export const TURN_PROVIDER_TOKEN_ONE_OFF =
  "The token is saved only if you save this exchange as a recurring one " +
  "after it runs.";

/** What the token field of an invitation waited on again after a reload
 * states, whose run offers no save. */
export const TURN_PROVIDER_TOKEN_RESUMED =
  "The token is not saved. This page clears it when the run ends.";

/** Beside the disabled Continue of an accept whose key id or token cannot be
 * used. */
export const TURN_KEY_UNFINISHED_TEXT =
  "Enter the Cloudflare TURN key id and its API token above, or clear both, " +
  "to continue.";

/** On the review step, where Start returned to it for a token. */
export const TURN_TOKEN_CLEARED_SINCE_CONTINUE =
  "The TURN key's API token was cleared after the last run. Enter it again " +
  "above, then choose Continue.";

/** The line where a one-off exchange names no key. */
const NO_TURN_KEY_SET = "No Cloudflare TURN key set.";

/** The line naming a one-off exchange's key by its id. */
export function turnKeySummary(keyId: string): string {
  return `Cloudflare TURN key: ${keyId}`;
}

/** A saved exchange's token field status line: whether this browser holds a
 * token for the saved key. A missing one is stated only where
 * `tokenNeeded`, that is, where the exchange's runs mint with it. */
export function turnProviderTokenStatus(
  savedKeyId: string | undefined,
  tokenSaved: boolean | undefined,
  tokenNeeded: boolean,
): string | undefined {
  if (savedKeyId === undefined || tokenSaved === undefined) return undefined;
  if (tokenSaved)
    return "A token is saved for this key. Enter a new one to replace it.";
  return tokenNeeded
    ? "No token is saved in this browser for this key, so runs stop " +
        "before connecting. Enter it and save."
    : undefined;
}

/**
 * An exchange's Cloudflare TURN key: its id, and its API token, which starts
 * blank. `tokenDescription` states where the token is kept.
 */
export function TurnProviderFields({
  text,
  errors,
  tokenDescription,
  onChange,
  errorsAnnounced = false,
  keyIdRef,
}: {
  text: TurnProviderText;
  errors: TurnProviderErrors;
  tokenDescription: string;
  onChange: (change: Partial<TurnProviderText>) => void;
  /** The errors come from a Save rather than follow typing, so each is
   * announced as an alert. */
  errorsAnnounced?: boolean;
  keyIdRef?: Ref<HTMLInputElement>;
}) {
  const errorProps = errorsAnnounced ? { errorProps: { role: "alert" } } : {};
  const waits = !errorsAnnounced;
  const keyId = useErrorAfterLeaving(text.keyId, errors.keyId, {
    waits,
    emptied: text.token !== "",
  });
  const token = useErrorAfterLeaving(text.token, errors.token, {
    waits,
    emptied: text.keyId !== "",
  });
  return (
    <Stack
      gap="xs"
      // One of the two typed alone is what makes the other wrong, so an error
      // waits only until the focus has left both.
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        keyId.onLeave();
        token.onLeave();
      }}
    >
      <p className={styles.small}>{TURN_PROVIDER_INTRO}</p>
      <TextInput
        ref={keyIdRef}
        label={TURN_PROVIDER_KEY_ID_LABEL}
        value={text.keyId}
        error={keyId.error}
        {...errorProps}
        onBlur={keyId.onLeave}
        onChange={(event) => {
          keyId.onType();
          onChange({ keyId: event.currentTarget.value });
        }}
      />
      <PasswordInput
        label={TURN_PROVIDER_TOKEN_LABEL}
        description={tokenDescription}
        autoComplete="off"
        visibilityToggleFocusable
        value={text.token}
        error={token.error}
        {...errorProps}
        onBlur={token.onLeave}
        onChange={(event) => {
          token.onType();
          onChange({ token: event.currentTarget.value });
        }}
      />
    </Stack>
  );
}

/**
 * A one-off exchange's Cloudflare TURN key, shown as one line until the user
 * opens it ({@link TurnProviderFields}). A refused value or a missing token
 * keeps it open. Where `fixed` the line names the key with no action.
 */
export function OneOffTurnProviderFields({
  text,
  errors,
  onChange,
  fixed,
}: {
  text: TurnProviderText;
  errors: TurnProviderErrors;
  onChange: (change: Partial<TurnProviderText>) => void;
  fixed: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { fieldRef, actionRef, focusFieldNext, focusActionNext } =
    useOpenCloseFocus<HTMLInputElement>();
  const refused = errors.keyId !== undefined || errors.token !== undefined;
  const keyId = text.keyId.trim();

  if ((open || refused) && !fixed)
    return (
      <Stack gap="sm">
        <TurnProviderFields
          text={text}
          errors={errors}
          tokenDescription={TURN_PROVIDER_TOKEN_ONE_OFF}
          onChange={(change) => {
            // Fields an error alone held open stay open as typing clears it.
            setOpen(true);
            onChange(change);
          }}
          keyIdRef={fieldRef}
        />
        <Group>
          <Button
            size="xs"
            variant="default"
            aria-label="Done with the Cloudflare TURN key"
            disabled={refused}
            onClick={() => {
              focusActionNext();
              setOpen(false);
            }}
          >
            Done
          </Button>
        </Group>
      </Stack>
    );

  return (
    <SettingSummaryLine
      summary={keyId === "" ? NO_TURN_KEY_SET : turnKeySummary(keyId)}
      isSet={keyId !== ""}
      settingName="Cloudflare TURN key"
      setLabel="Set a Cloudflare TURN key"
      actionRef={actionRef}
      actions={!fixed}
      onOpen={() => {
        focusFieldNext();
        setOpen(true);
      }}
      onRemove={() => {
        focusActionNext();
        onChange({ keyId: "", token: "" });
      }}
    />
  );
}
