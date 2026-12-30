import YAML from "yaml";

import {
  DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
  DEFAULT_PEER_TIMEOUT_MS,
  defaultPollingFrequencyMs,
  PARTNER_SILENCE_BOUND_MS,
} from "@alcove/connection-settings/waitDefaults";
import {
  DEFAULT_MAX_RECONNECT_ATTEMPTS,
  DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
  DEFAULT_WEBRTC_PEER_TIMEOUT_MS,
  INACTIVITY_TIMEOUT_KEY,
} from "@alcove/connection-settings/connection";
import { commentBlock, commentKey } from "@alcove/document-schema/yamlComments";

/**
 * The documentation section holding one runnable `connection` block per channel.
 * `invite` and `accept` write a connection block the operator still has to
 * complete, so the notice they print and the comment in the file they write both
 * name this section rather than a document that only describes the channels.
 */
export const CONNECTION_BLOCK_DOC_URL =
  "https://github.com/georgetown-mdi/alcove/blob/main/docs/" +
  "EXCHANGE_REFERENCE.md#connection-blocks-by-channel";

/**
 * The sentence the `invite` and `accept` notices end with, pointing at the block
 * for whichever channel the operator picks.
 */
export const CONNECTION_BLOCK_NOTICE =
  "The block each channel takes - sftp, filedrop (a shared mounted " +
  `directory), or webrtc - is at ${CONNECTION_BLOCK_DOC_URL}`;

const CONNECTION_LINES = [
  "How to reach your exchange partner. channel is one of sftp, filedrop (a",
  "shared mounted directory), or webrtc; the block each one takes is at",
  CONNECTION_BLOCK_DOC_URL,
];

const TUNING_LINES = [
  "Connection tuning, all optional; the defaults are shown below. Uncomment",
  "and edit to change one.",
];

/**
 * What the poll interval costs, for both config sites that document it: the
 * guidance attached to a written connection block and the `init` template's
 * entry for the field. What the PSI masking costs beside it is the spec's to
 * state (docs/spec/SINGLE_PASS_CEILING.md), so neither site states it.
 */
export const POLL_INTERVAL_LINES = [
  "Every wait for the partner's next file costs up to one poll_interval_ms, and",
  "an exchange makes many, so the interval adds up across a run. Lower it on a",
  "directory or a server you control.",
];

const POLL_INTERVAL_KEY = "poll_interval_ms";

/**
 * What the inactivity wait is on `sftp` and `filedrop` where the file sets
 * none, for both config sites that show the field commented out.
 */
export const FILE_SYNC_INACTIVITY_LINES = [
  `Unset, ${INACTIVITY_TIMEOUT_KEY} is one hour, and longer while matching`,
  "a large exchange, set from both parties' record counts. A value set here",
  "is used as given.",
];

const WEBRTC_INACTIVITY_LINES = [
  `During matching, each sign from the partner that it is still working`,
  `restarts the ${INACTIVITY_TIMEOUT_KEY} wait, and the run ends after`,
  `${PARTNER_SILENCE_BOUND_MS / 60_000} minutes with nothing from the partner.`,
];

/**
 * The tuning fields shown as a commented example, in render order. A `webrtc`
 * block shows only `peer_timeout_ms` and `inactivity_timeout_ms`, the two
 * options that channel reads: its options schema strips `poll_interval_ms` on
 * parse, and the connect timeout and reconnect budget are read by the
 * file-based channels alone, so an operator who uncommented any of the three
 * on webrtc would get no effect and no error.
 */
function tuningDefaults(channel: unknown): Array<[string, number]> {
  if (channel === "webrtc")
    return [
      ["peer_timeout_ms", DEFAULT_WEBRTC_PEER_TIMEOUT_MS],
      [INACTIVITY_TIMEOUT_KEY, DEFAULT_PEER_INACTIVITY_TIMEOUT_MS],
    ];
  return [
    [
      POLL_INTERVAL_KEY,
      defaultPollingFrequencyMs(channel === "filedrop" ? "filedrop" : "sftp"),
    ],
    ["server_connect_timeout_ms", DEFAULT_SERVER_CONNECT_TIMEOUT_MS],
    ["peer_timeout_ms", DEFAULT_PEER_TIMEOUT_MS],
    [INACTIVITY_TIMEOUT_KEY, DEFAULT_PEER_INACTIVITY_TIMEOUT_MS],
    ["max_reconnect_attempts", DEFAULT_MAX_RECONNECT_ATTEMPTS],
  ];
}

/**
 * Attach the operator guidance to a saved config's `connection` block: what the
 * channel alternatives are and where each one's block is documented, plus the
 * connection tuning as a commented example at its defaults.
 *
 * The tuning is commented rather than written active so the config keeps taking
 * whatever the running version's defaults are; a field the block already sets is
 * left out of the example instead of being shown twice. A no-op when the
 * document holds no `connection` mapping, a shape this CLI does not write -- the
 * comment is guidance, so a miss must not fail the write.
 */
export function annotateConnectionGuidance(doc: YAML.Document): void {
  const connection = doc.get("connection", true);
  if (!YAML.isMap(doc.contents) || !YAML.isMap(connection)) return;
  commentKey(doc, ["connection"], CONNECTION_LINES);

  const options = connection.get("options", true);
  const alreadySet = YAML.isMap(options) ? options : undefined;
  const shown = tuningDefaults(connection.get("channel")).filter(
    ([key]) => alreadySet === undefined || alreadySet.get(key) === undefined,
  );
  if (shown.length === 0) return;

  const shows = (wanted: string): boolean =>
    shown.some(([key]) => key === wanted);
  const intro = [
    ...TUNING_LINES,
    ...(shows(POLL_INTERVAL_KEY) ? POLL_INTERVAL_LINES : []),
    ...(!shows(INACTIVITY_TIMEOUT_KEY)
      ? []
      : connection.get("channel") === "webrtc"
        ? WEBRTC_INACTIVITY_LINES
        : FILE_SYNC_INACTIVITY_LINES),
  ];
  const example = shown.map(([key, value]) => `${key}: ${value}`);
  if (alreadySet !== undefined) {
    alreadySet.comment = commentBlock([...intro, ...example]);
    return;
  }
  connection.comment = commentBlock([
    ...intro,
    "options:",
    ...example.map((line) => `  ${line}`),
  ]);
}
