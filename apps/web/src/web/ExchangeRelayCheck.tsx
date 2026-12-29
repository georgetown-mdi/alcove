import { useEffect, useRef, useState } from "react";

import { Button, Group, Stack, Text } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import { StatusRegion } from "@components/StatusRegion";
import { runExchangeRelayCheck } from "@psi/transport/exchangeRelayCheck";
import styles from "@styles/app.module.css";

import {
  EXCHANGE_RELAY_CHECK_ERROR,
  EXCHANGE_RELAY_CHECK_INTRO,
  EXCHANGE_RELAY_CHECK_RUNNING,
  RELAY_CHECK_AGAIN_LABEL,
  RELAY_CHECK_CANCEL_LABEL,
  RELAY_CHECK_START_LABEL,
  exchangeRelayCheckLineShown,
  exchangeRelayCheckOffered,
  exchangeRelayCheckStatement,
  exchangeRelayCheckVerdict,
} from "@exchange/exchangeRelayCheckModel";

import type {
  ExchangeRelayCheckDependencies,
  ExchangeRelayCheckSubject,
} from "@psi/transport/exchangeRelayCheck";
import type { RelayUrls } from "@psi/transport/ownRelaySetting";

import type {
  ExchangeRelayCheckHost,
  ExchangeRelayCheckLineShown,
} from "@exchange/exchangeRelayCheckModel";

/** The control that shows the hosts a check contacts, before any is contacted. */
export const EXCHANGE_RELAY_CHECK_OPEN_LABEL = "Check relays";

// Every step past closed names the hosts it was entered under, so a step
// entered under other hosts than the current ones shows as closed.
type CheckState =
  | { step: "closed" }
  | { step: "hosts"; hostsKey: string }
  | { step: "checking"; hostsKey: string }
  | {
      step: "done";
      hostsKey: string;
      lines: Array<ExchangeRelayCheckLineShown>;
    }
  | { step: "error"; hostsKey: string };

const CLOSED: CheckState = { step: "closed" };

