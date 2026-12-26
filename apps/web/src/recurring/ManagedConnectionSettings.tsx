import { useEffect, useState } from "react";

import { Alert, Button, Stack, Switch, TextInput } from "@mantine/core";

import {
  CLOUDFLARE_RELAY_NOT_CHECKED,
  SAVED_EXCHANGE_RELAY_CHECK_SCOPE,
} from "@exchange/exchangeRelayCheckModel";
import {
  DEFAULT_RELAY_SWITCH_HELP,
  RELAY_INTRO,
  RelayFields,
  SERVER_FIELD_DESCRIPTION,
} from "@exchange/ExchangeConnectionSettings";
import {
  TURN_PROVIDER_TOKEN_AT_REST,
  TurnProviderFields,
  turnProviderTokenStatus,
} from "@exchange/TurnProviderFields";
import {
  managedAllowedRelays,
  managedRelayUrlHold,
  runnableManagedExchange,
} from "@psi/managed/managedExchangeRecord";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { ExchangeRelayCheck } from "@exchange/ExchangeRelayCheck";
import { defaultRelayBuild } from "@utils/clientConfig";
import { managedRelayCheckSubject } from "@psi/managed/managedRendezvous";
import { managedTurnProviderTokenSaved } from "@psi/managed/managedTurnProviderToken";
import { runNeedsTurnToken } from "@psi/transport/providerTurn";
import { runsRegisterAtOwnRelay } from "@psi/managed/managedRelayRegistration";
import styles from "@styles/app.module.css";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import {
  connectionSettingsEdits,
  connectionSettingsTextFrom,
  signalingServerText,
  storedRelayFieldErrors,
  turnProviderRead,
  turnProviderTextFrom,
  withTurnProvider,
} from "./managedConnectionSettingsModel";
import { relayRegistrationOffered } from "./managedDetailModel";

import type {
  ConnectionSettingsErrors,
  ConnectionSettingsText,
  TurnProviderErrors,
  TurnProviderText,
} from "./managedConnectionSettingsModel";
import type { DefaultRelayBuild } from "@utils/clientConfig";
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/**
 * A saved exchange's Connection settings: the coordination server its runs
 * and re-invites use, its own TURN, STUN and WebSocket relay urls, and,
 * where the build offers its relay server switched off, the switch that
 * turns it on for this exchange, and a Cloudflare TURN key. One Save writes
 * them all, the key's API token with them, through the store's local-fields
 * edit. A stored relay list the fields refuse shows its error as the section
 * opens, and the relay check is withheld while the exchange's runs are held
 * (`managedRelayUrlHold`).
 */
