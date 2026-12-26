import type { Argv } from "yargs";

import {
  builder as fingerprintBuilder,
  handler as fingerprintHandler,
} from "./fingerprint";

/**
 * The `alcove signing` family. Registered with a builder and no handler: the
 * builder demands a subcommand, so there is no bare `alcove signing` for a
 * handler to serve.
 */
export function builder(cmd: Argv): Argv {
  return cmd
    .usage(
      "Usage: $0 signing fingerprint [options]\n\n" +
        "Work with this party's signing key: signing fingerprint prints its\n" +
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
      "specify what to do with the signing key: `signing fingerprint`",
    );
}
