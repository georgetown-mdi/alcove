import { Fragment, useEffect, useRef, useState } from "react";

import {
  Alert,
  Button,
  Group,
  Stack,
  Text,
  TextInput,
  Textarea,
  VisuallyHidden,
} from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import styles from "@styles/app.module.css";

import {
  deleteSignalingServer,
  putSignalingServer,
} from "@psi/jobClient/signalingServerClient";
import { BusyButton } from "@components/BusyButton";
import { OWN_RELAY_REFUSED_PREFIX } from "@alcove/console-job-api/signalingServer";
import { SettingSummaryLine } from "@components/SettingSummaryLine";
import { focusNotMovedFrom } from "@components/focusWhenGone";
import { useOpenCloseFocus } from "@components/useOpenCloseFocus";
import { useSpokenAfterOthers } from "@components/useDeferredAnnouncement";

import {
  EMPTY_OWN_RELAY_DRAFT,
  HOSTED_WEB_APP_ADDRESS,
  HOSTED_WEB_APP_FILL_NOTE,
  NO_RELAY_PROBLEMS,
  NO_RELAY_SUMMARY,
  UNENCRYPTED_SERVER_INVITATION_NOTE,
  ownRelayDraft,
  ownRelayEnrollmentNotice,
  ownRelayFromDraft,
  ownRelaySummary,
  ownTurnRelayFieldDescription,
  ownWebSocketRelayFieldDescription,
  relayProblemsOf,
  signalingServerAddress,
  signalingServerReachProblem,
} from "./signalingServerModel";
import { usePickerFocus } from "./stageFocus";

import type { ReactNode } from "react";

import type {
  JobOwnRelay,
  SignalingServerProjection,
} from "@alcove/console-job-api/signalingServer";
import type {
  OwnRelayDraft,
  OwnRelayFieldsFor,
  OwnRelayProblems,
} from "./signalingServerModel";

function problemText(problems: ReadonlyArray<string>): string | undefined {
  return problems.length > 0 ? problems.join(" ") : undefined;
}

function anyRelayProblem(problems: OwnRelayProblems): boolean {
  return Object.values(problems).some((list) => list.length > 0);
}

const REACH_TITLE = "Your partner may not reach this server";

const ENROLLMENT_TITLE = "Enroll this exchange at your relay";

const SUPERSEDED_MESSAGE =
  "Another change to the address took effect first. Check the address below " +
  "and set it again.";

const UNREACHABLE_CONSOLE_MESSAGE =
  "The console did not answer. Check that it is still running, then set the " +
  "address again.";

/** The relay the console holds for its own invitations, each url escaped for
 * display: its TURN urls, its WebSocket relay, and its registrar. */
function HeldOwnRelay({ relay }: { relay: JobOwnRelay }) {
  const sentences: Array<ReactNode> = [];
  if (relay.turn !== undefined)
    sentences.push(
      <Fragment key="turn">
        Relays through{" "}
        <span className={styles.mono}>
          {sanitizeForDisplay(relay.turn.join(", "))}
        </span>{" "}
        when a direct connection fails, and the invitation names it for your
        partner.
      </Fragment>,
    );
  if (relay.websocket !== undefined)
    sentences.push(
      <Fragment key="websocket">
        Falls back to the WebSocket relay{" "}
        <span className={styles.mono}>
          {sanitizeForDisplay(relay.websocket)}
        </span>{" "}
        when no other connection opens, and the invitation names it for your
        partner.
      </Fragment>,
    );
  if (relay.relayRegistrar !== undefined)
    sentences.push(
      <Fragment key="registrar">
        The relay key is registered at{" "}
        <span className={styles.mono}>
          {sanitizeForDisplay(relay.relayRegistrar.url)}
        </span>{" "}
        under the exchange id{" "}
        <span className={styles.mono}>
          {sanitizeForDisplay(relay.relayRegistrar.exchangeId)}
        </span>
        .
      </Fragment>,
    );
  return (
    <Text size="sm">
      {sentences.map((sentence, index) => (
        <Fragment key={index}>
          {index > 0 && " "}
          {sentence}
        </Fragment>
      ))}
    </Text>
  );
}

