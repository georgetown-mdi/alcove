import { READINESS_BODY } from "@alcove/peerjs-broker/standaloneOptions";

import { startStandaloneBroker } from "../utils/standaloneBroker.ts";

import { CLI_IDENTITY, LEG_ENVIRONMENT_FAILURE } from "./legTypes.ts";
import { startCliInviter, startCliRelayInviter } from "./cliPeer.ts";
import { makeSignedCliParty } from "./signedCliPeer.ts";
import { startConsoleParty } from "./consolePeer.ts";
import { startLiveRelay } from "./liveRelay.ts";

import type {
  BrowserReceiptFiles,
  ConsoleAnswer,
  ConsoleJobOutcome,
  ConsoleLegStart,
  ConsoleWorkingFolderFiles,
  LiveLegCliOutcome,
  LiveLegStart,
  LiveRelayLegOutcome,
  LiveRelayLegStart,
  LiveRelayObservations,
  MadeIdentityFile,
  ReceiptVerification,
  SignedCliOutcome,
  SignedLegStart,
} from "./legTypes.ts";
import type { CliInviter } from "./cliPeer.ts";
import type { ConsoleParty } from "./consolePeer.ts";
import type { LiveRelay } from "./liveRelay.ts";
import type { SignedCliParty } from "./signedCliPeer.ts";
import type { StandaloneBroker } from "../utils/standaloneBroker.ts";

/**
 * The Node half of the live CLI-to-browser WebRTC leg, registered as vitest
 * browser commands on the `live-webrtc` project (apps/web/vite.config.ts).
 *
 * A browser test cannot spawn a broker or an `alcove` process, and this leg
 * needs both standing while it runs. Commands are the channel vitest provides
 * for exactly that, and they are what lets the browser test assert BOTH
 * parties' association tables in its own body rather than in a teardown hook,
 * where a mismatch would report as a run-level error instead of a failed
 * assertion.
 *
 * The state below is per vitest node process. The leg's broker, the signaling
 * probe's broker (`signalingProbe.test.ts`), the console leg's broker
 * (`consoleExchange.test.ts`), the relay case's broker
 * (`relayUnused.test.ts`), the signed leg's broker
 * (`signedScreensExchange.test.ts`) and the lossy-channel case's broker
 * (`lossyChannelRefusal.test.ts`) are held apart, so no file stops another's
 * broker.
 */

let broker: StandaloneBroker | undefined;
let inviter: CliInviter | undefined;
let probeBroker: StandaloneBroker | undefined;
let consoleBroker: StandaloneBroker | undefined;
let consoleParty: ConsoleParty | undefined;
let relayBroker: StandaloneBroker | undefined;
let relay: LiveRelay | undefined;
let relayInviter: CliInviter | undefined;
let signedBroker: StandaloneBroker | undefined;
let signedParty: SignedCliParty | undefined;
let lossyBroker: StandaloneBroker | undefined;
let lossyInviter: CliInviter | undefined;

/**
 * Start the broker on its own loopback origin, then an `alcove invite` waiting
 * at it, and hand the browser peer the invitation.
 *
 * The CLI is invited over `ws://`: the broker terminates no TLS, and the page
 * this leg runs on is itself plain HTTP, so the browser peer resolves the same
 * scheme from its own origin (PeerJS's `secure` default).
 */
async function startLeg(): Promise<LiveLegStart> {
  await stopLeg();
  broker = await startStandaloneBroker(LEG_ENVIRONMENT_FAILURE);
  inviter = await startCliInviter(
    `ws://127.0.0.1:${broker.port}${broker.path}`,
  );
  return {
    invitation: inviter.invitation,
    brokerOrigin: `http://127.0.0.1:${broker.port}`,
    readinessBody: broker.readinessBody,
    expectedReadinessBody: READINESS_BODY,
    cliIdentity: CLI_IDENTITY,
  };
}

/** Wait for the CLI party to finish and report what its run did. */
async function cliOutcome(): Promise<LiveLegCliOutcome> {
  if (inviter === undefined)
    throw new Error("no CLI party is running; the leg was never started");
  return await inviter.outcome();
}

/** Stop both processes and remove the CLI party's working directory.
 * Idempotent, and safe to call on a leg that never started. */
async function stopLeg(): Promise<void> {
  const running = [inviter?.stop(), broker?.stop()];
  inviter = undefined;
  broker = undefined;
  await Promise.all(running);
}

/** Start a broker alone for the signaling probe and return its port and
 * mount path. */
