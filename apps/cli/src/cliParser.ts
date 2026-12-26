import { readFileSync } from "node:fs";
import * as path from "node:path";

import yargs from "yargs";
import type { Argv } from "yargs";

import { USAGE_EXIT_CODE } from "@alcove/cli-contract";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  builder as zeroSetupBuilder,
  handler as zeroSetupHandler,
  QUICK_EXCHANGE_USAGE,
} from "./commands/zeroSetup";
import {
  builder as exchangeBuilder,
  handler as exchangeHandler,
} from "./commands/exchange";
import {
  builder as inviteBuilder,
  handler as inviteHandler,
} from "./commands/invite";
import {
  builder as acceptBuilder,
  handler as acceptHandler,
} from "./commands/accept";
import {
  builder as initBuilder,
  handler as initHandler,
} from "./commands/init";
import {
  builder as checkBuilder,
  handler as checkHandler,
} from "./commands/check";
import { builder as configBuilder } from "./commands/config";
import { builder as doctorBuilder } from "./commands/doctor";
import { builder as recordBuilder } from "./commands/record";
import { builder as relayBuilder } from "./commands/relay";
import { builder as signingBuilder } from "./commands/signing";
import { builder as termsBuilder } from "./commands/terms";
import { registerMovedCommands } from "./movedCommands";
import {
  describeUnknownOptions,
  longOptionNames,
  unknownLongOptions,
} from "./usageHints";
import { endRun } from "./util/exit";
import { joinFingerprintFlagValues } from "./util/fingerprintFlags";
import { parseOrExit } from "./util/flags";
import { readOnOffFlags } from "./util/onOffFlags";
import type { OnOffFlagTable } from "./util/onOffFlags";
import { protectBareDashes, restoreBareDashes } from "./util/stdinDash";

/**
 * Read this package's own version from its co-located package.json, resolved
 * from `__dirname` rather than left to yargs' `.version()` default: yargs
 * walks up from its own install directory, which in this npm-workspaces
 * monorepo lands on the repo root and reports the root manifest's version
 * instead. `__dirname` resolves correctly both from the built dist
 * (dist/index.js) and this source file under a test runner (src/cliParser.ts)
 * -- both one level below apps/cli, so `../package.json` is the same relative
 * path in either.
 */
function readCliVersion(): string {
  const pkgPath = path.join(__dirname, "..", "package.json");
  // Non-sensitive: this package's own manifest, not a credential file, so there
  // is no secret for a parse error to leak.
  // eslint-disable-next-line no-restricted-properties -- non-credential parse, see above
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string };
  return pkg.version;
}

/**
 * The unknown long options in the command line `parser` is parsing, read from
 * the command's option table and the argv yargs parsed for it. yargs exposes
 * both at runtime (`getOptions()`, `parsed`) but leaves them out of its type
 * declarations; `parsedArgv` defaults to that parsed argv.
 */
function unknownOptionsIn(
  parser: Argv,
  parsedArgv?: Readonly<Record<string, unknown>>,
): ReturnType<typeof unknownLongOptions> {
  const internals = parser as unknown as {
    getOptions(): Parameters<typeof longOptionNames>[0];
    parsed: { argv: Record<string, unknown> } | false;
  };
  const argv =
    parsedArgv ?? (internals.parsed === false ? {} : internals.parsed.argv);
  return unknownLongOptions(argv, longOptionNames(internals.getOptions()));
}

/**
 * Report a command-line usage fault and end the run with 64 (EX_USAGE,
 * {@link endRun}). The message comes from this operator's own command line
 * but still routes through the display-boundary sanitizer; the trailing hint
 * is fixed text, kept outside the sanitize call to preserve its literal
 * newline.
 */
function failUsage(message: string): never {
  console.error(
    `${sanitizeForDisplay(message)}\nRun with --help to see the available options.`,
  );
  endRun(USAGE_EXIT_CODE);
}

/**
 * The on/off flags yargs itself acts on, before it runs any command's builder,
 * so their values are read before yargs is given the command line.
 */
const HELP_AND_VERSION_FLAGS: OnOffFlagTable = {
  boolean: ["help", "version"],
  alias: { help: ["h"], version: ["V"] },
};

/**
 * Whether a positional of `command`, written as it is registered, can be a file
 * or folder: one named as a URL cannot.
 */
function takesPaths(command: string): boolean {
  return (
    command === "$0" ||
    [...command.matchAll(/[<[]([^\]>]+)[\]>]/g)].some(
      ([, name]) => !name!.endsWith("url"),
    )
  );
}

/**
 * Have every command and subcommand registered on `cli` read the values of its
 * on/off flags ({@link readOnOffFlags}) once its builder has declared them.
 *
 * yargs parses the command line again after the builder returns, from the same
 * array `yargs()` was given, so the values are rewritten in `args` in place. A
 * refusal ends the run there, before validation and any handler. A builder run
 * only to print help or the version refuses nothing.
 */
function readOnOffFlagsOfCommands(cli: Argv, args: string[]): void {
  type Builder = (command: Argv, helpOrVersionSet: boolean) => unknown;
  type Register = (
    command: string,
    description: string | false,
    builder: Builder,
    ...rest: unknown[]
  ) => Argv;
  const register = cli.command.bind(cli) as unknown as Register;
  const registerReading: Register = (command, description, builder, ...rest) =>
    register(
      command,
      description,
      (built, helpOrVersionSet) => {
        const result = builder(built, helpOrVersionSet);
        if (!helpOrVersionSet) {
          const table = (
            built as unknown as { getOptions(): OnOffFlagTable }
          ).getOptions();
          const read = parseOrExit(() =>
            readOnOffFlags(args, table, takesPaths(command)),
          );
          args.splice(0, args.length, ...read);
        }
        return result;
      },
      ...rest,
    );
  cli.command = registerReading as unknown as Argv["command"];
}

