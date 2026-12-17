import type { Argv } from "yargs";

import {
  builder as enrollBuilder,
  handler as enrollHandler,
} from "./enrollRelay";
import { builder as checkBuilder, handler as checkHandler } from "./relayCheck";

/**
 * The `alcove relay` family. Registered with a builder and no handler: the
 * builder demands a subcommand, so there is no bare `alcove relay` for a
 * handler to serve.
 */
export function builder(cmd: Argv): Argv {
  return cmd
    .usage(
      "Usage: $0 relay enroll [options]\n" +
        "       $0 relay check [options]\n\n" +
        "Work with the relay a WebRTC exchange's alcove.yaml names: relay\n" +
        "enroll registers this exchange's relay key with it, and relay check\n" +
        "checks that this host reaches it.",
    )
    .command(
      "enroll",
      "Register this exchange's relay key with its relay (asks for the " +
        "relay owner's token)",
      enrollBuilder,
      enrollHandler,
    )
    .command(
      "check",
      "Check that this host reaches a WebRTC exchange's relay",
      checkBuilder,
      checkHandler,
    )
    .demandCommand(
      1,
      "specify what to do with the relay: `relay enroll` or `relay check`",
    );
}
