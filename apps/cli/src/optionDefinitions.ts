import type { Argv, Arguments } from "yargs";
import logLibrary from "loglevel";

import {
  CONNECTION_PER_POLL_SHORT_INTERVAL_WARN_MS,
  HOST_KEY_FINGERPRINT_REGEX,
  LOW_POLLING_FREQUENCY_WARN_MS,
  MAX_RECONNECT_ATTEMPTS,
  IGNORE_FILES_OLDER_THAN_INFINITE,
} from "@alcove/connection-settings/connection";
import { provisionRequest } from "@alcove/core/config/serverProvision";
import { isSftpPort } from "@alcove/connection-settings/sftpUrl";
import {
  DEFAULT_SFTP_POLLING_FREQUENCY_MS,
  PARTNER_SILENCE_BOUND_MS,
} from "@alcove/connection-settings/waitDefaults";
import { UsageError } from "@alcove/errors/errors";
import type {
  ConnectionConfig,
  ServerProvision,
} from "@alcove/connection-settings/connection";

import { type ConnectionOverrides, DEFAULT_CONFIG_PATH } from "./config";
import { expandTilde } from "./fileUtils";
import {
  DEFAULT_KEY_FILE_HELP,
  DEFAULT_KEY_PATH,
  useDefaultKeyFileFor,
} from "./keyFile";
import {
  durationFlagMs,
  durationFlagSeconds,
  MAX_TIMEOUT_SECONDS,
  nonNegativeIntFlag,
  singleValue,
  windowFlagSeconds,
} from "./util/flags";
import { logLevelFlag } from "./util/logging";
import { DURATION_VALUE_HELP, FINE_DURATION_VALUE_HELP } from "./util/duration";
import {
  resolveHostKeyFingerprintRef,
  resolveServerProvisionAtSignRefs,
} from "./util/atSignRefs";

/**
 * Read `--server-port` from parsed `Arguments`, refusing at the flag the same
 * ports core's `server.port` schema refuses, so a bad port is a flag-named
 * {@link UsageError} rather than a later config validation error.
 */
function serverPortFlag(argv: Arguments): number | undefined {
  const raw = singleValue(argv, "server-port");
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !isSftpPort(raw))
    throw new UsageError(
      `--server-port must be from 1 to 65535; got ${String(raw)}`,
    );
  return raw;
}

const LOCAL_PATH_FLAG_FILES = {
  "config-file": "configuration file",
  "key-file": "key file",
} as const;

/**
 * Read a local file path flag, or `undefined` when it is absent. The value is
 * trimmed, so a trailing space or the CR a CRLF file leaves on
 * `KEY=$(cat path.txt)` does not name a second file, then a leading `~` is
 * expanded ({@link expandTilde}), since a `--flag=~/path` word reaches the CLI
 * unexpanded under zsh and in a quoted argument. Rejects a repeat (via
 * {@link singleValue}) and a value that is empty once trimmed, whose message
 * ends with `whenOmitted`: what leaving the flag out does.
 */