async function startProbeBroker(): Promise<{ port: number; path: string }> {
  await stopProbeBroker();
  probeBroker = await startStandaloneBroker(LEG_ENVIRONMENT_FAILURE);
  return { port: probeBroker.port, path: probeBroker.path };
}

/** Stop the probe's broker. Idempotent. */
async function stopProbeBroker(): Promise<void> {
  const running = probeBroker?.stop();
  probeBroker = undefined;
  await running;
}

/**
 * Start the broker on its own loopback origin and the console server beside
 * it, with the broker authored as the console's coordination server over
 * `ws://`, the scheme the plain-HTTP page resolves too.
 */
async function startConsoleLeg(): Promise<ConsoleLegStart> {
  await stopConsoleLeg();
  consoleBroker = await startStandaloneBroker(LEG_ENVIRONMENT_FAILURE);
  consoleParty = await startConsoleParty(
    `ws://127.0.0.1:${consoleBroker.port}${consoleBroker.path}`,
  );
  return {
    signaling: consoleParty.signaling,
    readinessBody: consoleBroker.readinessBody,
    expectedReadinessBody: READINESS_BODY,
  };
}

function runningConsoleParty(): ConsoleParty {
  if (consoleParty === undefined)
    throw new Error("no console party is running; the leg was never started");
  return consoleParty;
}

/** Stop the console server and its broker. Idempotent. */
async function stopConsoleLeg(): Promise<void> {
  const running = [consoleParty?.stop(), consoleBroker?.stop()];
  consoleParty = undefined;
  consoleBroker = undefined;
  await Promise.all(running);
}

/**
 * Start the broker on its own loopback origin and the WebSocket relay beside
 * it, then an `alcove exchange` inviter waiting at both, and hand the browser
 * peer the invitation, which names both.
 */
async function startRelayLeg(): Promise<LiveRelayLegStart> {
  await stopRelayLeg();
  relayBroker = await startStandaloneBroker(LEG_ENVIRONMENT_FAILURE);
  relay = await startLiveRelay();
  relayInviter = await startCliRelayInviter(
    { port: relayBroker.port, path: relayBroker.path },
    relay,
  );
  return {
    invitation: relayInviter.invitation,
    relayUrl: relay.url,
    cliIdentity: CLI_IDENTITY,
  };
}

/** Wait for the relay case's CLI party to finish, and report its run and what
 * the relay saw by then. */
async function relayLegOutcome(): Promise<LiveRelayLegOutcome> {
  if (relayInviter === undefined || relay === undefined)
    throw new Error(
      "no CLI party is running; the relay case was never started",
    );
  const cli = await relayInviter.outcome();
  return { cli, relay: relay.observations() };
}

/** What the relay case's relay has seen so far. */
function relayLegObservations(): LiveRelayObservations {
  if (relay === undefined)
    throw new Error("no relay is running; the relay case was never started");
  return relay.observations();
}

/** Stop the CLI party, the relay and the broker. Idempotent. */
async function stopRelayLeg(): Promise<void> {
  const running = [relayInviter?.stop(), relay?.stop(), relayBroker?.stop()];
  relayInviter = undefined;
  relay = undefined;
  relayBroker = undefined;
  await Promise.all(running);
}

/**
 * Start the broker on its own loopback origin and make a signing CLI party's
 * identity, which takes the seat the browser party leaves.
 */
async function startSignedLeg(): Promise<SignedLegStart> {
  await stopSignedLeg();
  signedBroker = await startStandaloneBroker(LEG_ENVIRONMENT_FAILURE);
  signedParty = await makeSignedCliParty({
    port: signedBroker.port,
    path: signedBroker.path,
  });
  return {
    signalingUrl: `ws://127.0.0.1:${signedBroker.port}${signedBroker.path}`,
    readinessBody: signedBroker.readinessBody,
    expectedReadinessBody: READINESS_BODY,
    cliFingerprint: signedParty.fingerprint,
  };
}

function runningSignedParty(): SignedCliParty {
  if (signedParty === undefined)
    throw new Error("no signing CLI party is ready; the leg was never started");
  return signedParty;
}

/** Stop the signing CLI party and the broker. Idempotent. */
async function stopSignedLeg(): Promise<void> {
  const running = [signedParty?.stop(), signedBroker?.stop()];
  signedParty = undefined;
  signedBroker = undefined;
  await Promise.all(running);
}

/**
 * Start a broker and an `alcove invite` waiting at it, as {@link startLeg}
 * does, for the case whose browser peer opens a channel that can lose or
 * reorder messages.
 */
