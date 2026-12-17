import type { Argv } from "yargs";

import { builder as applyBuilder, handler as applyHandler } from "./apply";
import { builder as updateBuilder, handler as updateHandler } from "./update";

/**
 * The `alcove terms` family. Registered with a builder and no handler: the
 * builder demands a subcommand, so there is no bare `alcove terms` for a
 * handler to serve.
 */
export function builder(cmd: Argv): Argv {
  return cmd
    .usage(
      "Usage: $0 terms update [options]\n" +
        "       $0 terms apply [options] UPDATE\n\n" +
        "Change the terms agreed with an established partner, with no new\n" +
        "shared secret: terms update makes an update from this party's\n" +
        "configuration, and terms apply applies the partner's update.",
    )
    .command(
      "update",
      "Make a terms update for an established partnership (no new secret)",
      updateBuilder,
      updateHandler,
    )
    .command(
      "apply [args..]",
      "Apply a partner's terms update to this party's configuration",
      applyBuilder,
      applyHandler,
    )
    .demandCommand(
      1,
      "specify what to do with the terms: `terms update` or `terms apply`",
    );
}
