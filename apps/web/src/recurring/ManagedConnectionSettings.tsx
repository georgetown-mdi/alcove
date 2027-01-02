import { useEffect, useState } from "react";

import { Stack, Switch, TextInput } from "@mantine/core";

import {
  CLOUDFLARE_RELAY_NOT_CHECKED,
  SAVED_EXCHANGE_RELAY_CHECK_SCOPE,
} from "@exchange/exchangeRelayCheckModel";
import {
  DEFAULT_RELAY_SWITCH_HELP,
  RELAY_INTRO,
  RelayFields,
  SERVER_FIELD_DESCRIPTION,
} from "@web/ExchangeConnectionSettings";
import {
  TURN_PROVIDER_TOKEN_AT_REST,
  TurnProviderFields,
  turnProviderTokenStatus,
} from "@web/TurnProviderFields";
import {
  managedAllowedRelays,
  managedRelayUrlHold,
  runnableManagedExchange,
} from "@psi/managed/managedExchangeRecord";
import { BusyButton } from "@components/BusyButton";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { ExchangeRelayCheck } from "@web/ExchangeRelayCheck";
import { SpokenAlert } from "@components/SpokenAlert";
import { defaultRelayBuild } from "@utils/clientConfig";
import { managedRelayCheckSubject } from "@psi/managed/managedRendezvous";
import { managedTurnProviderTokenSaved } from "@psi/managed/managedTurnProviderToken";
import { runNeedsTurnToken } from "@psi/transport/providerTurn";
import { runsRegisterAtOwnRelay } from "@psi/managed/managedRelayRegistration";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import styles from "@styles/app.module.css";

import {
  OpensSection,
  SectionStatus,
  SettingsSection,
} from "./SettingsSection";
import {
  connectionSettingsEdits,
  connectionSettingsEditsOver,
  connectionSettingsTextFrom,
  signalingServerText,
  storedRelayFieldErrors,
  turnProviderRead,
  turnProviderTextFrom,
  withTurnProvider,
} from "./managedConnectionSettingsModel";
import { relayRegistrationOffered } from "./managedDetailModel";
import { useSeededForm } from "./useSeededForm";

import type {
  ConnectionSettingsErrors,
  ConnectionSettingsText,
  TurnProviderErrors,
  TurnProviderText,
} from "./managedConnectionSettingsModel";
import type { DefaultRelayBuild } from "@utils/clientConfig";
import type { ManagedExchangeLocalEditsSource } from "@psi/managed/managedRecordLocalEdits";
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
    edits: ManagedExchangeLocalEditsSource,
    turnProviderToken?: string,
  ) => Promise<ManagedExchangeRecord>;
  /** The build's default relay and its mode; the build's own when unset. */
  build?: () => DefaultRelayBuild;
}) {
  const pageProtocol = window.location.protocol;
  const [offersSwitch] = useState(() => build().kind === "opt-in");
  const form = useSeededForm(record, (stored) => ({
    ...connectionSettingsTextFrom(stored, pageProtocol),
    ...turnProviderTextFrom(stored),
  }));
  const { seed, values } = form;
  // Absent until a save is tried: the fields then show what is wrong with the
  // stored lists.
  const [readErrors, setReadErrors] = useState<
    ConnectionSettingsErrors | undefined
  >();
  const errors = readErrors ?? storedRelayFieldErrors(seed);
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
  const tokenNeeded = runNeedsTurnToken({
    ownRelay: record.ownRelay,
    allowedRelays,
  });
  const tokenStatus = turnProviderTokenStatus(
    savedProvider?.keyId,
    tokenSaved,
    tokenNeeded,
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);
  const connection = record.exchangeFile.connection;
  const invitationRelay =
    connection.channel === "webrtc" ? connection.invitationRelay : undefined;

  function edit(fields: Partial<ConnectionSettingsText & TurnProviderText>) {
    form.edit(fields);
    setSaved(false);
  }

  function save() {
    const read = connectionSettingsEdits(
      values,
      signalingServerText(seed, pageProtocol),
      pageProtocol,
    );
    const provider = turnProviderRead(
      values,
      seed.ownRelay?.provider,
      allowedRelays,
    );
    setReadErrors(read.ok ? {} : read.errors);
    setProviderErrors(provider.ok ? {} : provider.errors);
    if (!read.ok || !provider.ok) return;
    setSaving(true);
    setSaved(false);
    setFailed(false);
    const entered = withTurnProvider(read.edits, provider.provider);
    form
      .save(() =>
        onSave(
          (stored) =>
            connectionSettingsEditsOver(
              entered,
              provider.token !== undefined,
              seed,
              stored,
            ),
          provider.token,
        ),
      )
      .then(
        () => {
          setSaving(false);
          setSaved(true);
          setReadErrors(undefined);
        },
        () => {
          setSaving(false);
          setFailed(true);
        },
      );
  }

  return (
    <div className={styles.callout}>
      <SettingsSection
        title="Connection settings"
        summary={
          connection.channel === "webrtc" && (
            <span className={styles.wrapLongText}>
              {sanitizeForDisplay(connection.server.host)}
            </span>
          )
        }
        opens={
          Object.values(errors).some((error) => error !== undefined) ||
          (tokenNeeded && tokenSaved === false)
        }
      >
        <Stack gap="sm" mt="sm">
          <TextInput
            label="Coordination server"
            description={SERVER_FIELD_DESCRIPTION}
            value={values.server}
            error={errors.server}
            errorProps={{ role: "alert" }}
            onChange={(event) => edit({ server: event.currentTarget.value })}
          />
          {!offersSwitch && <p className={styles.small}>{RELAY_INTRO}</p>}
          {offersSwitch && (
            <Switch
              label={DEFAULT_RELAY_SWITCH_LABEL}
              description={DEFAULT_RELAY_SWITCH_HELP}
              checked={values.defaultRelayOn}
              onChange={(event) =>
                edit({ defaultRelayOn: event.currentTarget.checked })
              }
            />
          )}
          <RelayFields
            text={values}
            errors={errors}
            onChange={edit}
            turnKeySet={values.keyId.trim() !== ""}
            errorsAnnounced
          />
          <TurnProviderFields
            text={values}
            errors={providerErrors}
            tokenDescription={
              tokenStatus === undefined
                ? TURN_PROVIDER_TOKEN_AT_REST
                : `${tokenStatus} ${TURN_PROVIDER_TOKEN_AT_REST}`
            }
            onChange={edit}
            errorsAnnounced
          />
        </Stack>
        {failed && (
          <SpokenAlert
            color="error"
            title="That could not be saved"
            mt="sm"
            mb="sm"
          >
            These settings were not saved. Nothing changed; try again.
            <OpensSection />
          </SpokenAlert>
        )}
        <SectionStatus>
          {saved && !failed && (
            <p className={`${styles.small} ${styles.statusLineOk}`}>
              Connection settings saved.
            </p>
          )}
        </SectionStatus>
        <BusyButton mt="sm" onClick={save} busy={saving}>
          Save connection settings
        </BusyButton>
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
      </SettingsSection>
    </div>
  );
}