function HostList({ hosts }: { hosts: ReadonlyArray<ExchangeRelayCheckHost> }) {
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

/** A check's verdict and its line for each relay. */
export function ExchangeRelayCheckReport({
  verdict,
  lines,
}: {
  verdict: string;
  lines: ReadonlyArray<ExchangeRelayCheckLineShown>;
}) {
  return (
    <>
      <Text size="sm">{verdict}</Text>
      <ul>
        {lines.map((line, index) => (
          <li key={index}>
            <Text size="sm">
              <span className={styles.mono}>{line.url}</span>{" "}
              <strong>
                {line.status ?? (line.works ? "Works" : "Does not work")}
              </strong>
              {line.summary !== undefined && `: ${line.summary}`}
            </Text>
            {line.meaning !== undefined && (
              <Text size="sm">What this means: {line.meaning}</Text>
            )}
            {line.action !== undefined && (
              <Text size="sm">What to do: {line.action}</Text>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * The check of an exchange's relays, in its connection settings: offered
 * where a run of the exchange lists a relay, it shows the hosts it contacts
 * when the user opens it, contacts them only when the user starts it, and
 * reports for each relay whether it works and, where it does not, why and
 * what to change. A change of the hosts closes it and aborts a check still
 * running, as unmounting does, so the hosts shown are always the ones a
 * start contacts and a result is shown only under the hosts it checked.
 *
 * One button stays through every step, so a press keeps the focus and the
 * status region before it speaks the answer. The list of hosts takes the focus
 * instead, since the same button then starts the check.
 */
export function ExchangeRelayCheck({
  subject,
  invitationRelay,
  relayRegistrationOffered = false,
  relayRegistrationRenewedByRuns = false,
  scope,
  dependencies,
}: {
  subject: ExchangeRelayCheckSubject;
  /** The relay the accepted invitation names, which a line's words name. */
  invitationRelay?: RelayUrls;
  /** Relay registration follows on the page, so a line's words point at it. */
  relayRegistrationOffered?: boolean;
  /** Each run registers its new relay key where Relay registration enrolls
   * it. */
  relayRegistrationRenewedByRuns?: boolean;
  /** A sentence after the intro saying which settings are checked. */
  scope?: string;
  /** Tests only. */
  dependencies?: ExchangeRelayCheckDependencies;
}) {
  const [entered, setState] = useState<CheckState>(CLOSED);
  const hostsKey = JSON.stringify(subject.hosts);
  // Aborted when the hosts change or the component unmounts; every check
  // started under these hosts runs under it.
  const hostsAbort = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const abort = new AbortController();
    hostsAbort.current = abort;
    setState(CLOSED);
    return () => abort.abort();
  }, [hostsKey]);
  const state =
    entered.step !== "closed" && entered.hostsKey !== hostsKey
      ? CLOSED
      : entered;
  const statement = exchangeRelayCheckStatement(subject.hosts);
  const panelRef = useRef<HTMLDivElement>(null);
  const hostsRef = useRef<HTMLParagraphElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    const panel = panelRef.current;
    if (state.step === "hosts" && panel?.contains(document.activeElement))
      hostsRef.current?.focus();
    if (state.step === "closed" && cancelled.current)
      panel?.querySelector("button")?.focus();
    cancelled.current = false;
  }, [state.step]);

  if (!exchangeRelayCheckOffered(subject.hosts)) return null;

  async function start(): Promise<void> {
    const signal = hostsAbort.current?.signal;
    if (signal === undefined) return;
    setState({ step: "checking", hostsKey });
    try {
      const lines = await runExchangeRelayCheck(subject, signal, dependencies);
      setState({
        step: "done",
        hostsKey,
        lines: lines.map((line) =>
          exchangeRelayCheckLineShown(line, {
            hosts: subject.hosts,
            ...(invitationRelay !== undefined && { invitationRelay }),
            relayRegistrationOffered,
            relayRegistrationRenewedByRuns,
          }),
        ),
      });
    } catch {
      if (!signal.aborted) setState({ step: "error", hostsKey });
    }
  }

  const { step } = state;
  const hostsShown = step === "hosts" || step === "checking";
  const action = hostsShown
    ? { label: RELAY_CHECK_START_LABEL, run: () => void start() }
    : {
        label:
          step === "closed"
            ? EXCHANGE_RELAY_CHECK_OPEN_LABEL
            : RELAY_CHECK_AGAIN_LABEL,
        run: () => setState({ step: "hosts", hostsKey }),
      };
  return (
    <Stack gap="xs" mt="xs" ref={panelRef}>
      {step === "closed" && (
        <Text size="sm">
          {EXCHANGE_RELAY_CHECK_INTRO}
          {scope !== undefined && ` ${scope}`}
        </Text>
      )}
      {hostsShown && (
        <>
          <Text size="sm" ref={hostsRef} tabIndex={-1}>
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
      )}
      <StatusRegion>
        {state.step === "checking" && (
          <Text size="sm">{EXCHANGE_RELAY_CHECK_RUNNING}</Text>
        )}
        {state.step === "done" && (
          <ExchangeRelayCheckReport
            verdict={exchangeRelayCheckVerdict(state.lines)}
            lines={state.lines}
          />
        )}
        {state.step === "error" && (
          <Text size="sm">{EXCHANGE_RELAY_CHECK_ERROR}</Text>
        )}
      </StatusRegion>
      <Group>
        <BusyButton
          {...(hostsShown ? {} : { variant: "default" })}
          busy={step === "checking"}
          onClick={action.run}
        >
          {action.label}
        </BusyButton>
        {step === "hosts" && (
          <Button
            variant="default"
            onClick={() => {
              cancelled.current = true;
              setState(CLOSED);
            }}
          >
            {RELAY_CHECK_CANCEL_LABEL}
          </Button>
        )}
      </Group>
    </Stack>
  );
}
