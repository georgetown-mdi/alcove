/**
 * The shapes the live CLI-to-browser WebRTC leg passes between its two halves,
 * and the prefix that tells an environment failure from an interop divergence.
 *
 * A module of its own because the browser half runs in Chromium and cannot
 * import the Node half at all: that one spawns processes. Nothing here imports
 * anything.
 */

/**
 * Prefix on every failure the leg's Node side raises about its own
 * ENVIRONMENT -- an unbuilt CLI, a broker that would not start or answer, an
 * invitation the CLI never printed, a party killed on its deadline.
 *
 * The leg's other failure is an interop divergence, which lands as a failed
 * assertion on an association table or a close outcome. Keeping the two
 * distinguishable in the output is what stops a broken environment from being
 * read as a divergence, or a divergence from being muted as flake.
 */
export const LEG_ENVIRONMENT_FAILURE = "live-webrtc leg environment failure:";

/** A matched pair as both halves report it: this party's row, then the
 * partner's. */
export type MatchedPair = [number, number];

/** The identity the CLI party declares, which the browser peer reads back off
 * the agreed terms. */
export const CLI_IDENTITY = "Agency A, a@agency-a.example";

/** What the CLI party links on, wherever the program runs: spawned directly as
 * `alcove invite`, or by the console server for a webrtc job. Two rows in
 * common with the browser peer's file, at different offsets on each side, so a
 * party reading its own table back cannot pass by symmetry. */
export const CLI_PARTY_CSV =
  "first_name,last_name,date_of_birth\n" +
  "Bob,Jones,1990-01-02\n" +
  "Carol,Lee,1985-07-16\n" +
  "Dave,Kim,1978-11-30\n";

/** The name {@link CLI_PARTY_CSV} has in the console leg's working folder, the
 * mounted input an inviter's mint and run read. */
export const CONSOLE_INPUT_FILE_NAME = "console-input.csv";

/** What the Node side has standing once the leg has started: a broker listening
 * on its own origin, and an `alcove invite` waiting at it. */
export interface LiveLegStart {
  /** The invitation the CLI party printed, for the browser peer to accept. */
  invitation: string;
  /**
   * The broker's HTTP origin, which is NOT the page's: the browser peer reaches
   * it only over the signaling WebSocket, and the leg asserts no HTTP request
   * goes to it (see the leg's peer-id check).
   */
  brokerOrigin: string;
  /** What the broker's readiness endpoint answered on the Node side, so the
   * precondition names the vendored broker rather than whatever else might hold
   * the port. */
  readinessBody: string;
  /**
   * What the vendored broker declares that endpoint answers
   * (`READINESS_BODY`), which the body above is held against.
   *
   * It crosses from the Node half rather than being imported by the browser
   * half: the module declaring it reaches `node:path` at module scope, which
   * the browser runner externalizes into a stub that throws on the first
   * access.
   */
  expectedReadinessBody: string;
  /** The identity the CLI party declared, which the browser peer must read back
   * off the agreed terms. */
  cliIdentity: string;
}

/** How the CLI party's run ended, read once it has exited. */
export interface LiveLegCliOutcome {
  /** The process exit code, or null when a signal ended it. */
  exitCode: number | null;
  /** The run outlived the harness deadline and was killed, so nothing below
   * describes a completed exchange. */
  killedOnDeadline: boolean;
  /** The matched pairs the CLI party's result CSV holds, ascending by its own
   * row; null when it wrote no result file. */
  pairs: Array<MatchedPair> | null;
  /**
   * What this party's clean close cost it: the span from its own "closing
   * connection" log line -- written immediately before the transport close that
   * drains to acknowledgement and tears down -- to the process exiting. Null
   * when the run wrote no such line, which means it never reached a close.
   *
   * It is an upper bound on the drain rather than the drain alone: the epilogue
   * after it (the token-expiry re-read, the log flush, process exit) is inside
   * the span.
   */
  closeWaitMs: number | null;
  /** When the run wrote its "closing connection" line, or null when it wrote
   * none. */
  closingConnectionAt: number | null;
  /** stdout and stderr interleaved in arrival order, which is what an operator
   * reads and what a failure here quotes. */
  output: string;
}