async function startLossyChannelLeg(): Promise<string> {
  await stopLossyChannelLeg();
  lossyBroker = await startStandaloneBroker(LEG_ENVIRONMENT_FAILURE);
  lossyInviter = await startCliInviter(
    `ws://127.0.0.1:${lossyBroker.port}${lossyBroker.path}`,
  );
  return lossyInviter.invitation;
}

/** Wait for the lossy-channel case's CLI party to finish and report its run. */
async function lossyChannelCliOutcome(): Promise<LiveLegCliOutcome> {
  if (lossyInviter === undefined)
    throw new Error("no CLI party is running; the case was never started");
  return await lossyInviter.outcome();
}

/** Stop the lossy-channel case's CLI party and broker. Idempotent. */
async function stopLossyChannelLeg(): Promise<void> {
  const running = [lossyInviter?.stop(), lossyBroker?.stop()];
  lossyInviter = undefined;
  lossyBroker = undefined;
  await Promise.all(running);
}

/**
 * The commands `test.browser.commands` registers. Each takes the browser
 * command context, which this leg does not read: the processes are the Node
 * side's own, not the page's.
 */
export const liveWebrtcLegCommands = {
  startLiveWebrtcLeg: (): Promise<LiveLegStart> => startLeg(),
  liveWebrtcCliOutcome: (): Promise<LiveLegCliOutcome> => cliOutcome(),
  stopLiveWebrtcLeg: (): Promise<void> => stopLeg(),
  startSignalingProbeBroker: (): Promise<{ port: number; path: string }> =>
    startProbeBroker(),
  stopSignalingProbeBroker: (): Promise<void> => stopProbeBroker(),
  startConsoleWebrtcLeg: (): Promise<ConsoleLegStart> => startConsoleLeg(),
  putConsoleSignalingServer: (
    _context: unknown,
    body: string,
  ): Promise<ConsoleAnswer> => runningConsoleParty().putSignalingServer(body),
  postConsoleInvitation: (
    _context: unknown,
    body: string,
  ): Promise<ConsoleAnswer> => runningConsoleParty().postInvitation(body),
  postConsoleInvitationPaste: (
    _context: unknown,
    body: string,
  ): Promise<ConsoleAnswer> => runningConsoleParty().postInvitationPaste(body),
  createConsoleWebrtcJob: (
    _context: unknown,
    intent: unknown,
  ): Promise<string> => runningConsoleParty().createJob(intent),
  consoleWorkingFolderFiles: (): ConsoleWorkingFolderFiles =>
    runningConsoleParty().workingFolderFiles(),
  openConsoleConfiguration: (
    _context: unknown,
    files: { config: string; key: string },
  ): Promise<ConsoleAnswer> => runningConsoleParty().openConfiguration(files),
  saveConsoleConfiguration: (
    _context: unknown,
    body: string,
  ): Promise<ConsoleAnswer> => runningConsoleParty().saveConfiguration(body),
  consoleWebrtcJobOutcome: (): Promise<ConsoleJobOutcome> =>
    runningConsoleParty().outcome(),
  stopConsoleWebrtcLeg: (): Promise<void> => stopConsoleLeg(),
  startLiveRelayLeg: (): Promise<LiveRelayLegStart> => startRelayLeg(),
  liveRelayLegObservations: (): Promise<LiveRelayObservations> =>
    Promise.resolve(relayLegObservations()),
  liveRelayLegOutcome: (): Promise<LiveRelayLegOutcome> => relayLegOutcome(),
  stopLiveRelayLeg: (): Promise<void> => stopRelayLeg(),
  startSignedWebrtcLeg: (): Promise<SignedLegStart> => startSignedLeg(),
  signingIdentityFile: (
    _context: unknown,
    name: string,
  ): Promise<MadeIdentityFile> => runningSignedParty().identityFileFor(name),
  startSignedCliInviter: (): Promise<string> => runningSignedParty().invite(),
  startSignedCliAcceptor: (
    _context: unknown,
    invitation: string,
  ): Promise<void> => runningSignedParty().accept(invitation),
  signedCliOutcome: (): Promise<SignedCliOutcome> =>
    runningSignedParty().outcome(),
  verifyBrowserReceipt: (
    _context: unknown,
    files: BrowserReceiptFiles,
  ): Promise<ReceiptVerification> =>
    runningSignedParty().verifyBrowserReceipt(files),
  stopSignedWebrtcLeg: (): Promise<void> => stopSignedLeg(),
  startLossyChannelLeg: (): Promise<string> => startLossyChannelLeg(),
  lossyChannelCliOutcome: (): Promise<LiveLegCliOutcome> =>
    lossyChannelCliOutcome(),
  stopLossyChannelLeg: (): Promise<void> => stopLossyChannelLeg(),
};
