import type { Argv } from "yargs";

import {
  builder as fingerprintBuilder,
  handler as fingerprintHandler,
} from "./fingerprint";

/**
 * The `alcove identity` family. Registered with a builder and no handler: the
 * builder demands a subcommand, so there is no bare `alcove identity` for a
 * handler to serve.
 */
export function builder(cmd: Argv): Argv {
  return cmd
    .usage(
      "Usage: $0 identity fingerprint [options]\n\n" +
        "Work with this party's signing identity: identity fingerprint\n" +
        "prints its certificate fingerprint, creating it if it does not exist.",
    )
    .command(
      "fingerprint",
      "Print this party's signing certificate fingerprint, creating the " +
        "signing identity if it does not exist",
      fingerprintBuilder,
      fingerprintHandler,
    )
    .demandCommand(
      1,
      "specify what to do with the signing identity: `identity fingerprint`",
    );
}