/** The width help is laid out for. */
const HELP_WIDTH = 80;

/**
 * The width to wrap help at on a terminal `columns` wide, or `null` to leave
 * each entry on one line for the terminal to wrap. yargs gives option names at
 * most half the width: narrower than this, it breaks the long ones across lines
 * and mixes the pieces with their descriptions.
 */
function helpWrapWidth(columns: number | undefined): number | null {
  return columns !== undefined && columns < HELP_WIDTH ? null : HELP_WIDTH;
}

/**
 * Build the configured Alcove yargs parser for `argv`, up to but NOT including
 * `.parseAsync()`. Kept separate from the entry point (`index.ts`) so importing
 * it has no side effect: the entry point drives it against the real process argv,
 * and tests drive it against a synthetic one to assert the strict-option / fail
 * behavior without spawning the binary. Each call constructs a fresh instance, so
 * a test may parse repeatedly.
 */
export function buildCli(argv: string[]): Argv {
  const args = parseOrExit(() =>
    readOnOffFlags(
      protectBareDashes(joinFingerprintFlagValues(argv)),
      HELP_AND_VERSION_FLAGS,
      false,
    ),
  );
  const cli = yargs(args);
  readOnOffFlagsOfCommands(cli, args);
  registerMovedCommands(cli, []);
  return (
    cli
      .middleware(restoreBareDashes, true)
      .scriptName("alcove")
      .version(readCliVersion())
      .wrap(helpWrapWidth(process.stdout.columns))
      .usage(QUICK_EXCHANGE_USAGE)
      .command(
        "$0",
        "Quick exchange with no setup and no shared secret: " +
          "alcove [--save] URL INPUT_FILE [OUTPUT_FOLDER]",
        zeroSetupBuilder,
        zeroSetupHandler,
      )
      .command(
        "init [args..]",
        "Write a commented configuration template (no exchange, no key file)",
        initBuilder,
        initHandler,
      )
      .command(
        "invite [args..]",
        "Generate an invitation (offline), or invite and run an exchange (online)",
        inviteBuilder,
        inviteHandler,
      )
      .command(
        "accept [args..]",
        "Accept a partner invitation (offline), or accept and run (online)",
        acceptBuilder,
        acceptHandler,
      )
      .command(
        "exchange [input] [output]",
        "Run a recurring exchange from alcove.yaml and its key file",
        exchangeBuilder,
        exchangeHandler,
      )
      // Registered with a builder and no handler, as `doctor` is.
      .command(
        "terms",
        "Change the terms agreed with an established partner, with no new " +
          "secret (terms update, then terms apply on the partner's side)",
        termsBuilder,
      )
      // Registered with a builder and no handler, as `doctor` is: the
      // builder demands a subcommand.
      .command(
        "config",
        "Print the settings of alcove.yaml (config show), change this " +
          "party's own settings in it (config set), or move the key file " +
          "into Vault (config move-key)",
        configBuilder,
      )
      .command(
        "check",
        "Check that alcove.yaml's files, folders, and signing key can " +
          "be used here, and with --relay its relays, without running an " +
          "exchange",
        checkBuilder,
        checkHandler,
      )
      // Registered with a builder and no handler, as `doctor` is.
      .command(
        "signing",
        "Print the fingerprint of this party's signing key, making the key " +
          "if there is none (signing fingerprint)",
        signingBuilder,
      )
      // Registered with a builder and no handler, as `doctor` is.
      .command(
        "record",
        "Verify a stored exchange record and open its commitments, " +
          "read-only (record verify)",
        recordBuilder,
      )
      // Registered with a builder and no handler, as `doctor` is.
      .command(
        "relay",
        "Register this exchange's relay key with its relay (relay enroll), " +
          "or check that this host reaches it (relay check)",
        relayBuilder,
      )
      // Registered with a builder and no handler: the builder demands one of the
      // `probe` / `mount` / `key-store` / `host-key` subcommands, so there is no
      // bare `alcove doctor` for a handler to serve.
      .command(
        "doctor",
        "Check a network shared folder, the Vault key store, or an SFTP server's host key before an exchange (probe | mount | key-store | host-key)",
        doctorBuilder,
      )
      // Fail fast on a misspelled option (e.g. --server-user for
      // --server-username): otherwise yargs drops it unread into argv,
      // silently ignoring a typo'd credential or path override. strictOptions
      // (not strict) validates flags only, leaving the zero-setup/exchange
      // commands' argv._ positionals (URL/input/output) untouched; full
      // strict would reject those as unknown arguments.
      .strictOptions()
      // invite/accept/init/terms apply set unknown-options-as-args (to admit a
      // `-`-leading invitation string as a positional), so strictOptions lets
      // a mistyped `--` option through to their positionals. This runs after
      // validation and before any handler.
      .middleware((parsedArgv) => {
        const unknown = unknownOptionsIn(cli, parsedArgv);
        if (unknown.length > 0) failUsage(describeUnknownOptions(unknown));
      })
      .fail((msg, err) => {
        // A thrown error propagates to the caller's catch, which sanitizes it.
        // yargs counts required positionals before it checks options, so an
        // unknown option is reported in place of whatever yargs' message is.
        if (err) throw err;
        const unknown = unknownOptionsIn(cli);
        failUsage(unknown.length > 0 ? describeUnknownOptions(unknown) : msg);
      })
      .help("h")
      .alias("h", "help")
      .alias("V", "version")
  );
}
