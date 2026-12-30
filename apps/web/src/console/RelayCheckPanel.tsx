import { useEffect, useRef, useState } from "react";

import { Button, Group, Stack, Text } from "@mantine/core";

import {
  fetchRelayCheckOffer,
  startRelayCheck,
} from "@psi/jobClient/relayCheckClient";
import { BusyButton } from "@components/BusyButton";
import { StatusRegion } from "@components/StatusRegion";
import { afterRegionEmptied } from "@components/useDeferredAnnouncement";
import styles from "@styles/app.module.css";

import {
  RELAY_CHECK_AGAIN_LABEL,
  RELAY_CHECK_CANCEL_LABEL,
  RELAY_CHECK_START_LABEL,
} from "@exchange/exchangeRelayCheckModel";
import {
  RELAY_CHECK_INTRO,
  RELAY_CHECK_OPEN_LABEL,
  RELAY_CHECK_RUNNING,
  RELAY_CHECK_UNREADABLE,
  relayCheckLinesShown,
  relayCheckOutcomeText,
  relayCheckPanelState,
  relayCheckStatusLabel,
  relayCheckUnavailableText,
  relayCheckVerdictSummary,
} from "./relayCheckModel";

import type { ReactNode, RefObject } from "react";

import type { RelayCheckHost } from "@alcove/console-job-api/relayCheckResponses";
import type { RelayCheckOffer } from "@psi/jobClient/relayCheckClient";

import type { RelayCheckPanelState } from "./relayCheckModel";

type AvailableOffer = Extract<RelayCheckOffer, { kind: "available" }>;

function HostList({ hosts }: { hosts: ReadonlyArray<RelayCheckHost> }) {
  return (
    <ul>
      {hosts.map(({ host, explanation }, index) => (
        <li key={index}>
          <span className={styles.mono}>{host}</span>
          {explanation.map((line, lineIndex) => (
            <Text size="sm" key={lineIndex}>
              {line}
            </Text>
          ))}
        </li>
      ))}
    </ul>
  );
}

/** What the check would contact, under a heading the answer to opening it
 * focuses. */
function ContactedHosts({
  offer: { statement },
  headingRef,
}: {
  offer: AvailableOffer;
  headingRef: RefObject<HTMLParagraphElement | null>;
}) {
  return (
    <>
      <Text size="sm" ref={headingRef} tabIndex={-1}>
        {statement.contactedHeading}
      </Text>
      <HostList hosts={statement.contacted} />
      {statement.notContacted !== undefined && (
        <>
          <Text size="sm">{statement.notContacted.heading}</Text>
          <HostList hosts={statement.notContacted.hosts} />
        </>
      )}
      <Text size="sm">{statement.closing}</Text>
    </>
  );
}

