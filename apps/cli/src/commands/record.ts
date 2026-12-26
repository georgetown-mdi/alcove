import type { Argv } from "yargs";

import {
  builder as verifyBuilder,
  handler as verifyHandler,
} from "./verifyReceipt";

/**
 * The `alcove record` family. Registered with a builder and no handler: the
 * builder demands a subcommand, so there is no bare `alcove record` for a
 * handler to serve.
 */
export function builder(cmd: Argv): Argv {
  return cmd
    .usage(
      "Usage: $0 record verify <record> [input-file] [result-file] [options]\n\n" +
        "Work with an exchange's stored record and signed receipt: record\n" +
        "verify checks them and opens the record's commitments.",
    )
    .command(
      "verify [record] [input-file] [result-file]",
      "Verify a stored exchange record and open its commitments (read-only)",
      verifyBuilder,
      verifyHandler,
    )
    .demandCommand(
      1,
      "specify what to do with the exchange record: `record verify`",
    );
}
