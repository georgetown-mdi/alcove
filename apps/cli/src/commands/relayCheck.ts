import type { Argv, Arguments } from "yargs";

import {
  relayHostStatement,
  relayHostStatementLines,
} from "@alcove/relay/relayCheck";
import { providerTurnEntryToMint } from "@alcove/relay/turnProvider";
import type { WebRTCConnectionConfig } from "@alcove/connection-settings/connection";
import { settingsUnreadByRelayCommands } from "@alcove/party-files/configFilePaths";

import {
  mintProviderTurn,
  providerTurnMintStatement,
} from "../connection/webrtc/providerTurn";
import type { ProviderTurnRun } from "../connection/webrtc/providerTurn";
import {
  gatherRelayCandidate,
  relayCredentialForRun,
} from "../connection/webrtc/weriftPeer";
import { webSocketRelayDialsFor } from "../connection/webrtc/websocketRelayDial";
import { RELAY_CHECK_DOC_URL } from "../docLinks";
import type {
  RelayCandidateGathering,
  RelayCheckEnrollment,
  RelayCheckPlan,
} from "../doctor/relay";
import {
  enrollBeforeRelayCheck,
  relayCheckConnection,
  relayCheckPlan,
  runRelayCheck,
} from "../doctor/relay";
import { relayEnrollMissing } from "../doctor/relayRemedy";
import type { RelayEnrollMissing } from "../doctor/relayRemedy";
import type { WebSocketRelayAsking } from "../doctor/websocketRelay";
import type { DoctorReport } from "../doctor/verdict";
import {
  configFileFlag,
  EXCHANGE_CONFIG_FILE_DESCRIPTION,
  keyFileFlag,
  SHARED_KEY_FILE_DESCRIPTION,
} from "../optionDefinitions";
import { declarePositionals } from "../util/positionals";
import { loadConfigOpeningKeyStore } from "../config/exchangeConfig";
import { doctorOptions, runDoctorChecks } from "./doctor";

// `alcove relay check` asks the relays a webrtc run uses, and only when the
// operator names it. It prints the doctor verdict, `mode: "relay"`. Full
// behavior: docs/CLI.md, "Checking the relay of a WebRTC exchange"; the
// `--json` contract: docs/spec/CLI_DOCTOR.md.

/** What {@link checkRelay} is handed. */
export interface RelayCheckOptions {
  configFile: string;
  keyFile: string;
  /**
   * Writes one line of the host statement, before any request is made. The
   * caller writes it at every log level, `silent` included.
   */
  writeStatementLine: (line: string) => void;
  gather?: RelayCandidateGathering;
  /** Asks each WebSocket relay whether it admits the run's proof. */
  askWebSocket?: WebSocketRelayAsking;
  /**
   * The fetch the enrollment at the invitation relay's registrar, and the
   * mint of a provider turn entry's servers, send with.
   */
  fetch?: typeof globalThis.fetch;
  now?: Date;
  boundMs?: number;
  /** The caller reports the settings the file writes and a run does not use. */
  unusedReported?: boolean;
}

/**
 * Run `relay check` against the exchange a configuration and its key store
 * describe: refuse a configuration the check does not apply to, state the
 * hosts it contacts and those it does not, then contact what a run of the
 * configuration contacts -- the invitation's registrar where the run enrolls
 * there, the first TURN url the run lists and every WebSocket relay it
 * dials, each presented what the run presents -- and nothing else. A Vault
 * key store is read once the configuration's own checks pass, before any
 * relay is contacted.
 *
 * @internal exported for testing
 */
export async function checkRelay(
  options: RelayCheckOptions,
): Promise<DoctorReport> {
  const { plan, enrollment, enrollMissing } = await prepareRelayCheck(options);
  return runRelayCheck(plan, options.gather ?? gatherRelayCandidate, {
    files: { configFile: options.configFile, keyFile: options.keyFile },
    enrollMissing,
    ...(options.boundMs !== undefined && { boundMs: options.boundMs }),
    ...(enrollment !== undefined && { enrollment }),
    ...(options.askWebSocket !== undefined && {
      askWebSocket: options.askWebSocket,
    }),
  });
}

/** The line naming Vault before a check signs in to read `location`. */
function vaultSignInStatement(location: string): string {
  return `Signing in to read the shared secret from ${location}.`;
}

