import type { Argv } from "yargs";

import {
  builder as describeBuilder,
  handler as describeHandler,
} from "./configDescribe";
import {
  builder as moveKeyBuilder,
  handler as moveKeyHandler,
} from "./configMoveKey";
import { builder as setBuilder, handler as setHandler } from "./configSet";
import { builder as showBuilder, handler as showHandler } from "./configShow";

/**
 * The `alcove config` family. Registered with a builder and no handler: the
 * builder demands a subcommand, so there is no bare `alcove config` for a
 * handler to serve.
 */
export function builder(cmd: Argv): Argv {
  return cmd
    .usage(
      "Usage: $0 config show [options]\n" +
        "       $0 config describe [options]\n" +
        "       $0 config set NAME=VALUE ... [--unset NAME ...]\n" +
        "       $0 config move-key [options]\n\n" +
        "Work on this party's own alcove.yaml: config show prints its\n" +
        "settings, config describe lists the settings config set takes,\n" +
        "config set changes settings in place, and config move-key moves\n" +
        "the key file into the Vault secret the configuration's key_store\n" +
        "names.",
    )
    .command(
      "show",
      "Print the settings of alcove.yaml and where each value comes from",
      showBuilder,
      showHandler,
    )
    .command(
      "describe",
      "List the settings config set changes, and what each takes and does",
      describeBuilder,
      describeHandler,
    )
    .command(
      "set [settings..]",
      "Change settings in alcove.yaml in place",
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
      "specify what to do with the configuration: `config show`, " +
        "`config describe`, `config set`, or `config move-key`",
    );
}
