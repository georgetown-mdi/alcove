import { useState } from "react";

import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";

import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import styles from "@styles/app.module.css";

import { LEFT_OUT_BY_ALLOWED_RELAYS } from "@exchange/keptConfigurationReviewModel";

import {
  NO_RELAY_PROBLEMS,
  ownRelayEnrollmentNotice,
  ownRelayFromDraft,
  relayProblemsOf,
} from "./signalingServerModel";
import {
  OPENED_ALLOWED_RELAYS_ONLY,
  OPENED_NO_ALLOWED_RELAYS,
  OPENED_RELAY_EDITED_NOTE,
  OPENED_SIGNALING_SERVER_NOTE,
  openedAllowedRelays,
  openedRelayTurnUrls,
  openedSignalingServer,
} from "./mountedConfiguration";
import {
  OPENED_NO_OWN_RELAY,
  OPENED_NO_RELAY_WITHOUT_ACCOUNT,
  RELAY_ACCOUNT_KEPT,
  RELAY_ACCOUNT_REMOVED,
  RELAY_CHECK_READS_SAVED_FILE,
  allowedRelaysToBe,
  relayAccounts,
  relaysLeftOut,
} from "./openedRelayModel";
import { OwnRelayFields } from "./SignalingServerCard";
import { RelayCheckPanel } from "./RelayCheckPanel";

import type { DisclosedTurnEntry } from "@alcove/console-job-api/disclosedConfiguration";
import type { MountedConfigurationState } from "./mountedConfiguration";
import type { OpenedRelay } from "./useOpenedRelay";
import type { OtherSettings } from "./useOtherSettings";

function Mono({ children }: { children: string }) {
  return <span className={styles.mono}>{sanitizeForDisplay(children)}</span>;
}

/** One relay the file holds an account for, which these fields do not edit. */
function RelayAccount({
  entry,
  removed,
  fixed,
  onRemove,
}: {
  entry: DisclosedTurnEntry;
  removed: boolean;
  fixed: boolean;
  onRemove: (removed: boolean) => void;
}) {
  const relay =
    "url" in entry ? entry.url : TURN_PROVIDER_NAMES[entry.provider];
  return (
    <Group gap="sm">
      <Text size="sm">
        Relay <Mono>{relay}</Mono>.{" "}
        {removed ? RELAY_ACCOUNT_REMOVED : RELAY_ACCOUNT_KEPT}
      </Text>
      <Button
        size="xs"
        variant="subtle"
        disabled={fixed}
        aria-label={`${removed ? "Keep" : "Remove"} relay ${sanitizeForDisplay(relay)}`}
        onClick={() => onRemove(!removed)}
      >
        {removed ? "Keep" : "Remove"}
      </Button>
    </Group>
  );
}

/**
 * The coordination server an opened webrtc configuration run in place names,
 * and its relays, under the WebRTC transport choice. The relays it names of
 * its own are edited in the fields a new invitation has
 * ({@link OwnRelayFields}), except the ones with an account, which are kept or
 * removed. A save writes the edit into the file.
 */
export function OpenedCoordinationServer({
  configuration,
  relay,
  otherSettings,
  configurationGeneration,
}: {
  configuration: MountedConfigurationState;
  relay: OpenedRelay;
  /** Holds the edit of `connection.allowed_relays`, where there is one. */
  otherSettings: OtherSettings;
  /** Changes when the file is written, which starts the relay check afresh. */
  configurationGeneration: number;
}) {
  const [open, setOpen] = useState(relay.problems !== undefined);
  const [checked, setChecked] = useState(false);
  const server = openedSignalingServer(configuration);
  if (server === undefined) return null;

  const read = ownRelayFromDraft(relay.draft);
  const own = read.ok ? read.ownRelay : undefined;
  const accounts = relayAccounts(relay.file);
  const keptAccounts = accounts.filter(
    (_entry, place) => !relay.removedAccounts.includes(place),
  );
  const fileUrls = new Set(
    (relay.file?.turn ?? []).flatMap((entry) =>
      "url" in entry ? [entry.url] : [],
    ),
  );
  const invitationUrls = openedRelayTurnUrls(configuration).filter(
    (url) => !fileUrls.has(url),
  );
  const allowedRelays = allowedRelaysToBe(
    openedAllowedRelays(configuration),
    otherSettings.toSave?.values["connection.allowed_relays"],
  );
  const leftOut =
    allowedRelays !== undefined && allowedRelays.length > 0
      ? relaysLeftOut(own, keptAccounts, allowedRelays)
      : [];
  const enrollment = ownRelayEnrollmentNotice(own, { unsaved: relay.edited });

  return (
    <Stack gap="xs" mt="xs" className={styles.wrapLongText}>
      <Text size="sm">
        Connects through <Mono>{server}</Mono>.
      </Text>
      {invitationUrls.length > 0 && (
        <Text size="sm">
          Relays through <Mono>{invitationUrls.join(", ")}</Mono> when a direct
          connection fails, as the invitation you accepted named it.
        </Text>
      )}
      {accounts.map((entry, place) => (
        <RelayAccount
          key={place}
          entry={entry}
          removed={relay.removedAccounts.includes(place)}
          fixed={relay.fixed}
          onRemove={(removed) => relay.onRemoveAccount(place, removed)}
        />
      ))}
      <OwnRelayFields
        use="openedConfiguration"
        noRelaySummary={
          keptAccounts.length > 0
            ? OPENED_NO_RELAY_WITHOUT_ACCOUNT
            : OPENED_NO_OWN_RELAY
        }
        relay={relay.draft}
        problems={
          relay.problems ??
          (checked && !read.ok ? relayProblemsOf(read) : NO_RELAY_PROBLEMS)
        }
        open={open}
        fixed={relay.fixed}
        onChange={relay.onDraft}
        onOpen={() => {
          setChecked(false);
          setOpen(true);
        }}
        onDone={() => {
          setChecked(true);
          setOpen(!read.ok);
        }}
        onRemove={relay.onRemove}
      />
      {allowedRelays !== undefined &&
        (allowedRelays.length > 0 ? (
          <Text size="sm">
            Allowed relays: <Mono>{allowedRelays.join(", ")}</Mono>.{" "}
            {OPENED_ALLOWED_RELAYS_ONLY}
          </Text>
        ) : (
          <Text size="sm">{OPENED_NO_ALLOWED_RELAYS}</Text>
        ))}
      {leftOut.map((url, index) => (
        <Text size="sm" key={index}>
          Your relay <Mono>{url}</Mono>
          {LEFT_OUT_BY_ALLOWED_RELAYS}
        </Text>
      ))}
      {enrollment !== undefined && (
        <Alert
          role="note"
          color="info"
          icon={<IconInfoCircle aria-hidden />}
          title="Enroll this exchange at your relay"
        >
          {enrollment}
        </Alert>
      )}
      {relay.edited && <Text size="sm">{OPENED_RELAY_EDITED_NOTE}</Text>}
      <Text size="sm" c="dimmed">
        {OPENED_SIGNALING_SERVER_NOTE}
      </Text>
      {(relay.file !== undefined || invitationUrls.length > 0) && (
        <RelayCheckPanel
          key={configurationGeneration}
          note={relay.edited ? RELAY_CHECK_READS_SAVED_FILE : undefined}
        />
      )}
    </Stack>
  );
}
