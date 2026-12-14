import type { Argv } from "yargs";

import {
  builder as moveKeyBuilder,
  handler as moveKeyHandler,
} from "./configMoveKey";
import { builder as setBuilder, handler as setHandler } from "./configSet";

/**
 * The `alcove config` family. Registered with a builder and no handler: the
 * builder demands a subcommand, so there is no bare `alcove config` for a
 * handler to serve.
 */
export function builder(cmd: Argv): Argv {
  return cmd
    .usage(
      "Usage: $0 config set [options]\n" +
        "       $0 config move-key [options]\n\n" +
        "Work on this party's own alcove.yaml: config set changes your own\n" +
        "settings in place, and config move-key moves the key file into the\n" +
        "Vault secret the configuration's key_store names.",
    )
    .command(
      "set [settings..]",
      "Change this party's own settings in alcove.yaml in place",
      setBuilder,
      setHandler,
    )
    .command(
      "move-key",
      "Move the key file into the Vault secret key_store names",
      moveKeyBuilder,
      moveKeyHandler,
    )
    .demandCommand(
      1,
      "specify what to do with the configuration: `config set` or " +
        "`config move-key`",
    );
}