/** What {@link prepareRelayCheck} leaves for the relays to be asked. */
export interface PreparedRelayCheck {
  plan: RelayCheckPlan;
  /** The enrollment made at the registrar, where a run enrolls there. */
  enrollment?: RelayCheckEnrollment;
  /** What `alcove relay enroll` lacks to enroll the configuration. */
  enrollMissing: RelayEnrollMissing | undefined;
}

/**
 * Everything {@link checkRelay} does before it asks the relays: the
 * configuration's load and refusals, the mint, the host statement, and the
 * enrollment at the invitation's registrar where a run enrolls there.
 *
 * @internal exported for `alcove check --relay`, which asks the relays itself
 */
export async function prepareRelayCheck(
  options: Omit<RelayCheckOptions, "gather" | "askWebSocket" | "boundMs">,
): Promise<PreparedRelayCheck> {
  const { connection: loaded, authentication } =
    await loadConfigOpeningKeyStore(
      { configFile: options.configFile, keyFile: options.keyFile },
      {
        unread: settingsUnreadByRelayCommands(),
        flagsReported: options.unusedReported,
        unusedReported: options.unusedReported,
      },
      (connection, keyStore) => {
        relayCheckConnection(connection);
        if (keyStore.kind === "vault")
          options.writeStatementLine(vaultSignInStatement(keyStore.location));
      },
    );
  // The refusals the configuration alone decides came before the key store
  // opened, so this call returns the connection; each comes before the mint,
  // the first request. A minted url never takes the run's derived credential
  // and the mint leaves the WebSocket relays as they are.
  const configured = relayCheckConnection(loaded);
  const role = configured.role;
  const websocketDials =
    role === undefined
      ? []
      : await webSocketRelayDialsFor(
          configured,
          authentication.sharedSecret,
          role,
        );
  const runRelayCredential = await relayCredentialForRun(
    configured,
    authentication.sharedSecret,
    options.now ?? new Date(),
  );
  const minted = await mintProviderTurnStated(configured, options);
  const connection =
    minted === undefined
      ? configured
      : relayCheckConnection(minted.connection, minted.provider);
  const plan = relayCheckPlan(
    connection,
    runRelayCredential,
    websocketDials,
    minted,
    configured,
  );
  for (const line of relayHostStatementLines(
    relayHostStatement(plan, connection),
  ))
    options.writeStatementLine(line);
  const enrollMissing = relayEnrollMissing(loaded);
  if (plan.registrar?.contacted !== true) return { plan, enrollMissing };
  return {
    plan,
    enrollMissing,
    enrollment: await enrollBeforeRelayCheck(
      plan.registrar.url,
      authentication.sharedSecret,
      options.fetch,
    ),
  };
}

/**
 * Mint the provider `turn` entry a run of `connection` mints, as the run
 * mints it, after a statement line naming the provider the mint contacts.
 * `undefined`, with nothing written or contacted, where the run mints none.
 */
async function mintProviderTurnStated(
  connection: WebRTCConnectionConfig,
  options: Pick<RelayCheckOptions, "writeStatementLine" | "fetch">,
): Promise<ProviderTurnRun | undefined> {
  const entry = providerTurnEntryToMint(connection);
  if (entry === undefined) return undefined;
  options.writeStatementLine(providerTurnMintStatement(entry.provider));
  return mintProviderTurn(
    connection,
    options.fetch === undefined ? {} : { fetch: options.fetch },
  );
}

export function builder(cmd: Argv): Argv {
  return doctorOptions(
    declarePositionals(cmd, { command: "relay check", usage: "" })
      .option("config-file", {
        type: "string",
        describe: EXCHANGE_CONFIG_FILE_DESCRIPTION,
      })
      .option("key-file", {
        type: "string",
        describe: SHARED_KEY_FILE_DESCRIPTION,
      }),
  )
    .usage("Usage: $0 relay check [options]")
    .epilog(
      "Asks the TURN relay a run allocates on, the first the " +
        "configuration lists, for a relay address, and each " +
        "WebSocket relay a run dials whether it admits the run's " +
        "proof, after naming the hosts it contacts and those it does " +
        "not. Where a run " +
        "enrolls at the registrar the invitation names, first " +
        "enrolls the exchange's relay key there, as a run does. It " +
        "contacts no other relay host. " +
        `See ${RELAY_CHECK_DOC_URL}`,
    );
}

/** Handler for `alcove relay check`. */
export function handler(argv: Arguments): Promise<void> {
  return runDoctorChecks(argv, "relay", "relay-check", (writeStatementLine) =>
    checkRelay({
      configFile: configFileFlag(argv),
      keyFile: keyFileFlag(argv),
      writeStatementLine,
    }),
  );
}
