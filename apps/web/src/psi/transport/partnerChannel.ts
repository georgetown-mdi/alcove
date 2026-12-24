import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { ConnectionError } from "@alcove/errors/errors";

import type { DataConnection } from "peerjs";
import type { FailureCause } from "@alcove/failure-causes/failureCause";

const PARTNER_CHANNEL_NOT_RELIABLE: FailureCause = {
  kind: "partner-channel-not-reliable",
};

/**
 * Whether the channel delivers every message, in order: it is ordered and
 * limits neither retransmissions nor packet lifetime. The framing and the
 * protocol above it assume both. Read off the settings the partner opened it
 * with, which a browser and a command-line peer both report.
 */
function deliversEveryMessageInOrder(channel: {
  readonly ordered?: boolean | undefined;
  readonly maxRetransmits?: number | null | undefined;
  readonly maxPacketLifeTime?: number | null | undefined;
}): boolean {
  return (
    channel.ordered === true &&
    (channel.maxRetransmits === null || channel.maxRetransmits === undefined) &&
    (channel.maxPacketLifeTime === null ||
      channel.maxPacketLifeTime === undefined)
  );
}

/**
 * The refusal of the data channel the partner opened on `conn`, as a
 * `protocol` {@link ConnectionError} holding the `partner-channel-not-reliable`
 * cause, when the channel can lose or reorder a message or cannot be read;
 * `undefined` for a reliable, ordered one. Read once the channel has opened,
 * before the run reads or sends a frame.
 */
export function partnerChannelRefusal(
  conn: DataConnection,
): ConnectionError | undefined {
  try {
    const channel = (conn as { dataChannel?: RTCDataChannel | undefined })
      .dataChannel;
    if (channel !== undefined && deliversEveryMessageInOrder(channel))
      return undefined;
  } catch {
    // A channel whose settings cannot be read is refused like an unreliable one.
  }
  return markFailureCause(
    new ConnectionError(
      failureCauseSentence(PARTNER_CHANNEL_NOT_RELIABLE),
      "protocol",
    ),
    PARTNER_CHANNEL_NOT_RELIABLE,
  );
}