/**
 * The relay fields of the coordination server form and of an opened
 * configuration, shown as one line until the operator opens them: no relay
 * (`noRelaySummary`), with Set a relay, or the relay the fields set, with
 * Change and Remove. They show while `open`, or while a value is refused or
 * does not read as a relay. Done reads them and, where every value reads,
 * closes them. While `fixed` nothing here can be changed. `errorTakesFocus`
 * says that the card gives the first problem's field the focus, which reads it,
 * so that no problem is an alert that would cut that off.
 */
export function OwnRelayFields({
  use = "invitation",
  noRelaySummary = NO_RELAY_SUMMARY,
  relay,
  problems,
  errorTakesFocus = false,
  open,
  fixed = false,
  onChange,
  onOpen,
  onDone,
  onRemove,
}: {
  use?: OwnRelayFieldsFor;
  noRelaySummary?: string;
  relay: OwnRelayDraft;
  problems: OwnRelayProblems;
  errorTakesFocus?: boolean;
  open: boolean;
  fixed?: boolean;
  onChange: (change: Partial<OwnRelayDraft>) => void;
  onOpen: () => void;
  onDone: () => void;
  onRemove: () => void;
}) {
  const { fieldRef, actionRef, focusFieldNext, focusActionNext } =
    useOpenCloseFocus<HTMLTextAreaElement>();
  const read = ownRelayFromDraft(relay);
  const errorProps = errorTakesFocus ? {} : { role: "alert" };

  if (open || anyRelayProblem(problems) || !read.ok)
    return (
      <Stack gap="xs">
        <Textarea
          ref={fieldRef}
          label="Relay (TURN) servers, optional"
          description={ownTurnRelayFieldDescription(use)}
          autosize
          minRows={2}
          value={relay.turn}
          readOnly={fixed}
          onChange={(event) => onChange({ turn: event.currentTarget.value })}
          error={problemText(problems.turn)}
          errorProps={errorProps}
        />
        <TextInput
          label="WebSocket relay url, optional"
          description={ownWebSocketRelayFieldDescription(use)}
          value={relay.websocket}
          readOnly={fixed}
          onChange={(event) =>
            onChange({ websocket: event.currentTarget.value })
          }
          error={problemText(problems.websocket)}
          errorProps={errorProps}
        />
        <TextInput
          label="Relay registrar address, optional"
          description="Where your relay keeps each exchange's key, if it runs the reference registrar: an https:// address."
          value={relay.registrarUrl}
          readOnly={fixed}
          onChange={(event) =>
            onChange({ registrarUrl: event.currentTarget.value })
          }
          error={problemText(problems.registrarUrl)}
          errorProps={errorProps}
        />
        <TextInput
          label="Exchange id at the registrar"
          description="The id the registrar keeps this exchange's key under. Choose one for this exchange that names neither party."
          value={relay.exchangeId}
          readOnly={fixed}
          onChange={(event) =>
            onChange({ exchangeId: event.currentTarget.value })
          }
          error={problemText(problems.exchangeId)}
          errorProps={errorProps}
        />
        <Button
          size="xs"
          variant="default"
          style={{ alignSelf: "flex-start" }}
          disabled={fixed}
          onClick={() => {
            focusActionNext();
            onDone();
          }}
        >
          Done
        </Button>
      </Stack>
    );

  return (
    <SettingSummaryLine
      summary={
        read.ownRelay !== undefined
          ? ownRelaySummary(read.ownRelay)
          : noRelaySummary
      }
      isSet={read.ownRelay !== undefined}
      settingName="relay"
      setLabel="Set a relay"
      actionRef={actionRef}
      actions={!fixed}
      onOpen={() => {
        focusFieldNext();
        onOpen();
      }}
      onRemove={() => {
        focusActionNext();
        onRemove();
      }}
    />
  );
}

/**
 * The coordination server a console WebRTC exchange connects through, under
 * the WebRTC transport choice, and the relay (TURN) server and WebSocket relay
 * its invitations name: shows what the console holds, naming a relay only
 * where one is set, or a form to set them, its relay fields behind one line
 * ({@link OwnRelayFields}). The address is a `wss://` server address or an
 * `https://` web app address, which the console resolves. The address starts
 * empty; the hosted web app's address is filled in only when the operator
 * chooses the action that names it and what it means. A relay set here
 * states, before the run, the step that enrolls the exchange's key at it.
 */