export function ManagedConnectionSettings({
  record,
  onSave,
  build = defaultRelayBuild,
}: {
  record: ManagedExchangeRecord;
  onSave: (
    edits: ManagedExchangeLocalEdits,
    turnProviderToken?: string,
  ) => Promise<void>;
  /** The build's default relay and its mode; the build's own when unset. */
  build?: () => DefaultRelayBuild;
}) {
  const pageProtocol = window.location.protocol;
  const [offersSwitch] = useState(() => build().kind === "opt-in");
  const [text, setText] = useState<ConnectionSettingsText>(() =>
    connectionSettingsTextFrom(record, pageProtocol),
  );
  const [errors, setErrors] = useState<ConnectionSettingsErrors>(() =>
    storedRelayFieldErrors(record),
  );
  const [providerText, setProviderText] = useState<TurnProviderText>(() =>
    turnProviderTextFrom(record),
  );
  const [providerErrors, setProviderErrors] = useState<TurnProviderErrors>({});
  const savedProvider = record.ownRelay?.provider;
  const [tokenSaved, setTokenSaved] = useState<boolean | undefined>();
  useEffect(() => {
    let live = true;
    void managedTurnProviderTokenSaved(record.id).then(
      (saved) => {
        if (live) setTokenSaved(saved);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [record]);
  const allowedRelays = managedAllowedRelays(record.exchangeFile);
  const tokenStatus = turnProviderTokenStatus(
    savedProvider?.keyId,
    tokenSaved,
    runNeedsTurnToken({
      ownRelay: record.ownRelay,
      allowedRelays,
    }),
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  const [edited, setEdited] = useState(false);
  useAppShellUpdateHold(edited && !saved, "edits");
  const connection = record.exchangeFile.connection;
  const invitationRelay =
    connection.channel === "webrtc" ? connection.invitationRelay : undefined;

  function edit(fields: Partial<ConnectionSettingsText>) {
    setText((current) => ({ ...current, ...fields }));
    setEdited(true);
    setSaved(false);
  }

  function editProvider(fields: Partial<TurnProviderText>) {
    setProviderText((current) => ({ ...current, ...fields }));
    setEdited(true);
    setSaved(false);
  }

  function save() {
    const read = connectionSettingsEdits(
      text,
      signalingServerText(record, pageProtocol),
      pageProtocol,
    );
    const provider = turnProviderRead(
      providerText,
      savedProvider,
      allowedRelays,
    );
    setErrors(read.ok ? {} : read.errors);
    setProviderErrors(provider.ok ? {} : provider.errors);
    if (!read.ok || !provider.ok) return;
    setSaving(true);
    setFailed(false);
    onSave(
      withTurnProvider(read.edits, provider.provider),
      provider.token,
    ).then(
      () => {
        setSaving(false);
        setSaved(true);
        setProviderText((current) => ({ ...current, token: "" }));
      },
      () => {
        setSaving(false);
        setFailed(true);
      },
    );
  }

  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>Connection settings</h2>
      <Stack gap="sm" mt="sm">
        <TextInput
          label="Coordination server"
          description={SERVER_FIELD_DESCRIPTION}
          value={text.server}
          error={errors.server}
          errorProps={{ role: "alert" }}
          onChange={(event) => edit({ server: event.currentTarget.value })}
        />
        <p className={styles.small}>{RELAY_INTRO}</p>
        {offersSwitch && (
          <Switch
            label={DEFAULT_RELAY_SWITCH_LABEL}
            description={DEFAULT_RELAY_SWITCH_HELP}
            checked={text.defaultRelayOn}
            onChange={(event) =>
              edit({ defaultRelayOn: event.currentTarget.checked })
            }
          />
        )}
        <RelayFields
          text={text}
          errors={errors}
          onChange={edit}
          turnKeySet={providerText.keyId.trim() !== ""}
          errorsAnnounced
        />
        <TurnProviderFields
          text={providerText}
          errors={providerErrors}
          tokenDescription={
            tokenStatus === undefined
              ? TURN_PROVIDER_TOKEN_AT_REST
              : `${tokenStatus} ${TURN_PROVIDER_TOKEN_AT_REST}`
          }
          onChange={editProvider}
          errorsAnnounced
        />
      </Stack>
      {failed && (
        <Alert
          role="alert"
          color="error"
          title="That could not be saved"
          mt="sm"
          mb="sm"
        >
          These settings were not saved. Nothing changed; try again.
        </Alert>
      )}
      {saved && !failed && (
        <p className={`${styles.small} ${styles.statusLineOk}`}>
          Connection settings saved.
        </p>
      )}
      <Button mt="sm" onClick={save} loading={saving}>
        Save connection settings
      </Button>
      {runnableManagedExchange(record) &&
        managedRelayUrlHold(record) === undefined && (
          <ExchangeRelayCheck
            subject={managedRelayCheckSubject(record)}
            {...(invitationRelay !== undefined && { invitationRelay })}
            relayRegistrationOffered={relayRegistrationOffered(record)}
            relayRegistrationRenewedByRuns={runsRegisterAtOwnRelay(record)}
            scope={
              savedProvider === undefined
                ? SAVED_EXCHANGE_RELAY_CHECK_SCOPE
                : `${SAVED_EXCHANGE_RELAY_CHECK_SCOPE} ${CLOUDFLARE_RELAY_NOT_CHECKED}`
            }
          />
        )}
    </div>
  );
}