/** What the WebSocket relay of the relay case saw, as read on the Node side. */
export interface LiveRelayObservations {
  /** Each socket the relay's server upgraded, in order: whether a browser
   * opened it, read from the `Origin` header a browser sends and the CLI's
   * client does not; when it was upgraded and when it closed; and its place
   * among the closes, from 0. The last two are null while it is open. */
  sockets: Array<{
    fromBrowser: boolean;
    upgradedAt: number;
    closedAt: number | null;
    closeOrder: number | null;
  }>;
  /** The hellos the relay checked under the exchange's id. */
  hellos: number;
  /** The messages the relay forwarded on the exchange's pairing. */
  forwarded: number;
}

/** What the Node side of the relay case has standing: the broker, the relay,
 * and an `alcove exchange` inviter waiting at both. */
export interface LiveRelayLegStart {
  /** The invitation the CLI party minted, which names the broker and the
   * relay. */
  invitation: string;
  /** The relay's `wss://` url, which the invitation names. */
  relayUrl: string;
  /** The identity the CLI party declared. */
  cliIdentity: string;
}

/** How the relay case's CLI party ended, and what the relay saw by then. */
export interface LiveRelayLegOutcome {
  cli: LiveLegCliOutcome;
  relay: LiveRelayObservations;
}

/** What the Node side of the console leg has standing: the broker on its own
 * origin and the console server, with that broker authored as the coordination
 * server the console's webrtc jobs dial. */
export interface ConsoleLegStart {
  /** The coordination server as `PUT /api/jobs/webrtc` reported it. */
  signaling: {
    host: string;
    port?: number;
    path: string;
    secure: boolean;
    warnings: Array<string>;
  };
  /** What the broker's readiness endpoint answered, held against
   * `expectedReadinessBody` as {@link LiveLegStart} holds it. */
  readinessBody: string;
  expectedReadinessBody: string;
}

/** A console route's answer, passed back to the page whole. */
export interface ConsoleAnswer {
  status: number;
  body: string;
}

/** The console's working folder after a webrtc run. */
export interface ConsoleWorkingFolderFiles {
  /** The `alcove.yaml` there, or null when there is none. */
  config: string | null;
  keyPresent: boolean;
}

/** How the console's webrtc job ended, read once it left `running`. */
export interface ConsoleJobOutcome {
  /** The job's `status`, still `running` when the harness deadline came
   * first. */
  status: string;
  /** The CLI's exit code, or null when the console has not reconciled one. */
  exitCode: number | null;
  /** The matched pairs the console's result file holds, ascending by this
   * party's own row; null when the console serves no result. */
  pairs: Array<MatchedPair> | null;
  /** The job's event stream as the console replays it, which is what a failure
   * here quotes. */
  events: string;
}

/** What the Node side of the signed leg has standing: the broker on its own
 * origin, and a signing CLI party whose identity is made. */
export interface SignedLegStart {
  /** The broker as a coordination server address, which the browser
   * inviter's Connection settings name. */
  signalingUrl: string;
  /** What the broker's readiness endpoint answered, held against
   * `expectedReadinessBody` as {@link LiveLegStart} holds it. */
  readinessBody: string;
  expectedReadinessBody: string;
  /** The CLI party's certificate fingerprint. */
  cliFingerprint: string;
}

/** What `alcove receipt verify` made of a receipt. */
export interface ReceiptVerification {
  exitCode: number | null;
  output: string;
}

/** How the signing CLI party's run ended, and what its receipt holds. */
export interface SignedCliOutcome {
  cli: LiveLegCliOutcome;
  /** Its `alcove.yaml` after the run, which holds the partner certificate it
   * adopted at first contact. */
  configuration: string;
  /** The identities its receipt's two certificates state, initiator first;
   * null when the run did not complete. */
  receiptParties: [string, string] | null;
  /** `alcove receipt verify` over its record, input, result and receipt;
   * null when the run did not complete. */
  verification: ReceiptVerification | null;
}

/** A signing identity file `alcove identity fingerprint` wrote, and the fingerprint
 * it printed for it. */
export interface MadeIdentityFile {
  text: string;
  fingerprint: string;
}

/** A file the completion screen offered, as its link downloads it. */
export interface DownloadedFile {
  fileName: string;
  text: string;
}

/** What the browser party's holder checks its receipt with: the receipt,
 * record, verification keys, agreed terms and result the completion screen
 * offered, its
 * input, the identity file that signed, and the partner's fingerprint the
 * completion screen listed. */
export interface BrowserReceiptFiles {
  receipt: DownloadedFile;
  record: DownloadedFile;
  keys: DownloadedFile;
  terms: DownloadedFile;
  result: DownloadedFile;
  input: string;
  identityFile: string;
  partnerFingerprint: string;
}