export function SignalingServerCard({
  server,
  onSet,
  onCleared,
}: {
  /** The server the console holds, null when none, undefined while unread. */
  server: SignalingServerProjection | null | undefined;
  onSet: (server: SignalingServerProjection) => void;
  onCleared: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [address, setAddress] = useState("");
  const [relay, setRelay] = useState<OwnRelayDraft>(EMPTY_OWN_RELAY_DRAFT);
  const [relayProblems, setRelayProblems] =
    useState<OwnRelayProblems>(NO_RELAY_PROBLEMS);
  const [relayOpen, setRelayOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const [justSet, setJustSet] = useState(false);
  const { triggerRef } = usePickerFocus(server === null || editing);
  const { fieldRef, focusFieldNext } = useOpenCloseFocus<HTMLInputElement>();
  const formRef = useRef<HTMLDivElement>(null);
  const [focusError, setFocusError] = useState(false);
  // Whether the address's error, and those of the relay fields, are left to the
  // field with the focus to read. Where not, they are alerts. Done in the relay
  // fields changes the second alone, so that an address's error already on the
  // page is not spoken again.
  const [addressTakesFocus, setAddressTakesFocus] = useState(false);
  const [relayTakesFocus, setRelayTakesFocus] = useState(false);
  const pressedSetRef = useRef<Element>(null);
  useEffect(() => {
    if (!focusError) return;
    setFocusError(false);
    formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
  }, [focusError]);

  function changeRelay(change: Partial<OwnRelayDraft>) {
    setRelay((draft) => ({ ...draft, ...change }));
  }

  function resetRelay(draft: OwnRelayDraft) {
    setRelay(draft);
    setRelayProblems(NO_RELAY_PROBLEMS);
    setRelayOpen(false);
  }

  function startEditing(held: SignalingServerProjection) {
    setAddress(held.webAppOrigin ?? signalingServerAddress(held));
    resetRelay(ownRelayDraft(held.ownRelay));
    setJustSet(false);
    focusFieldNext();
    setEditing(true);
  }

  function focusRefused() {
    const takesFocus = focusNotMovedFrom(pressedSetRef.current);
    setAddressTakesFocus(takesFocus);
    setRelayTakesFocus(takesFocus);
    setFocusError(takesFocus);
  }

  function closeRelay() {
    const read = ownRelayFromDraft(relay);
    if (!read.ok) {
      setRelayTakesFocus(false);
      setRelayProblems(relayProblemsOf(read));
      return;
    }
    resetRelay(read.ownRelay === undefined ? EMPTY_OWN_RELAY_DRAFT : relay);
  }

  async function save() {
    setRefusal(undefined);
    const read = ownRelayFromDraft(relay);
    if (!read.ok) {
      setRelayProblems(relayProblemsOf(read));
      focusRefused();
      return;
    }
    setRelayProblems(NO_RELAY_PROBLEMS);
    setSaving(true);
    const result = await putSignalingServer(
      address,
      undefined,
      read.ownRelay !== undefined ? { ownRelay: read.ownRelay } : undefined,
    );
    setSaving(false);
    if (result.kind === "ok") {
      setEditing(false);
      setAddress("");
      resetRelay(EMPTY_OWN_RELAY_DRAFT);
      setJustSet(true);
      onSet(result.server);
      return;
    }
    focusRefused();
    if (
      result.kind === "refused" &&
      result.message.startsWith(OWN_RELAY_REFUSED_PREFIX)
    ) {
      setRelayProblems({
        ...NO_RELAY_PROBLEMS,
        turn: [sanitizeForDisplay(result.message)],
      });
      return;
    }
    setRefusal(
      result.kind === "refused"
        ? sanitizeForDisplay(result.message)
        : result.kind === "superseded"
          ? SUPERSEDED_MESSAGE
          : UNREACHABLE_CONSOLE_MESSAGE,
    );
  }

  async function clear() {
    await deleteSignalingServer();
    setAddress("");
    resetRelay(EMPTY_OWN_RELAY_DRAFT);
    setJustSet(false);
    onCleared();
  }

  const reachProblem = server ? signalingServerReachProblem(server) : undefined;
  const enrollment = server
    ? ownRelayEnrollmentNotice(server.ownRelay)
    : undefined;
  // The review's own line says at the same moment that the invitation can be
  // created.
  const spokenSet = useSpokenAfterOthers(
    justSet && server && !editing
      ? [
          "The address was set.",
          ...(reachProblem !== undefined ? [`${REACH_TITLE}.`] : []),
          ...server.warnings.map((warning) => sanitizeForDisplay(warning)),
          ...(enrollment !== undefined ? [`${ENROLLMENT_TITLE}.`] : []),
        ].join(" ")
      : "",
  );

  if (server === undefined) return null;

  if (server !== null && !editing) {
    return (
      <Stack gap="xs" mt="xs" className={styles.wrapLongText}>
        <VisuallyHidden role="status">{spokenSet}</VisuallyHidden>
        <Text size="sm">
          Connects through{" "}
          <span className={styles.mono}>
            {sanitizeForDisplay(signalingServerAddress(server))}
          </span>
          {server.webAppOrigin !== undefined && (
            <>
              , the coordination server of the web app at{" "}
              <span className={styles.mono}>
                {sanitizeForDisplay(server.webAppOrigin)}
              </span>
              . The invitation link opens there
            </>
          )}
          .
        </Text>
        {server.webAppOrigin === undefined && (
          <Text size="sm" c="dimmed">
            With a coordination server's own address there is no link to share:
            you send your partner the invitation as text. Give a web app's
            https:// address instead to share a link.
          </Text>
        )}
        {reachProblem !== undefined && (
          <Alert
            role="note"
            color="info"
            icon={<IconInfoCircle aria-hidden />}
            title={REACH_TITLE}
          >
            {reachProblem}
          </Alert>
        )}
        {server.warnings.map((warning) => (
          <Alert
            key={warning}
            role="note"
            color="info"
            icon={<IconInfoCircle aria-hidden />}
          >
            {sanitizeForDisplay(warning)}
          </Alert>
        ))}
        {!server.secure && (
          <Text size="sm" c="dimmed">
            {UNENCRYPTED_SERVER_INVITATION_NOTE}
          </Text>
        )}
        {server.ownRelay !== undefined && (
          <HeldOwnRelay relay={server.ownRelay} />
        )}
        {enrollment !== undefined && (
          <Alert
            role="note"
            color="info"
            icon={<IconInfoCircle aria-hidden />}
            title={ENROLLMENT_TITLE}
          >
            {enrollment}
          </Alert>
        )}
        <Group gap="sm">
          <Button
            ref={triggerRef}
            size="xs"
            variant="default"
            onClick={() => startEditing(server)}
          >
            Change address or relay
          </Button>
          <BusyButton
            size="xs"
            variant="subtle"
            color="error"
            onClick={() => void clear()}
          >
            Clear address and relay
          </BusyButton>
        </Group>
      </Stack>
    );
  }

  return (
    <Stack ref={formRef} gap="xs" mt="xs">
      <VisuallyHidden role="status" />
      <TextInput
        ref={fieldRef}
        label="Coordination server or web app address"
        description="A coordination server's wss:// address, or an Alcove web app's https:// address, which names its own coordination server."
        placeholder="wss://... or https://..."
        value={address}
        onChange={(event) => setAddress(event.currentTarget.value)}
        error={refusal}
        errorProps={addressTakesFocus ? {} : { role: "alert" }}
      />
      <OwnRelayFields
        relay={relay}
        problems={relayProblems}
        errorTakesFocus={relayTakesFocus}
        open={relayOpen}
        onChange={changeRelay}
        onOpen={() => setRelayOpen(true)}
        onDone={closeRelay}
        onRemove={() => resetRelay(EMPTY_OWN_RELAY_DRAFT)}
      />
      <Group gap="sm">
        <BusyButton
          size="xs"
          busy={saving}
          disabled={address.trim() === ""}
          onClick={(event) => {
            pressedSetRef.current = event.currentTarget;
            void save();
          }}
        >
          Set address and relay
        </BusyButton>
        <Button
          size="xs"
          variant="subtle"
          className={styles.wrapLabel}
          onClick={() => setAddress(HOSTED_WEB_APP_ADDRESS)}
        >
          Use the Alcove web app's server
        </Button>
        {server !== null && (
          <Button size="xs" variant="subtle" onClick={() => setEditing(false)}>
            Cancel
          </Button>
        )}
      </Group>
      <Text size="sm" c="dimmed">
        {HOSTED_WEB_APP_FILL_NOTE}
      </Text>
    </Stack>
  );
}
