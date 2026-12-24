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
        "Work with this party's signing key: identity fingerprint prints its\n" +
        "fingerprint, making the key if there is none.",
    )
    .command(
      "fingerprint",
      "Print the fingerprint of this party's signing key, making the key if " +
        "there is none",
      fingerprintBuilder,
      fingerprintHandler,
    )
    .demandCommand(
      1,
      "specify what to do with the signing key: `identity fingerprint`",
    );
}
