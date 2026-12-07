import type { Argv } from "yargs";

import { builder as setBuilder, handler as setHandler } from "./configSet";

/**
 * The `alcove config` family. Registered with a builder and no handler: the
 * builder demands a subcommand, so there is no bare `alcove config` for a
 * handler to serve.
 */
export function builder(cmd: Argv): Argv {
  return cmd
    .usage(
      "Usage: $0 config set [options]\n\n" +
        "Work on this party's own alcove.yaml: config set changes your own\n" +
        "settings in place.",
    )
    .command(
      "set [settings..]",
      "Change this party's own settings in alcove.yaml in place",
      setBuilder,
      setHandler,
    )
    .demandCommand(
      1,
      "specify what to do with the configuration: `config set`",
    );
}