function localPathFlag(
  argv: Arguments,
  name: keyof typeof LOCAL_PATH_FLAG_FILES,
  whenOmitted: string,
): string | undefined {
  const raw = singleValue(argv, name);
  if (raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (trimmed.length === 0)
    throw new UsageError(
      `--${name} is empty; name the ${LOCAL_PATH_FLAG_FILES[name]}, or omit ` +
        `the flag ${whenOmitted}.`,
    );
  return expandTilde(trimmed);
}

/**
 * Read `--key-file` through {@link localPathFlag}, defaulting to the key file
 * beside the `--config-file` named ({@link useDefaultKeyFileFor}), else to
 * {@link DEFAULT_KEY_PATH}: every command reads the path here, so the key is
 * read from and the rotated key written to one path.
 */
export function keyFileFlag(argv: Arguments): string {
  const given = localPathFlag(
    argv,
    "key-file",
    `to use ${DEFAULT_KEY_FILE_HELP}`,
  );
  if (given !== undefined) return given;
  const configFile = localPathFlag(
    argv,
    "config-file",
    `to use ${DEFAULT_CONFIG_PATH}`,
  );
  return configFile === undefined
    ? DEFAULT_KEY_PATH
    : useDefaultKeyFileFor(configFile);
}

/**
 * Read `--config-file` through {@link localPathFlag}, defaulting to
 * {@link DEFAULT_CONFIG_PATH}.
 */
export function configFileFlag(argv: Arguments): string {
  return (
    localPathFlag(argv, "config-file", `to use ${DEFAULT_CONFIG_PATH}`) ??
    DEFAULT_CONFIG_PATH
  );
}

/**
 * Read `--config-file` through {@link localPathFlag} for a command that loads
 * no configuration unless one is named: `undefined` when the flag is absent.
 */
export function namedConfigFileFlag(argv: Arguments): string | undefined {
  return localPathFlag(argv, "config-file", "to load no configuration file");
}

/**
 * Read `--server-host-key-fingerprint` from parsed `Arguments`, resolving an
 * `@file` reference and validating the result against
 * {@link HOST_KEY_FINGERPRINT_REGEX} before it reaches a connection -- a
 * malformed value is rejected here, at parse time, as a {@link UsageError} (CLI
 * exit 64), the same "reject loudly before any connection is attempted"
 * contract {@link nonNegativeIntFlag} and {@link durationFlagSeconds} give
 * their flags, rather than showing up later as a confusing host-key mismatch
 * at connect time.
 *
 * The `@file` read and re-validation are {@link resolveHostKeyFingerprintRef}
 * -- the same helper the config-load path applies to an `@`-authored
 * `host_key_fingerprint` -- so a pre-pinned CLI value and a pre-pinned config
 * value are checked identically, and its failure names the reference. A
 * literal value passes through that helper unvalidated (no earlier schema saw
 * it), so its format check follows here, flag-named. A repeated flag pins
 * each value given, as a `host_key_fingerprint` list does.
 */
export function hostKeyFingerprintFlag(
  argv: Arguments,
): string | string[] | undefined {
  const raw: unknown = argv["server-host-key-fingerprint"];
  if (raw === undefined) return undefined;
  if (Array.isArray(raw)) return raw.map(hostKeyFingerprintValue);
  return hostKeyFingerprintValue(raw);
}

function hostKeyFingerprintValue(raw: unknown): string {
  if (typeof raw !== "string")
    throw new UsageError(
      "--server-host-key-fingerprint must be a string; got " + String(raw),
    );
  const resolved = resolveHostKeyFingerprintRef(
    raw,
    "--server-host-key-fingerprint",
  );
  // Only a literal can still be malformed here: an @-resolved value already
  // passed the same regex inside the shared resolver, with a reference-naming
  // error on failure.
  if (!HOST_KEY_FINGERPRINT_REGEX.test(resolved))
    throw new UsageError(
      "--server-host-key-fingerprint must be in OpenSSH SHA256 format: the " +
        "SHA256: prefix followed by 43 unpadded standard base64 characters " +
        "(the value ssh-keygen -lf prints, or the fingerprint shown by a " +
        "prior interactive Alcove run)",
    );
  return resolved;
}

/**
 * Read `--server-provision` and its credential flags into the start-mode
 * `server.provision` block they state, or `undefined` when none is set. The
 * URL must be `https:` with a host and no user, query, or fragment; its host,
 * port and path become the block's. `--server-provision-bearer`, or
 * `--server-provision-username` with `--server-provision-password`, become its
 * `auth`, each kept verbatim so a saved configuration records an `@path`
 * reference rather than the secret; {@link parseCommonBootstrapArgs} reads the
 * referenced files alongside. A credential flag without the
 * URL, or a malformed URL, is a {@link UsageError} (exit 64) naming the flag.
 * No value is interpolated into a message, since the URL's path may hold a
 * token.
 */
export function serverProvisionFlag(
  argv: Arguments,
): ServerProvision | undefined {
  const raw = singleValue(argv, "server-provision");
  const bearer = singleValue(argv, "server-provision-bearer");
  const username = singleValue(argv, "server-provision-username");
  const password = singleValue(argv, "server-provision-password");
  if (bearer !== undefined && typeof bearer !== "string")
    throw new UsageError(
      "--server-provision-bearer must be a string; got " + String(bearer),
    );
  if (username !== undefined && typeof username !== "string")
    throw new UsageError(
      "--server-provision-username must be a string; got " + String(username),
    );
  if (password !== undefined && typeof password !== "string")
    throw new UsageError(
      "--server-provision-password must be a string; got " + String(password),
    );
  if (raw === undefined) {
    const stray = [
      ["--server-provision-bearer", bearer],
      ["--server-provision-username", username],
      ["--server-provision-password", password],
    ].find(([, value]) => value !== undefined);
    if (stray !== undefined)
      throw new UsageError(
        `${String(stray[0])} requires --server-provision, the https URL of ` +
          "the endpoint it authenticates to.",
      );
    return undefined;
  }
  const invalid = new UsageError(
    "--server-provision must be an https URL naming a host and, optionally, " +
      "a port and path, with no user, query, or fragment; write an IP " +
      "address in its standard form and an internationalized host name in " +
      "its xn-- form. Pass credentials with --server-provision-bearer or " +
      "--server-provision-username and --server-provision-password.",
  );
  // The URL parser drops a tab, CR or LF anywhere in its input, which would
  // join two host names into one.
  if (typeof raw !== "string" || /[\s\x00-\x1f\x7f]/.test(raw)) throw invalid;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid;
  }
  // The parser rewrites some hosts it accepts -- 0x7f.1 becomes 127.0.0.1 --
  // so the request goes only to a host as typed.
  const authority = raw.replace(/^https:\/\//i, "").split(/[/?#]/)[0];
  const typedHost = authority.startsWith("[")
    ? authority.slice(0, authority.indexOf("]") + 1)
    : authority.replace(/:\d*$/, "");
  if (
    url.protocol !== "https:" ||
    url.hostname === "" ||
    typedHost.toLowerCase() !== url.hostname ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw invalid;
  if (
    bearer !== undefined &&
    (username !== undefined || password !== undefined)
  )
    throw new UsageError(
      "--server-provision-bearer and --server-provision-username/-password " +
        "are two ways to authenticate to the provisioning endpoint; pass one.",
    );
  if ((username === undefined) !== (password === undefined))
    throw new UsageError(
      "--server-provision-username and --server-provision-password must be " +
        "passed together.",
    );
  const address: ServerProvision = {
    host: url.hostname.startsWith("[")
      ? url.hostname.slice(1, -1)
      : url.hostname,
    ...(url.port !== "" ? { port: Number(url.port) } : {}),
    ...(url.pathname !== "/" ? { path: url.pathname } : {}),
  };
  // The request the wake call would send, built now so a host it refuses is
  // reported against this flag rather than at the call.
  try {
    provisionRequest(address);
  } catch {
    throw invalid;
  }
  return {
    ...address,
    ...(bearer !== undefined
      ? { auth: { bearer } }
      : username !== undefined
        ? { auth: { username, password } }
        : {}),
  };
}

/**
 * Add the `--log-level` / `--log-file` options, which every Alcove command
 * accepts with the same meaning. Declared once here and called from each
 * command's builder so the two flags keep one name, type, and description
 * across the whole CLI; {@link logLevelFlag} reads the first of them back.
 */
export function addLoggingOptions(cmd: Argv): Argv {
  return cmd
    .option("log-level", {
      type: "string",
      describe: "silent | error | warn | info | debug | trace; default=info",
    })
    .option("log-file", {
      type: "string",
      describe:
        "append all log output to this file instead of the terminal; the " +
        "parent directory must already exist",
    });
}

/**
 * Add `--verbose`, for {@link addCommonBootstrapOptions} and any command that
 * takes it without the rest of that set.
 */
export function addVerboseOption(cmd: Argv): Argv {
  return cmd.option("verbose", {
    alias: "v",
    type: "count",
    describe:
      "generate additional logging information for sub-libraries at all " +
      "logging levels",
  });
}

/**
 * `--config-file` for a command that reads an exchange's configuration.
 */
export const EXCHANGE_CONFIG_FILE_DESCRIPTION = `exchange configuration file (default: ${DEFAULT_CONFIG_PATH})`;

/** `--key-file` for a command that reads, and may rotate, the shared secret. */
export const SHARED_KEY_FILE_DESCRIPTION = `key file holding the shared secret (default: ${DEFAULT_KEY_FILE_HELP})`;

/** `--key-file` for a terms-update command, which never writes the key file. */
export const UNCHANGED_KEY_FILE_DESCRIPTION = `this partnership's key file, read and not changed, and not read where the configuration names a key_store (default: ${DEFAULT_KEY_FILE_HELP})`;

/** `--include-matching-key`, which every command running an exchange from a
 * configuration takes. */
export const INCLUDE_MATCHING_KEY_OPTION = {
  type: "boolean",
  describe:
    "add a last column, matched_on_key, to the result file, naming " +
    "the linkage key each pair matched on. Local to this run: nothing " +
    "extra is sent and your partner's result is unchanged. Requires " +
    "the cascade linkage strategy and the psi algorithm. Overrides " +
    "include_matching_key in config; --no-include-matching-key " +
    "turns it off for this run",
} as const;

/**
 * Add `--sweep-exchange-files` and `--force-retain-sweep`, the CLI-only
 * controls of a command that runs an exchange from a shared directory.
 */
export function addSweepOptions(cmd: Argv): Argv {
  return cmd
    .option("sweep-exchange-files", {
      type: "boolean",
      describe:
        "before rendezvous, delete every protocol file left in the directory " +
        "(yours and your partner's: hellos, acks, locks, joining sentinels, " +
        "messages) and start a fresh exchange. Foreign (non-protocol) files are " +
        "never deleted. Use to recover a directory after a crashed or " +
        "mismatched prior run, once you have confirmed no other session is " +
        "using it. CLI-only and invocation-scoped: it is never persisted to " +
        "alcove.yaml. Refuses where the directory may hold a retain-mode " +
        "transcript unless " +
        "--force-retain-sweep is also set",
    })
    .option("force-retain-sweep", {
      type: "boolean",
      describe:
        "DANGEROUS. Permit --sweep-exchange-files to delete a retain-mode audit " +
        "transcript (a directory that you or your partner run in retain mode, " +
        "or one whose partner hello cannot be read); the " +
        "prior transcript is permanently lost. Requires --sweep-exchange-files; " +
        "on its own it is rejected. Only use when you intend to discard the " +
        "transcript",
    });
}

/**
 * Add `--linkage-strategy`. The sentence after the shared text differs by
 * command: `invite` can take its terms from a configuration file, where the
 * flag does nothing, and a quick exchange infers each party's terms
 * separately, so the two values must match.
 */
export function addLinkageStrategyOption(
  cmd: Argv,
  command: "invite" | "quick exchange",
): Argv {
  return cmd.option("linkage-strategy", {
    type: "string",
    describe:
      "how the agreed linkage keys are run on the wire (default: cascade). " +
      "cascade runs one dependent PSI round per key; single-pass batches " +
      "every key into one exchange for a constant round-trip count, at the " +
      "cost of disclosing your full per-key value structure to the " +
      "receiver; this is a consented disclosure tradeoff, not a free " +
      "speed-up. " +
      (command === "invite"
        ? "Has no effect when linkage terms come from an existing " +
          "configuration file (set linkage_strategy there). "
        : "Both parties must select the same value or the exchange aborts. ") +
      "See https://github.com/georgetown-mdi/alcove/blob/main/docs/" +
      "EXCHANGE_REFERENCE.md (linkage_terms.linkage_strategy).",
  });
}

/**
 * Add `--csv-delimiter`, declared once here and called from the builder of
 * every command that reads a CSV, so the flag keeps one name, type, and
 * description across the CLI; `csvDelimiterFlag` (util/flags.ts) reads it
 * back. A command that reads no CSV does not add it, and `strictOptions`
 * refuses it there.
 *
 * `type: "string"` so a value that looks numeric stays a string rather than
 * reaching the accepted-set rule as a number.
 */
export function addCsvDelimiterOption(cmd: Argv): Argv {
  return cmd.option("csv-delimiter", {
    type: "string",
    describe:
      "field delimiter of the CSV this run reads, and of the result it " +
      "writes: one character, `tab`, or `detect` to take it from the input " +
      "file; default=comma",
  });
}

/**
 * Per-command overrides for the descriptions of the common bootstrap options
 * whose accurate wording is command-specific -- chiefly whether the config/key
 * files are written or read, and whether the `server-*` (and `peer-id`)
 * overrides apply to a connection URL or to a loaded config. Keyed by the yargs
 * option name; an absent key keeps the default (`invite`/`accept`) wording. Only
 * the describe text varies -- the option name, type, alias, and default live
 * once in {@link addCommonBootstrapOptions}, so a new common flag is added there
 * alone and appears in every command.
 */
export type CommonBootstrapDescribeOverrides = Partial<
  Record<
    | "config-file"
    | "key-file"
    | "server-port"
    | "server-username"
    | "server-password"
    | "server-private-key"
    | "server-private-key-passphrase"
    | "server-keyboard-interactive"
    | "server-host-key-fingerprint"
    | "peer-id"
    | "outbound-path",
    string
  >
>;

/**
 * Add the options common to the bootstrap-style commands (config/key paths,
 * identity, SFTP credential overrides, connection/exchange tuning, logging,
 * recording). Positionals and command-specific options (`accept-timeout` for
 * `invite`, `save`/sweep controls for `zero-setup`/`exchange`) are added by each
 * command's own builder. `describe` lets a command supply accurate wording for
 * the few options whose meaning differs from the `invite`/`accept` default --
 * e.g. `exchange` reads a config and has no URL, so its `server-*` text names
 * the config rather than the URL.
 */
export function addCommonBootstrapOptions(
  cmd: Argv,
  describe: CommonBootstrapDescribeOverrides = {},
): Argv {
  const beforeLogging = cmd
    .option("config-file", {
      type: "string",
      describe:
        describe["config-file"] ??
        `where to write alcove.yaml (default: ${DEFAULT_CONFIG_PATH})`,
    })
    .option("key-file", {
      type: "string",
      describe:
        describe["key-file"] ??
        `where to write the key file (default: ${DEFAULT_KEY_FILE_HELP})`,
    })
    .option("identity", {
      type: "string",
      describe:
        "who this party is (name, organization, contact). Your partner sees " +
        "this label in the agreed linkage terms. 'invite' and 'accept' " +
        "require it, except where they take linkage_terms.identity from a " +
        "configuration file instead; 'exchange' takes that field too, and " +
        "this flag replaces it for one run; a quick exchange takes the label " +
        "from this flag alone",
    })
    .option("server-port", {
      type: "number",
      describe:
        describe["server-port"] ?? "server port; overrides the port in URL",
    })
    .option("server-username", {
      type: "string",
      describe:
        describe["server-username"] ??
        "server username; overrides the username in URL",
    })
    .option("server-password", {
      type: "string",
      describe:
        describe["server-password"] ??
        "server password; use @path to read from file; overrides the " +
          "password in URL",
    })
    .option("server-private-key", {
      type: "string",
      describe:
        describe["server-private-key"] ??
        "SSH private key; use @path to read from file",
    })
    .option("server-private-key-passphrase", {
      type: "string",
      describe:
        describe["server-private-key-passphrase"] ??
        "passphrase for an encrypted SSH private key; use @path to read from " +
          "file; requires --server-private-key",
    })
    .option("server-keyboard-interactive", {
      type: "boolean",
      describe:
        describe["server-keyboard-interactive"] ??
        "answer the server's keyboard-interactive prompts with the password; " +
          "requires a password. Enable for a server that rejects the direct " +
          "password method but accepts the same password over " +
          "keyboard-interactive",
    })
    .option("server-host-key-fingerprint", {
      type: "string",
      describe:
        describe["server-host-key-fingerprint"] ??
        "pre-pin the server's SSH host-key fingerprint (OpenSSH SHA256 " +
          "format, e.g. SHA256:abc...xyz; the value ssh-keygen -lf prints, or " +
          "the fingerprint shown by a prior interactive Alcove run); use " +
          "@path to read from file, and repeat the flag to accept several " +
          "keys. Lets an unattended (non-interactive) run " +
          "connect without the interactive trust prompt; a server presenting a " +
          "different key still fails closed",
    })
    .option("server-provision", {
      type: "string",
      describe:
        "the https URL of an endpoint that starts the server on demand; it " +
        "is called once before the first connection to the server, and a " +
        "configuration this command writes keeps it for later runs",
    })
    .option("server-provision-bearer", {
      type: "string",
      describe:
        "bearer token for --server-provision; use @path to read from file",
    })
    .option("server-provision-username", {
      type: "string",
      describe:
        "HTTP Basic username for --server-provision; requires " +
        "--server-provision-password",
    })
    .option("server-provision-password", {
      type: "string",
      describe:
        "HTTP Basic password for --server-provision; use @path to read from " +
        "file",
    });
  const beforeFileHandling = addLoggingOptions(
    addConnectionTuningOptions(beforeLogging),
  )
    .option("record", {
      type: "boolean",
      default: true,
      describe:
        "after a successful exchange, write a self-attested exchange record (a " +
        "local artifact, not a signed receipt) and its private verification " +
        "keys in the output folder (the working directory when the result " +
        "goes to stdout); use --no-record to skip",
    })
    .option("event-stream", {
      type: "boolean",
      describe:
        "emit a machine-readable NDJSON event stream on file descriptor 3 for " +
        "a supervising process. Exits 64 if fd 3 is not wired. No effect on " +
        "an offline invite or accept, which runs no exchange. stdout and " +
        "stderr are unchanged. Format: " +
        "https://github.com/georgetown-mdi/alcove/blob/main/docs/" +
        "spec/CLI_EVENTS.md",
    })
    .option("allow-memory-shortfall", {
      type: "boolean",
      describe:
        "run an exchange whose matching and input need more memory than this " +
        "process has, with a warning, instead of refusing it before connecting. The " +
        "run may then run out of memory partway through. It also reads, with " +
        "a warning, an input file larger than this process's heap is " +
        "estimated to hold, on every command that reads one. On invite and " +
        "accept the matching and input check applies to every form that runs an " +
        "exchange. It also goes on, with a warning, when a single-pass " +
        "exchange's values need more heap than this process has, and over a " +
        "shared folder or SFTP when a message from your partner may need " +
        "more memory than this machine has available",
    });
  const withoutVerbose = addFileHandlingOptions(
    beforeFileHandling,
    describe["peer-id"],
  ).option("outbound-path", {
    type: "string",
    describe:
      describe["outbound-path"] ??
      "use a separate outbound folder: the URL/positional path becomes " +
        "the inbound folder your partner writes and this is the outbound " +
        "folder you write, for managed shares and SFTP servers with " +
        "distinct drop and pickup folders. Requires --retain-files; the two " +
        "folders must differ. Leave unset for a single shared folder. " +
        "Each party sets its own folders",
  });
  return addVerboseOption(withoutVerbose);
}

/**
 * Add the connection tuning flags: the timeouts, the poll interval and the
 * retry count. Declared once here for every command that takes them, so each
 * keeps one name, type and description.
 */
export function addConnectionTuningOptions(cmd: Argv): Argv {
  return cmd
    .option("connection-timeout", {
      type: "string",
      describe:
        "how long to wait for EACH attempt to connect to the primary " +
        `exchange server (maximum: ${MAX_TIMEOUT_SECONDS / 86_400}d); an ` +
        "unreachable server is re-dialed, so the whole wait is this once per " +
        "attempt plus a second between attempts; set --max-reconnect-attempts " +
        "0 to make it the whole wait. " +
        DURATION_VALUE_HELP,
    })
    .option("peer-timeout", {
      alias: "t",
      type: "string",
      describe:
        "how long to wait for your partner to arrive before giving up " +
        `(maximum: ${MAX_TIMEOUT_SECONDS / 86_400}d). ` +
        DURATION_VALUE_HELP,
    })
    .option("inactivity-timeout", {
      type: "string",
      describe:
        "how long your partner may send nothing once it has arrived, and " +
        "(on sftp and filedrop) one operation on the server or shared " +
        "folder may go unanswered, " +
        "before the exchange fails " +
        `(maximum: ${MAX_TIMEOUT_SECONDS / 86_400}d); its key in ` +
        "alcove.yaml is connection.options.inactivity_timeout_ms. It " +
        "defaults to 1h; on sftp and filedrop, longer while matching a " +
        "large exchange, set from both parties' record counts, and a value " +
        "given here is used as is. On webrtc, during matching each sign from your partner that it is " +
        `still working restarts it, and ${PARTNER_SILENCE_BOUND_MS / 60_000} ` +
        "minutes with nothing from them ends the run. The project's " +
        "WebSocket relay closes a pairing idle for about 2h26m, so a " +
        "longer value there waits no longer. " +
        DURATION_VALUE_HELP,
    })
    .option("polling-frequency", {
      type: "string",
      describe:
        "how often to poll the shared folder for the partner's files on " +
        "the sftp/filedrop channels (default: 5s on sftp, 250ms on " +
        "filedrop); its key in alcove.yaml is " +
        "connection.options.poll_interval_ms. The sftp " +
        "default keeps within SFTP servers' anti-flood limits; a sub-second " +
        "value on sftp is accepted for a demo against a controlled server " +
        "but warns. " +
        FINE_DURATION_VALUE_HELP,
    })
    .option("max-reconnect-attempts", {
      type: "number",
      describe:
        "how many times to retry a failed connection; default: 3. It also " +
        "caps mid-exchange reconnections in the default held-session mode: " +
        "past that many session drops the exchange fails, and " +
        "--connection-per-poll is not charged against it.",
    });
}

/**
 * Add the shared-folder file handling flags (`--retain-files` and the flags
 * that go with it, `--peer-id`, `--connection-per-poll`,
 * `--write-without-renaming`). Declared once here for every command that takes
 * them; `peerIdDescribe` replaces the default `--peer-id` wording.
 */
export function addFileHandlingOptions(
  cmd: Argv,
  peerIdDescribe?: string,
): Argv {
  return cmd
    .option("lockless-rendezvous", {
      type: "boolean",
      describe:
        "use the ack-handshake rendezvous instead of the atomic lock-file " +
        "race; required on sync-mediated transports that lack atomic " +
        "exclusive-create or deletion visibility during rendezvous. Both " +
        "parties must set this flag identically",
    })
    .option("peer-id", {
      type: "string",
      describe:
        peerIdDescribe ??
        "identifier for this party; appears in filenames and logs. " +
          "%Y %m %d %H %M %S (UTC), %K (16 random hex characters) and %% " +
          "are filled in for each run. Requires timestamp_in_filename: " +
          "true. Both parties must use distinct ids",
    })
    .option("timestamp-in-filename", {
      type: "boolean",
      describe:
        "encode a UTC timestamp and per-session counter in each outgoing " +
        "message filename; --retain-files implies it. Both parties must use " +
        "the same value",
    })
    .option("retain-files", {
      type: "boolean",
      describe:
        "keep all exchange files as a permanent transcript instead of " +
        "deleting them after consumption. They persist in the shared " +
        "folder (a directory on the remote SFTP host, or a folder both " +
        "parties reach), along with the plaintext rendezvous " +
        "metadata that accompanies them. Intended for sync-mediated " +
        "transports that do not propagate deletions and for audit use " +
        "cases. Turns on --timestamp-in-filename and --lockless-rendezvous, " +
        "which it needs; setting either to false with it is an error. Both " +
        "parties must set this flag identically: a mismatch is detected at " +
        "rendezvous and fails the exchange on both sides. A later exchange " +
        "may reuse the folder: the files an earlier one kept are ignored at " +
        "start-up, never deleted",
    })
    .option("ignore-files-older-than", {
      type: "string",
      describe:
        "with --retain-files, a run ignores an unanswered file your partner " +
        "left once it is older than this duration, so the run can start " +
        "(default: this side's peer timeout; maximum: " +
        `${MAX_TIMEOUT_SECONDS / 86_400}d), or infinite to never ignore one; ` +
        "its key in alcove.yaml is " +
        "connection.options.ignore_files_older_than_ms. " +
        DURATION_VALUE_HELP,
    })
    .option("connection-per-poll", {
      type: "boolean",
      describe:
        "open a fresh SFTP session for each poll cycle instead of holding one " +
        "for the whole exchange. Use it when the partner's SFTP server caps " +
        "session lifetime, and pair it with a long --polling-frequency. It " +
        "applies to the sftp channel only and each party sets it " +
        "independently",
    })
    .option("write-without-renaming", {
      type: "boolean",
      describe:
        "write each exchange file directly under its final name instead of " +
        "writing a temporary file and renaming it, for a server that does " +
        "not allow renames. Only safe where the shared folder never passes " +
        "a file to your partner while it is still being written. Applies " +
        "to the sftp and filedrop channels; each party sets it independently",
    });
}

/** The options common to `invite` and `accept`, parsed from yargs `Arguments`. */
export interface CommonBootstrapOptions {
  configFile: string;
  keyFile: string;
  identity?: string;
  serverPort?: number;
  serverUsername?: string;
  serverPassword?: string;
  serverPrivateKey?: string;
  serverPrivateKeyPassphrase?: string;
  serverKeyboardInteractive?: boolean;
  /**
   * Pre-pinned host-key fingerprint from `--server-host-key-fingerprint`,
   * already resolved (`@file`) and format-validated by
   * {@link hostKeyFingerprintFlag}. Feeds `connection.server.hostKeyFingerprint`
   * so {@link establishHostKeyTrust} finds a pin already set and skips the
   * interactive prompt; the real connection then verifies it exactly as a
   * stored pin, so a wrong value still fails closed. See hostKeyTrust.ts.
   */
  serverHostKeyFingerprint?: string | string[];
  /**
   * The start-mode `server.provision` block `--server-provision` and its
   * credential flags state, from {@link serverProvisionFlag}; its auth holds
   * any `@path` reference unread, so a configuration built from it records
   * the reference.
   */
  serverProvision?: ServerProvision;
  /**
   * {@link serverProvision} with its auth `@path` references read: the block a
   * wake call sends. Read at argument parsing, so an unreadable or empty
   * referenced file is a `UsageError` (exit 64) raised before a command
   * prints or mints anything.
   */
  serverProvisionRead?: ServerProvision;
  connectionTimeout?: number;
  peerTimeout?: number;
  inactivityTimeout?: number;
  // The --polling-frequency override, in MILLISECONDS (not seconds like the
  // timeout fields above): the poll interval is millisecond-scaled and accepts a
  // sub-second value, so it keeps its native unit through to the connection's
  // pollIntervalMs without a lossy seconds round-trip.
  pollingFrequencyMs?: number;
  maxReconnectAttempts?: number;
  locklessRendezvous?: boolean;
  peerId?: string;
  timestampInFilename?: boolean;
  retainFiles?: boolean;
  // --ignore-files-older-than, in seconds like the timeouts above, or the
  // literal "infinite".
  ignoreFilesOlderThan?: number | typeof IGNORE_FILES_OLDER_THAN_INFINITE;
  connectionPerPoll?: boolean;
  writeWithoutRenaming?: boolean;
  outboundPath?: string;
  record: boolean;
  // Opt-in NDJSON machine-interface stream on fd 3 (see eventStream.ts). A
  // boolean toggle; when absent nothing is ever written to fd 3.
  eventStream: boolean;
  /**
   * `--allow-memory-shortfall`: warn rather than refuse a run whose matching
   * and input need more memory than the process has, or an input file the main
   * thread's heap is estimated not to hold.
   */
  allowMemoryShortfall?: boolean;
  logLevel: logLibrary.LogLevelNumbers;
  logFile?: string;
  verbosity: number;
}

/** Parse the {@link CommonBootstrapOptions} from yargs `Arguments`. */
export function parseCommonBootstrapArgs(
  argv: Arguments,
): CommonBootstrapOptions {
  const logLevel = logLevelFlag(argv);

  // Each single-value (string/number) option is read through singleValue so a
  // repeated flag is rejected with a clean usage error before its array value
  // reaches a cast that lies about the type. The boolean and count options
  // (lockless-rendezvous, timestamp-in-filename, retain-files, record, verbose)
  // keep their plain casts: a repeat is valid for them.
  const serverProvision = serverProvisionFlag(argv);
  return {
    configFile: configFileFlag(argv),
    keyFile: keyFileFlag(argv),
    identity: singleValue(argv, "identity") as string | undefined,
    serverPort: serverPortFlag(argv),
    serverUsername: singleValue(argv, "server-username") as string | undefined,
    // Credential values are kept verbatim; an `@path` ref is read only
    // at the live-use boundary (readConnectionCredentials in
    // runOnlineBootstrap), so a persisted config keeps the `@path`, not the
    // resolved secret.
    serverPassword: singleValue(argv, "server-password") as string | undefined,
    serverPrivateKey: singleValue(argv, "server-private-key") as
      string | undefined,
    serverPrivateKeyPassphrase: singleValue(
      argv,
      "server-private-key-passphrase",
    ) as string | undefined,
    // Boolean toggle, so it keeps a plain cast (a repeat is valid, like the other
    // boolean flags); yargs yields true only when the enabling form is passed.
    serverKeyboardInteractive: argv["server-keyboard-interactive"] as
      boolean | undefined,
    // Unlike the credential flags above, a host-key fingerprint is non-secret and
    // has no "keep the @path out of the saved config" concern -- resolved (and
    // format-validated) here at parse time, same as the config-load path already
    // does for an @-authored host_key_fingerprint (resolveHostKeyFingerprintRef).
    serverHostKeyFingerprint: hostKeyFingerprintFlag(argv),
    serverProvision,
    serverProvisionRead:
      serverProvision === undefined
        ? undefined
        : resolveServerProvisionAtSignRefs(serverProvision, {
            bearer: "--server-provision-bearer",
            password: "--server-provision-password",
          }),
    connectionTimeout: durationFlagSeconds(
      argv,
      "connection-timeout",
      MAX_TIMEOUT_SECONDS,
    ),
    peerTimeout: durationFlagSeconds(argv, "peer-timeout", MAX_TIMEOUT_SECONDS),
    inactivityTimeout: durationFlagSeconds(
      argv,
      "inactivity-timeout",
      MAX_TIMEOUT_SECONDS,
    ),
    // Read in milliseconds (durationFlagMs, not durationFlagSeconds) so a
    // sub-second demo value survives.
    pollingFrequencyMs: durationFlagMs(argv, "polling-frequency"),
    maxReconnectAttempts: nonNegativeIntFlag(
      argv,
      "max-reconnect-attempts",
      MAX_RECONNECT_ATTEMPTS,
    ),
    locklessRendezvous: argv["lockless-rendezvous"] as boolean | undefined,
    peerId: singleValue(argv, "peer-id") as string | undefined,
    timestampInFilename: argv["timestamp-in-filename"] as boolean | undefined,
    retainFiles: argv["retain-files"] as boolean | undefined,
    ignoreFilesOlderThan: windowFlagSeconds(
      argv,
      "ignore-files-older-than",
      MAX_TIMEOUT_SECONDS,
    ),
    // Boolean toggle, so it keeps a plain cast (a repeat is valid, last-one-wins);
    // yargs yields true only when the enabling form is passed.
    connectionPerPoll: argv["connection-per-poll"] as boolean | undefined,
    writeWithoutRenaming: argv["write-without-renaming"] as boolean | undefined,
    outboundPath: singleValue(argv, "outbound-path") as string | undefined,
    // yargs sets `record` to false on --no-record and true by the option's
    // default otherwise, so it is always a boolean here.
    record: argv["record"] as boolean,
    // Boolean toggle: a repeat is valid (last-one-wins), so read it directly.
    // yargs yields true only when --event-stream is passed; default off.
    eventStream: argv["event-stream"] === true,
    allowMemoryShortfall: argv["allow-memory-shortfall"] === true,
    logLevel,
    logFile: singleValue(argv, "log-file") as string | undefined,
    verbosity: (argv["verbose"] as number | undefined) ?? 0,
  };
}

/**
 * The subset of parsed common options {@link connectionOverridesFrom} reads. A
 * `Pick` rather than the full {@link CommonBootstrapOptions} so the command
 * `Options` shapes that hold only the override fields (exchange's, zero-setup's)
 * also satisfy it; the full options object is assignable to it too.
 */
export type ConnectionOverrideOptions = Pick<
  CommonBootstrapOptions,
  | "connectionTimeout"
  | "peerTimeout"
  | "inactivityTimeout"
  | "pollingFrequencyMs"
  | "maxReconnectAttempts"
  | "serverUsername"
  | "serverPassword"
  | "serverPrivateKey"
  | "serverPrivateKeyPassphrase"
  | "serverKeyboardInteractive"
  | "serverHostKeyFingerprint"
  | "serverProvision"
  | "serverPort"
  | "locklessRendezvous"
  | "peerId"
  | "timestampInFilename"
  | "retainFiles"
  | "ignoreFilesOlderThan"
  | "connectionPerPoll"
  | "writeWithoutRenaming"
  | "outboundPath"
>;

/**
 * Map the parsed (flat) common options to the structured connection-override
 * shape, fanning the `server-*`/`--outbound-path` flags into the server
 * sub-group and the timeout/toggle flags into the options sub-group. Every
 * override here is one the operator asked to keep, so a connection built from it
 * is the one a command both runs and persists; a budget that bounds a single run
 * (the online invite's `--accept-timeout`) is applied to that run's own
 * connection instead, and never reaches this bag.
 */
export function connectionOverridesFrom(
  options: ConnectionOverrideOptions,
): ConnectionOverrides {
  return {
    server: {
      username: options.serverUsername,
      password: options.serverPassword,
      privateKey: options.serverPrivateKey,
      privateKeyPassphrase: options.serverPrivateKeyPassphrase,
      keyboardInteractive: options.serverKeyboardInteractive,
      hostKeyFingerprint: options.serverHostKeyFingerprint,
      provision: options.serverProvision,
      port: options.serverPort,
      outboundPath: options.outboundPath,
    },
    options: {
      connectionTimeout: options.connectionTimeout,
      peerTimeout: options.peerTimeout,
      inactivityTimeout: options.inactivityTimeout,
      // Already in milliseconds -- fed straight into the connection's
      // pollIntervalMs by applyConnectionOverrides, with no seconds scaling.
      pollIntervalMs: options.pollingFrequencyMs,
      maxReconnectAttempts: options.maxReconnectAttempts,
      locklessRendezvous: options.locklessRendezvous,
      peerId: options.peerId,
      timestampInFilename: options.timestampInFilename,
      retainFiles: options.retainFiles,
      ignoreFilesOlderThan: options.ignoreFilesOlderThan,
      connectionPerPoll: options.connectionPerPoll,
      writeWithoutRenaming: options.writeWithoutRenaming,
    },
  };
}

/**
 * Warn that the file-sync-only flags (`--lockless-rendezvous`, `--retain-files`,
 * `--polling-frequency`, `--peer-id`, `--timestamp-in-filename`) have no effect
 * on a channel that is not `sftp` or `filedrop`, naming whichever flags the
 * caller actually set. The channel is taken as input so the one helper serves
 * every call site: `exchange` derives it from the loaded connection
 * (post-override), `zero-setup` from the server URL (pre-connection). A
 * file-sync channel warns for none of them. Shared so the wording cannot drift
 * between the commands.
 *
 * Each caller passes the flags whose drop its own channel can reach: `invite`
 * (from a ws://wss:// URL) and `exchange` (from a `channel: webrtc` config) can
 * resolve webrtc and pass the whole set, while the online accept path reaches
 * only `--connection-per-poll`, since `connectionFromURL` has already refused a
 * webrtc URL there and a filedrop URL can drop nothing else.
 *
 * `--connection-per-poll` is the exception to "file-sync": it is SFTP-only (the
 * ephemeral-session mode dials a real SFTP socket, which filedrop's
 * connectionless client has none of), so it warns on any non-`sftp` channel --
 * INCLUDING `filedrop`, where the other three are silent -- and is therefore
 * checked before the file-sync early return below. Warn-not-block, per the
 * trusted-operator posture.
 *
 * `--polling-frequency`, `--peer-id`, and `--timestamp-in-filename` belong here
 * because `pollIntervalMs`, `peerId`, and `timestampInFilename` are
 * FileSyncOptions fields {@link applyConnectionOverrides} applies only on
 * `sftp`/`filedrop`, so on a non-file-sync channel each override is dropped
 * exactly as the two toggles are; this is where their ignored-flag warnings
 * live, and {@link warnLowPollingFrequency} (the aggressively-low advisory) is
 * correspondingly a no-op off those channels so the two never both fire.
 *
 * `--outbound-path` is NOT one of these flags, by design: unlike the silently-
 * ignored options above, {@link applyConnectionOverrides} throws on it off the
 * file-sync channels, so it needs no "ignored" warning -- a warning here would
 * falsely promise it was tolerated.
 */
export function warnUnsupportedFileSyncFlags(
  channel: ConnectionConfig["channel"],
  flags: {
    locklessRendezvous?: boolean;
    retainFiles?: boolean;
    pollingFrequencyMs?: number;
    connectionPerPoll?: boolean;
    peerId?: string;
    timestampInFilename?: boolean;
    writeWithoutRenaming?: boolean;
    ignoreFilesOlderThan?: number | typeof IGNORE_FILES_OLDER_THAN_INFINITE;
  },
  log: { info: (message: string) => void },
): void {
  // SFTP-only, so it warns on filedrop too (unlike the three below) -- checked
  // before the file-sync early return.
  if (channel !== "sftp" && flags.connectionPerPoll === true)
    log.info(
      `--connection-per-poll has no effect on the ${channel} channel and will ` +
        "be ignored; it is only supported on sftp",
    );
  if (channel === "sftp" || channel === "filedrop") return;
  if (flags.locklessRendezvous === true)
    log.info(
      `--lockless-rendezvous has no effect on the ${channel} channel and will ` +
        "be ignored; it is only supported on sftp and filedrop",
    );
  if (flags.retainFiles === true)
    log.info(
      `--retain-files has no effect on the ${channel} channel and will be ` +
        "ignored; it is only supported on sftp and filedrop",
    );
  // A number gate (not `=== true`): pollingFrequencyMs is set or unset, with no
  // negated CLI form to fold to a default the way the boolean toggles have.
  if (flags.pollingFrequencyMs !== undefined)
    log.info(
      `--polling-frequency has no effect on the ${channel} channel and will be ` +
        "ignored; it is only supported on sftp and filedrop",
    );
  // Set-or-unset, like pollingFrequencyMs above: --peer-id takes a value and has
  // no negated form. The value is operator-supplied free text reaching the
  // terminal and any --log-file, so the message names the flag alone.
  if (flags.peerId !== undefined)
    log.info(
      `--peer-id has no effect on the ${channel} channel and will be ignored; ` +
        "it is only supported on sftp and filedrop",
    );
  if (flags.timestampInFilename === true)
    log.info(
      `--timestamp-in-filename has no effect on the ${channel} channel and ` +
        "will be ignored; it is only supported on sftp and filedrop",
    );
  if (flags.writeWithoutRenaming === true)
    log.info(
      `--write-without-renaming has no effect on the ${channel} channel and ` +
        "will be ignored; it is only supported on sftp and filedrop",
    );
  if (flags.ignoreFilesOlderThan !== undefined)
    log.info(
      `--ignore-files-older-than has no effect on the ${channel} channel and ` +
        "will be ignored; it is only supported on sftp and filedrop",
    );
}

/**
 * Where the webrtc connection whose `--server-*` flags were dropped came from,
 * which is the only thing the two flags holding their own remedy differ on: a
 * `ws://`/`wss://` URL the command was given (`url`), or the `connection` block
 * of the configuration it is running (`configuration`).
 */
export type WebRTCConnectionSource = "url" | "configuration";

/**
 * Log, at info, that the `--server-*` overrides a webrtc connection cannot take
 * have no effect on it, naming whichever the caller actually set.
 * {@link applyConnectionOverrides} merges the server sub-group on `sftp` alone,
 * so on webrtc every one of them is parsed and dropped; this is the ignored-flag
 * notice for that drop, the counterpart to the file-sync one
 * {@link warnUnsupportedFileSyncFlags} emits. A no-op on every other channel,
 * where the wording below (which names a coordination server) would not apply.
 *
 * `--server-port` and `--server-username` have remedies of their own, so each
 * has its own line: the coordination server's port is part of the location the
 * connection already has, while its `username` has no webrtc form at all --
 * the server is reached by location and its API key alone (the same remedy
 * {@link WEBRTC_URL_EXTRAS_REFUSED} gives for `server.key`). Where that location
 * came from is what `source` selects, so no remedy points at a URL on the
 * caller that has none: `alcove invite` builds the connection from a
 * ws://wss:// URL, while `alcove exchange` runs one already written in the
 * configuration, where telling the operator to author a config and run exchange
 * would be circular.
 *
 * The rest are SSH authentication material with no counterpart on a signaling
 * socket at all, so they share one line, which names where the one credential
 * this channel has, the coordination server's API key, is set.
 */
export function warnUnsupportedWebRTCServerFlags(
  channel: ConnectionConfig["channel"],
  flags: {
    serverPort?: number;
    serverUsername?: string;
    serverPassword?: string;
    serverPrivateKey?: string;
    serverPrivateKeyPassphrase?: string;
    serverKeyboardInteractive?: boolean;
    serverHostKeyFingerprint?: string | string[];
  },
  log: { info: (message: string) => void },
  source: WebRTCConnectionSource,
): void {
  if (channel !== "webrtc") return;
  // Security invariant, as in warnServerOverridesIgnoredOffline: emit the flag
  // NAME only. Every value here is operator-supplied, and three of them are
  // secrets; the messages reach the terminal and any --log-file, so each stays
  // static apart from the flag name.
  if (flags.serverPort !== undefined)
    log.info(
      "--server-port has no effect on the webrtc channel and will be ignored; " +
        "the coordination server's port is part of " +
        (source === "url"
          ? "the ws:// or wss:// URL this invitation is built from."
          : "`connection.server` in the configuration this exchange runs."),
    );
  const serverKeyRemedy =
    source === "url"
      ? "For a coordination server that needs a key, author `channel: " +
        "webrtc` (with `server.key`) in alcove.yaml and run 'alcove exchange'."
      : "A coordination server's API key is set as connection.server.key in " +
        "the configuration.";
  if (flags.serverUsername !== undefined)
    log.info(
      "--server-username has no effect on the webrtc channel and will be " +
        "ignored; a webrtc connection reaches its coordination server by " +
        "location and its API key alone. For a coordination server that " +
        "needs a key, " +
        (source === "url"
          ? "author `channel: webrtc` (with `server.key`) in alcove.yaml and " +
            "run 'alcove exchange'."
          : "set `connection.server.key` in the configuration this exchange " +
            "runs."),
    );
  const sshAuthenticationFlags: ReadonlyArray<readonly [string, boolean]> = [
    ["--server-password", flags.serverPassword !== undefined],
    ["--server-private-key", flags.serverPrivateKey !== undefined],
    [
      "--server-private-key-passphrase",
      flags.serverPrivateKeyPassphrase !== undefined,
    ],
    ["--server-keyboard-interactive", flags.serverKeyboardInteractive === true],
    [
      "--server-host-key-fingerprint",
      flags.serverHostKeyFingerprint !== undefined,
    ],
  ];
  for (const [flag, set] of sshAuthenticationFlags)
    if (set)
      log.info(
        `${flag} has no effect on the webrtc channel and is ignored. ` +
          serverKeyRemedy,
      );
}

/**
 * The advisory thresholds {@link warnLowPollingFrequency} and
 * {@link warnConnectionPerPollShortInterval} measure against, re-exported from
 * core -- the console's authoring-time advisories name the same two values, and
 * core is the only module both apps can import. Their rationale lives with the
 * option fields they qualify, in `packages/connection-settings/src/connection.ts`.
 */
export { CONNECTION_PER_POLL_SHORT_INTERVAL_WARN_MS };
export { LOW_POLLING_FREQUENCY_WARN_MS };

/**
 * Warn -- but do not block -- when a `--polling-frequency` override is set
 * aggressively low (below {@link LOW_POLLING_FREQUENCY_WARN_MS}), because a
 * sub-second poll hammers the shared directory with listings and can trip a
 * commercial SFTP server's anti-flood/DoS protection and drop the connection (the
 * partner-deployment failure that motivated the conservative default). There is
 * no hard floor: a demo against a controlled server may want ~100ms.
 * A no-op when the flag is absent or at/above the threshold, so a conservative
 * value emits nothing.
 *
 * A no-op on any `channel` but `sftp`. A `filedrop` directory has no server to
 * flood, and its own default is sub-second. On a non-file-sync channel the
 * override is dropped and its ignored-flag warning is emitted by
 * {@link warnUnsupportedFileSyncFlags} instead. `channel` is `undefined` when
 * the command could not resolve one (an unknown URL scheme in zero-setup).
 *
 * Scoped to the CLI override value (the parsed `pollingFrequencyMs`), not the
 * effective merged interval: a low value already sitting in a loaded config's
 * `pollIntervalMs` is the operator's committed choice and is not re-litigated on
 * every run. The interpolated value is the operator's own numeric flag argument
 * (non-secret), so echoing it is safe. Called on the paths where the override
 * actually takes effect (zero-setup, `exchange`, and the ONLINE invite/accept);
 * the offline paths route `--polling-frequency` through
 * {@link warnOptionsOverridesIgnoredOffline} instead, since it is dropped there.
 */
export function warnLowPollingFrequency(
  channel: ConnectionConfig["channel"] | undefined,
  pollingFrequencyMs: number | undefined,
  log: { info: (message: string) => void },
): void {
  if (channel !== "sftp") return;
  if (
    pollingFrequencyMs === undefined ||
    pollingFrequencyMs >= LOW_POLLING_FREQUENCY_WARN_MS
  )
    return;
  log.info(
    `--polling-frequency ${pollingFrequencyMs}ms is below ` +
      `${LOW_POLLING_FREQUENCY_WARN_MS}ms; polling this aggressively may trip ` +
      "an SFTP server's anti-flood/DoS protection and drop the connection. Use " +
      "a sub-second interval only against a controlled server (for example a demo).",
  );
}

/**
 * Warn -- but do not block -- when `--connection-per-poll` is set with a poll
 * interval short enough that a fresh SSH handshake every cycle is wasteful
 * (below {@link CONNECTION_PER_POLL_SHORT_INTERVAL_WARN_MS}). The mode dials a new
 * session each cycle to survive a server's session-lifetime cap across long idle
 * gaps; that only pays off at a long interval, so a sub-minute effective interval
 * -- including the {@link DEFAULT_SFTP_POLLING_FREQUENCY_MS} default when none is set --
 * draws this advisory pointing at a longer `--polling-frequency`. Warn-not-block,
 * per the trusted-operator posture: a controlled test may legitimately want it.
 *
 * A no-op unless the mode is effectively on and the channel is `sftp` (it is
 * SFTP-only; on any other channel {@link warnUnsupportedFileSyncFlags} reports it
 * ignored instead, and `undefined` -- an unresolved zero-setup URL scheme -- is
 * likewise not `sftp`). Reads the EFFECTIVE merged values, not just the CLI flag,
 * so a wasteful pairing sitting in a loaded `alcove.yaml` still warns on every
 * `exchange` run -- the mode's natural home is the persisted config for a
 * recurring slow-peer exchange, so a CLI-only scope would miss its main case. The
 * interpolated interval is the operator's own numeric value (non-secret), so
 * echoing it is safe.
 */
export function warnConnectionPerPollShortInterval(
  channel: ConnectionConfig["channel"] | undefined,
  connectionPerPoll: boolean | undefined,
  pollIntervalMs: number | undefined,
  log: { info: (message: string) => void },
): void {
  if (channel !== "sftp" || connectionPerPoll !== true) return;
  const effectiveIntervalMs =
    pollIntervalMs ?? DEFAULT_SFTP_POLLING_FREQUENCY_MS;
  if (effectiveIntervalMs >= CONNECTION_PER_POLL_SHORT_INTERVAL_WARN_MS) return;
  log.info(
    `--connection-per-poll with a ${effectiveIntervalMs}ms poll interval opens ` +
      "a new SFTP session every cycle. Pair it with a --polling-frequency of " +
      "minutes.",
  );
}

/**
 * The server-block overrides that have no effect on an OFFLINE invite/accept,
 * read by {@link warnServerOverridesIgnoredOffline}. A structural subset of
 * {@link CommonBootstrapOptions} (which is assignable to it) holding the
 * `--server-*` flags and `--outbound-path`: the overrides {@link
 * applyConnectionOverrides} writes into `connection.server` (host/port/
 * credentials) and the channel's directory paths -- the connection's address and
 * credentials -- as opposed to the tuning/behavior fields it writes into
 * `connection.options`. This server block is what the offline placeholder stands
 * in for: {@link connectionFromEndpoint} writes a `REPLACE_WITH_...` host/username
 * stub, or a seeded host/port/path, so these are the overrides that would have
 * populated a field the operator edits. (The set holds the
 * username/password/private-key the placeholder marks for replacement, so it is
 * NOT the credential-free public {@link ConnectionEndpoint}, which omits them by
 * construction.)
 *
 * The tuning overrides (timeouts, `--max-reconnect-attempts`) and the file-sync
 * toggles (`--retain-files`, `--peer-id`, etc.) are ALSO dropped offline, but they
 * target the `connection.options` tuning/behavior fields, which the offline flow
 * never populates from an override -- the invitation's retain mode seeds only the
 * retain-mode trio there ({@link RETAIN_MODE_OPTIONS}), never operator tuning. So
 * the right diagnostic for them is a differently-worded one ("set it under
 * connection.options"), tracked as a follow-up, not folded in here where it would
 * blur this message's "set the connection details in that block" remedy.
 */
export type OfflineIgnoredServerOverrides = Pick<
  CommonBootstrapOptions,
  | "serverUsername"
  | "serverPassword"
  | "serverPrivateKey"
  | "serverPrivateKeyPassphrase"
  | "serverKeyboardInteractive"
  | "serverHostKeyFingerprint"
  | "serverProvision"
  | "serverPort"
  | "outboundPath"
>;

/**
 * Warn that the server-block overrides (`--server-username`, `--server-password`,
 * `--server-private-key`, `--server-private-key-passphrase`,
 * `--server-keyboard-interactive`, `--server-host-key-fingerprint`,
 * `--server-provision`, `--server-port`, and `--outbound-path`) have no effect
 * on an OFFLINE invite/accept. Those paths write a placeholder (invite) or
 * invitation-endpoint-seeded (accept) connection block for the operator to edit
 * before `alcove exchange`, rather than building a connection from a URL the way
 * the online and zero-setup paths do -- so they go through {@link
 * connectionFromEndpoint}, which applies no connection overrides, and these flags
 * would otherwise be parsed and silently dropped. The warning names exactly the
 * flags the operator set; it is a no-op when none are set. Scoped to the server
 * block these overrides populate (see {@link OfflineIgnoredServerOverrides});
 * shared between invite and accept so the wording cannot drift, and so the whole
 * `--server-*`/`--outbound-path` set is treated uniformly rather than only the one
 * flag (`--outbound-path`) whose silent loss is the most surprising.
 */
export function warnServerOverridesIgnoredOffline(
  options: OfflineIgnoredServerOverrides,
  log: { info: (message: string) => void },
): void {
  // Security invariant: push only the flag NAME, never the override value. A
  // --server-password / --server-private-key / --server-private-key-passphrase
  // value may be an inline secret (or an unresolved @path), and this warning
  // reaches the terminal and any --log-file; interpolating a value here would
  // leak it. Keep the emitted message static apart from this flag-name list.
  const ignored: string[] = [];
  if (options.serverUsername !== undefined) ignored.push("--server-username");
  if (options.serverPassword !== undefined) ignored.push("--server-password");
  if (options.serverPrivateKey !== undefined)
    ignored.push("--server-private-key");
  if (options.serverPrivateKeyPassphrase !== undefined)
    ignored.push("--server-private-key-passphrase");
  // Gate on `=== true`, not presence: yargs sets the negated form
  // (--no-server-keyboard-interactive) to false, which is also the default, so
  // only the enabling form was an override that could have done anything.
  if (options.serverKeyboardInteractive === true)
    ignored.push("--server-keyboard-interactive");
  if (options.serverHostKeyFingerprint !== undefined)
    ignored.push("--server-host-key-fingerprint");
  if (options.serverProvision !== undefined) ignored.push("--server-provision");
  if (options.serverPort !== undefined) ignored.push("--server-port");
  if (options.outboundPath !== undefined) ignored.push("--outbound-path");
  if (ignored.length === 0) return;
  log.info(
    `${ignored.join(", ")} ${ignored.length === 1 ? "has" : "have"} no effect ` +
      "on an offline invite/accept. Set " +
      `${ignored.length === 1 ? "it" : "them"} in the written configuration's ` +
      "connection block before 'alcove exchange'.",
  );
}

/**
 * The connection-OPTIONS overrides that have no effect on an OFFLINE
 * invite/accept, read by {@link warnOptionsOverridesIgnoredOffline}. A structural
 * subset of {@link CommonBootstrapOptions} (assignable to it) holding the
 * tuning/toggle flags {@link applyConnectionOverrides} writes into
 * `connection.options`: the SharedOptions timeouts/reconnect bound
 * (`--connection-timeout`, `--peer-timeout`, `--inactivity-timeout`,
 * `--max-reconnect-attempts`), the file-sync poll interval
 * (`--polling-frequency`), and the file-sync toggles
 * (`--lockless-rendezvous`, `--peer-id`, `--retain-files`,
 * `--timestamp-in-filename`) -- HOW the exchange behaves, as opposed to the
 * server block's WHERE/credentials that {@link OfflineIgnoredServerOverrides}
 * covers.
 *
 * The offline placeholder has no `options` block on any channel (the
 * invitation's retain mode seeds only the retain-mode trio,
 * {@link RETAIN_MODE_OPTIONS}, never operator tuning), so these overrides are
 * parsed and silently dropped on the offline paths. They are the
 * `connection.options` half scoped out of
 * {@link OfflineIgnoredServerOverrides} by design: warning for them belongs
 * in a separate, differently-worded diagnostic ("set them under
 * connection.options") rather than folded into the server warning's "set the
 * connection details in that block" remedy.
 *
 * Note `--accept-timeout` is NOT here: it bounds an ONLINE invite's own run and
 * reaches that run's connection alone, never an override bag. This read is of
 * the parsed `peerTimeout` field (`--peer-timeout`) directly, so an offline
 * invite with `--accept-timeout` but no `--peer-timeout` does not warn
 * spuriously.
 */
export type OfflineIgnoredOptionsOverrides = Pick<
  CommonBootstrapOptions,
  | "connectionTimeout"
  | "peerTimeout"
  | "inactivityTimeout"
  | "pollingFrequencyMs"
  | "maxReconnectAttempts"
  | "locklessRendezvous"
  | "peerId"
  | "timestampInFilename"
  | "retainFiles"
  | "ignoreFilesOlderThan"
  | "connectionPerPoll"
  | "writeWithoutRenaming"
>;

/**
 * Warn that the connection-OPTIONS overrides (`--connection-timeout`,
 * `--peer-timeout`, `--inactivity-timeout`, `--polling-frequency`,
 * `--max-reconnect-attempts`, `--lockless-rendezvous`, `--peer-id`,
 * `--timestamp-in-filename`, `--retain-files`, `--ignore-files-older-than`,
 * `--connection-per-poll`, `--write-without-renaming`) have no effect on an
 * OFFLINE invite/accept. Like the server-block overrides those paths go through
 * {@link connectionFromEndpoint}, which applies no connection overrides, but
 * these target `connection.options` -- a block the offline placeholder does not
 * contain on any channel -- so they would otherwise be parsed and silently
 * dropped. The warning names exactly the flags the operator set; it is a no-op
 * when none are set.
 *
 * Kept distinct from {@link warnServerOverridesIgnoredOffline}: that one's remedy
 * is "set the connection details in that block" (host/port/credentials/paths),
 * whereas these land under `connection.options`, so the remedy wording points
 * there instead. Shared between invite and accept so the wording cannot drift.
 */
export function warnOptionsOverridesIgnoredOffline(
  options: OfflineIgnoredOptionsOverrides,
  log: { info: (message: string) => void },
): void {
  // Security invariant: push only the flag NAME, never the override value. This
  // warning reaches the terminal and any --log-file, so interpolating a value
  // here would leak it. None of these flags is a secret today, but --peer-id is
  // an operator-supplied free string and the set may grow, so keep the emitted
  // message static apart from this flag-name list -- the same discipline
  // warnServerOverridesIgnoredOffline holds for its --server-password/-key.
  const ignored: string[] = [];
  if (options.connectionTimeout !== undefined)
    ignored.push("--connection-timeout");
  if (options.peerTimeout !== undefined) ignored.push("--peer-timeout");
  if (options.inactivityTimeout !== undefined)
    ignored.push("--inactivity-timeout");
  if (options.pollingFrequencyMs !== undefined)
    ignored.push("--polling-frequency");
  if (options.maxReconnectAttempts !== undefined)
    ignored.push("--max-reconnect-attempts");
  // The three toggles gate on `=== true`, not presence: yargs sets the negated
  // form (--no-retain-files etc.) to `false`, and `false` is the default a fresh
  // placeholder already has, so only the enabling form was an override that
  // could have done something. This matches warnUnsupportedFileSyncFlags's
  // `=== true` gate on the same toggles and avoids a warning that names
  // --retain-files when the operator actually typed --no-retain-files.
  if (options.locklessRendezvous === true)
    ignored.push("--lockless-rendezvous");
  if (options.peerId !== undefined) ignored.push("--peer-id");
  if (options.timestampInFilename === true)
    ignored.push("--timestamp-in-filename");
  if (options.retainFiles === true) ignored.push("--retain-files");
  if (options.ignoreFilesOlderThan !== undefined)
    ignored.push("--ignore-files-older-than");
  if (options.connectionPerPoll === true) ignored.push("--connection-per-poll");
  if (options.writeWithoutRenaming === true)
    ignored.push("--write-without-renaming");
  if (ignored.length === 0) return;
  log.info(
    `${ignored.join(", ")} ${ignored.length === 1 ? "has" : "have"} no effect ` +
      "on an offline invite/accept. Set " +
      `${ignored.length === 1 ? "it" : "them"} under connection.options in ` +
      "the written configuration before 'alcove exchange'.",
  );
}