/** How the check ended: its verdict in the CLI's words, or why there is none. */
function RelayCheckAnswer({
  outcome,
}: {
  outcome: Extract<RelayCheckPanelState, { step: "done" }>["outcome"];
}) {
  if (outcome.kind !== "verdict")
    return <Text size="sm">{relayCheckOutcomeText(outcome)}</Text>;
  return (
    <>
      <Text size="sm">{relayCheckVerdictSummary(outcome.overall)}</Text>
      <ul>
        {relayCheckLinesShown(outcome.checks).map((check) => (
          <li key={check.id}>
            <Text size="sm">
              <strong>{relayCheckStatusLabel(check.status)}:</strong>{" "}
              {check.headline}
            </Text>
            {check.meaning !== undefined && (
              <Text size="sm">What this means: {check.meaning}</Text>
            )}
            {check.action !== undefined && (
              <Text size="sm">What to do: {check.action}</Text>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The console's relay check: the hosts `alcove relay check` contacts for the
 * working folder's `alcove.yaml` and `.alcove.key`, read from the console
 * before any is contacted, then the check itself, run by the console's CLI
 * only when the operator starts it, and its verdict in the CLI's words.
 * Shows nothing where the files name no relay to check. `note` is said above
 * whatever it shows.
 *
 * One button stays through every step, so a press keeps the focus and the
 * status region before it speaks the answer. The list of hosts takes the focus
 * instead, since the same button then starts the check.
 */
export function RelayCheckPanel({ note }: { note?: string | undefined }) {
  const [state, setState] = useState<RelayCheckPanelState>({ step: "reading" });
  // The answer the panel finds as it appears was not asked for.
  const [asked, setAsked] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const hostsRef = useRef<HTMLParagraphElement>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    let current = true;
    void fetchRelayCheckOffer().then((offer) => {
      if (current) setState(relayCheckPanelState(offer, false));
    });
    return () => {
      current = false;
    };
  }, []);

  const { step } = state;
  useEffect(() => {
    const panel = panelRef.current;
    if (step === "hosts" && panel?.contains(document.activeElement))
      hostsRef.current?.focus();
    if (step === "closed" && cancelled.current)
      panel?.querySelector("button")?.focus();
    cancelled.current = false;
  }, [step]);

  async function open(): Promise<void> {
    setAsked(true);
    setState({ step: "opening" });
    setState(
      relayCheckPanelState(
        await afterRegionEmptied(fetchRelayCheckOffer()),
        true,
      ),
    );
  }

  async function start(offer: AvailableOffer): Promise<void> {
    setState({ step: "checking", offer });
    const outcome = await startRelayCheck(offer.configurationDigest);
    setState({ step: "done", outcome });
  }

  if (state.step === "reading" || state.step === "hidden") return null;

  const unavailable = state.step === "unavailable" && (
    <Text size="sm">{relayCheckUnavailableText(state.offer.reason)}</Text>
  );
  const action =
    state.step === "hosts" || state.step === "checking"
      ? { label: RELAY_CHECK_START_LABEL, run: () => start(state.offer) }
      : state.step === "unavailable" || state.step === "done"
        ? { label: RELAY_CHECK_AGAIN_LABEL, run: open }
        : { label: RELAY_CHECK_OPEN_LABEL, run: open };
  return (
    <Stack gap="xs" mt="xs" className={styles.wrapLongText} ref={panelRef}>
      {note !== undefined && <Text size="sm">{note}</Text>}
      {(state.step === "closed" || state.step === "opening") && (
        <Text size="sm">{RELAY_CHECK_INTRO}</Text>
      )}
      {(state.step === "hosts" || state.step === "checking") && (
        <ContactedHosts offer={state.offer} headingRef={hostsRef} />
      )}
      {!asked && unavailable}
      <StatusRegion>{asked && spokenAnswer(state, unavailable)}</StatusRegion>
      <Group>
        <BusyButton
          {...(state.step === "hosts" || state.step === "checking"
            ? {}
            : { variant: "default" })}
          className={styles.wrapLabel}
          busy={state.step === "opening" || state.step === "checking"}
          onClick={() => void action.run()}
        >
          {action.label}
        </BusyButton>
        {state.step === "hosts" && (
          <Button
            variant="default"
            className={styles.wrapLabel}
            onClick={() => {
              cancelled.current = true;
              setState({ step: "closed", unreadable: false });
            }}
          >
            {RELAY_CHECK_CANCEL_LABEL}
          </Button>
        )}
      </Group>
    </Stack>
  );
}

/** What the status region holds in `state`. */
function spokenAnswer(
  state: RelayCheckPanelState,
  unavailable: ReactNode,
): ReactNode {
  if (state.step === "closed" && state.unreadable)
    return <Text size="sm">{RELAY_CHECK_UNREADABLE}</Text>;
  if (state.step === "checking")
    return <Text size="sm">{RELAY_CHECK_RUNNING}</Text>;
  if (state.step === "done")
    return <RelayCheckAnswer outcome={state.outcome} />;
  return unavailable;
}
