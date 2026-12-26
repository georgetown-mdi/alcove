// A stub Alcove CLI the job-driver tests point the driver at via the
// JOB_CLI_BINARY override. It emulates the parts of the real CLI the driver
// depends on: it can emit chosen fd-3 NDJSON events, write an output file, exit
// with a chosen code, and honor or ignore an interrupt signal -- all configured
// through environment variables so a test can drive one binary through many
// scenarios without a separate script per case.
//
// It also emulates the `doctor host-key`, `fingerprint`, `terms apply`,
// `relay check`, `config show`, `invite`, `accept`, `terms update`, and
// `record verify` subcommands the console spawns (self-contained branches
// that never touch the exchange emulation).
//
// Environment variables (all optional):
//   STUB_FD3_EVENTS   JSON array of event objects to write to fd 3, in order.
//                     Every occurrence of the CONFIG_FILE_PLACEHOLDER token in a
//                     string field is replaced with the --config-file value as
//                     the real CLI spells it (see displayedConfigFile), so a test
//                     can stage a message naming the configuration file the real
//                     CLI would name without knowing the workdir the driver
//                     created.
//   STUB_FD3_RAW      A raw string written verbatim to fd 3 (for malformed-line
//                     tests); written BEFORE STUB_FD3_EVENTS so a malformed
//                     preamble is observed before any terminal event.
//   STUB_EXIT_CODE    Integer exit code (default 0).
//   STUB_STDERR       Text written to stderr before exit. The
//                     CONFIG_FILE_PLACEHOLDER token is replaced as it is in
//                     STUB_FD3_EVENTS, so a test can stage a refusal the real
//                     CLI prints before its event stream is open. The real CLI
//                     escapes this route too, so the same spelling is used.
//   STUB_STDOUT       Text written to stdout before exit.
//   STUB_STDOUT_BYTES That many bytes written to stdout before exit, for an
//                     output past what one environment variable can hold.
//   STUB_OUTPUT_FILE  When set, the result is written with this content (so the
//                     result route has a file): as alcove-results-<time>.csv
//                     inside the output positional (last argv) where that names
//                     a folder, as the real CLI does, or to that path itself
//                     otherwise. A `result` event in STUB_FD3_EVENTS that states
//                     no resultPath is given the absolute path written, as the
//                     real CLI's is.
//   STUB_RUN_CREATED_AT  The ISO-8601 instant this run's stamp is made from.
//                     Defaults to the createdAt STUB_RECORD_JSON states, then
//                     to the current time.
//   STUB_PARTNER_PIN  When set, signing.partner_fingerprint is written into the
//                     document named by --config-file before the fd-3 events,
//                     as the real first-contact adoption does (it persists the
//                     pin and only then emits its warning).
//   STUB_KEY_FILE     When set, this content replaces the file named by
//                     --key-file before the fd-3 events, as the real CLI saves
//                     its rotated secret at the handshake, before the first
//                     protocol stage begins.
//   STUB_TERMS_PROPOSAL  When set, this content is written beside the document
//                     --config-file names, as `<name>.proposed-terms`, before
//                     the fd-3 events, as the real CLI writes a partner's
//                     changed terms before its refusal.
//   STUB_APPLY_STDIN_FILE  When `terms apply` is invoked, whatever it
//                     read from stdin is written to this path.
//   STUB_APPLY_EXIT_CODE  When set, `terms apply` exits with this code
//                     and writes nothing.
//   STUB_APPLY_CONSENT_EXIT_CODE  When set, an `apply --consent-to-terms`
//                     exits with this code and writes nothing, in place of
//                     STUB_APPLY_EXIT_CODE; an `apply --dry-run` is unaffected.
//   STUB_APPLY_RECORD_FILE  When set, `terms apply` writes to this
//                     path, as JSON, its argv after the subcommand, its cwd,
//                     and the text of the file its `@path` update names (null
//                     where none can be read).
//   STUB_APPLY_STDERR  Text `terms apply` writes to stderr before it
//                     exits.
//   STUB_APPLY_CONTENT  If set, a consented `terms apply` that exits 0 replaces
//                     the file --config-file names with this content, in place
//                     of appending its line.
//   STUB_APPLY_DRY_RUN_STDOUT  What an `apply --dry-run` that exits 0 prints
//                     on stdout, in place of a change list stating no change;
//                     it writes nothing.
//   STUB_APPLY_DRY_RUN_STATES_CONFIG  When set, an `apply --dry-run` that
//                     exits 0 prints a change list whose one stated line holds
//                     the SHA-256 of the file --config-file names, so the list
//                     changes when that file does.
//   STUB_APPLY_LOG_FILE  If set, each `terms apply` appends its argv after the
//                     subcommand to this path as one JSON line, so a test can
//                     count the children of one request.
//   STUB_APPLY_DELAY_MS  Milliseconds `terms apply` waits before
//                     exiting, in place of STUB_DELAY_MS, which the exchange
//                     run sharing its environment also reads. The branch honors
//                     STUB_IGNORE_SIGTERM and STUB_PID_FILE.
//   STUB_RECORD_JSON  When set, the record is written with this content, and its
//                     paired .keys.json alongside it (so the record/keys routes
//                     have files) as alcove-record-<time>.json in the working
//                     directory, the real CLI's default. The keys path
//                     is the record path with .json replaced by .keys.json,
//                     matching the CLI's keysPathFor.
//   STUB_TERMS_JSON   With STUB_RECORD_JSON, the agreed-terms file is written
//                     beside the record with this content, as
//                     alcove-record-<time>.terms.json.
//   STUB_RECEIPT_JSON When set, the receipt is written with this content as
//                     alcove-receipt-<time>.json in the working directory,
//                     where the real CLI writes it.
//   STUB_DELAY_MS     Milliseconds to wait before exiting (default 0). During
//                     the wait the process is interruptible.
//   STUB_IGNORE_SIGINT  When "1", SIGINT is ignored (to test SIGTERM escalation).
//   STUB_IGNORE_SIGTERM When "1", SIGTERM is ignored (to test SIGKILL).
//   STUB_SIGTERM_CLEANUP_MS  Milliseconds a handled SIGTERM waits before the
//                     exit 143, standing in for the real CLI's cleanup on that
//                     signal (default 0). The pending exit is written to
//                     STUB_SIGTERM_CLEANUP_FILE, when set, just before it.
//   STUB_IGNORE_STDIN_STOP  When "1", the stop request the console sends on
//                     Windows, the end of standard input under
//                     ALCOVE_STOP_ON_STDIN_END, is ignored (to test SIGKILL).
//                     Otherwise it exits 130, in every branch that honors
//                     STUB_IGNORE_SIGTERM, as the real CLI's interrupt does.
//   STUB_READY_FILE   When set, this path is written once the signal handlers
//                     above are installed, so a signalling test can wait for the
//                     child to be ready rather than sleeping.
//   STUB_ARGV_FILE    When set, the process argv (JSON array) is written to this
//                     path, so a test can assert exactly how the driver invoked
//                     the CLI (subcommand, flags, and positional order).
//   STUB_RUNTIME_FILE When set, the Node runtime the stub runs under is written
//                     to this path as JSON, before any subcommand branch: its
//                     main thread's heap_size_limit, typeof gc, and its own
//                     NODE_OPTIONS and NODE_EXTRA_CA_CERTS (null where unset).
//   STUB_PROBE_STDOUT When the `doctor host-key` subcommand is invoked, this raw
//                     string is written to stdout (so a test can feed a valid
//                     JSON line, a malformed line, or an oversized flood). When
//                     unset, a default valid line is emitted, so a driver spawned
//                     under the sanitized child env (which drops STUB_* vars) still
//                     gets a well-formed probe result. The probe branch honors
//                     STUB_EXIT_CODE, STUB_DELAY_MS, and STUB_IGNORE_SIGTERM, and
//                     never runs the exchange emulation.
//   STUB_DOCTOR_STDOUT When the `relay check` subcommand is invoked, this raw
//                     string is written to stdout; when unset, a default relay
//                     verdict whose one TURN url was reached. The branch honors
//                     STUB_EXIT_CODE, STUB_DELAY_MS, and STUB_IGNORE_SIGTERM.
//   STUB_PID_FILE     When set, the `doctor host-key`, `fingerprint`,
//                     `terms apply`, `relay check`, and `record verify`
//                     branches write their own pid to this path once their
//                     signal handler is installed, so a test can wait for the
//                     child and then ask whether it still runs.
//   STUB_FINGERPRINT_STDOUT
//                     When the `fingerprint` subcommand is invoked, this raw
//                     string is written to stdout. When unset a default `--json`
//                     line with a canonical fingerprint, bound to "Agency
//                     A" and not upgradable, is emitted. The branch also CREATES the
//                     file named by --identity-file (and the one named by
//                     --export-certificate, when present) so the driver's
//                     created-vs-loaded read of the identity path is exercised
//                     against a file that really appears. The identity create is
//                     exclusive, as the real command's is, so a name already
//                     taken -- a dangling symlink included -- is the CLI's usage
//                     exit rather than a write through it. It honors
//                     STUB_EXIT_CODE, STUB_DELAY_MS, and STUB_IGNORE_SIGTERM.
//   STUB_FINGERPRINT_READ_STDOUT
//                     The stdout of a `fingerprint` given neither --identity
//                     nor --upgrade, which reads the key: it creates nothing,
//                     and takes none of the other variables here but
//                     STUB_DELAY_MS and STUB_IGNORE_SIGTERM. When unset, it
//                     answers from the file --identity-file names, with exit
//                     64 where that holds no identity.
//   STUB_FINGERPRINT_REPLACE_IDENTITY
//                     When set, any other `fingerprint` first overwrites the
//                     file --identity-file names with this content, whatever
//                     STUB_EXIT_CODE says, as an upgrade does before its export.
//   STUB_SHOW_STDOUT, STUB_SHOW_STDERR, STUB_SHOW_EXIT_CODE,
//   STUB_SHOW_DELAY_MS
//                     The `config show` subcommand's stdout (default: a line
//                     listing the settings the --config-file states), stderr,
//                     exit code (default 0, or 64 where that file is no YAML
//                     mapping), and wait before exiting.
//   STUB_INVITE_TOKEN When the `invite` subcommand exits 0, this token is
//                     printed on stdout with a line break.
//   STUB_INVITE_KEY   When set, the `invite` subcommand writes this content to
//                     the file --key-file names, exclusively, before it exits,
//                     whatever STUB_EXIT_CODE says, and none where the
//                     --config-file names a key_store. The branch refuses a
//                     --key-file already there with exit 64, and honors
//                     STUB_STDERR, STUB_EXIT_CODE, STUB_DELAY_MS and
//                     STUB_IGNORE_SIGTERM.
//   STUB_ACCEPT_CONFIG, STUB_ACCEPT_KEY
//                     When the `accept` subcommand exits 0, this content is
//                     written exclusively to the file --config-file, and
//                     --key-file, names. Where a --config-file is already
//                     there, it is kept and the key written in place, or
//                     none where it names a key_store; where a key was
//                     stored beside it, the take also writes its records
//                     into it. The branch refuses a --key-file already
//                     there with no --config-file with exit 64, and honors
//                     STUB_IGNORE_SIGTERM and STUB_PID_FILE. The text
//                     "@stub-server-password" in the configuration is
//                     replaced by the --server-password value given.
//   STUB_ACCEPT_PARTNER_DEDUPLICATE, STUB_ACCEPT_TAKE_PIN
//                     What a take into a kept configuration writes there:
//                     `expected_partner_deduplicate` where the file has none
//                     (true where this is "true", else false), and, where
//                     the pin is set, `signing.partner_fingerprint`.
//   STUB_REVIEW_STDOUT, STUB_REVIEW_STDERR, STUB_REVIEW_EXIT_CODE
//                     What `accept --review-only` prints and its exit code
//                     (default 0); it writes no file.
//   STUB_ACCEPT_EXIT_CODE, STUB_ACCEPT_STDERR, STUB_ACCEPT_DELAY_MS
//                     The `accept` subcommand's exit code (default 0), its
//                     stderr, and its wait before exiting, in place of the
//                     variables the exchange run sharing its environment reads.
//   STUB_UPDATE_STDOUT, STUB_UPDATE_CONTENT
//                     When `terms update` exits 0, this text is its
//                     stdout, and this content replaces the file
//                     --config-file names; each unset, nothing is written.
//   STUB_UPDATE_EXIT_CODE, STUB_UPDATE_STDERR, STUB_UPDATE_DELAY_MS
//                     The `terms update` exit code (default 0), its
//                     stderr, and its wait before exiting. It honors
//                     STUB_PID_FILE and STUB_IGNORE_SIGTERM.
//   STUB_UPDATE_RECORD_FILE
//                     When set, `terms update` writes its argv after
//                     the binary and its cwd to this path as JSON.
//   STUB_ACCEPT_RECORD_FILE
//                     When set, the `accept` subcommand writes its argv after
//                     the binary, its cwd, and the path and content of its
//                     `@` invitation argument to this path as JSON.
//   STUB_VERIFY_STDOUT When the `record verify` subcommand is invoked, this
//                     raw text is its stdout (default: a VERIFIED report). It
//                     honors STUB_STDERR, STUB_EXIT_CODE, STUB_DELAY_MS, and
//                     STUB_PID_FILE, and writes its
//                     argv after the binary and its cwd to
//                     STUB_VERIFY_RECORD_FILE as JSON when that is set.
//   STUB_CWD_FILE    When set, the child's own process.cwd() is written to this
//                     path by the `fingerprint` and `exchange` branches, so a
//                     test can assert the directory the driver spawned the
//                     child in -- which is what decides whose ./alcove.yaml, or
//                     which relative credential @path, the real CLI resolves.

import { createHash } from "node:crypto";
import fs from "node:fs";
import { getHeapStatistics } from "node:v8";
import path from "node:path";

import YAML from "yaml";

import { CONFIG_SHOW_OUTPUT_VERSION } from "@alcove/cli-contract";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

// The token STUB_FD3_EVENTS spells the --config-file value with, paired with
// STUB_CONFIG_FILE_TOKEN in ./jobFixtures.ts (this file is spawned as a
// process, so the two cannot share one declaration).
const CONFIG_FILE_PLACEHOLDER = "__CONFIG_FILE__";

// The default probe line emitted when STUB_PROBE_STDOUT is unset (an all-A
// canonical fingerprint), so the probe route's round-trip is deterministic even
// when the driver's sanitized child env cannot include STUB_PROBE_STDOUT.
const DEFAULT_PROBE_LINE =
  JSON.stringify({
    fingerprint: "SHA256:" + "A".repeat(43),
    key_type: "ssh-ed25519",
  }) + "\n";

// The default verdict `relay check` emits when STUB_DOCTOR_STDOUT is unset: a
// relay check whose one TURN url was reached.
const DEFAULT_DOCTOR_RELAY_LINE =
  JSON.stringify({
    version: 1,
    mode: "relay",
    overall: "ok",
    checks: [
      {
        id: "turn_1",
        status: "ok",
        url: "turn:relay.example.org:3478",
        transport: "udp",
      },
    ],
  }) + "\n";

// The default `--json` line emitted when STUB_FINGERPRINT_STDOUT is unset
// (`FingerprintOutput`, @alcove/cli-contract): a canonical 43-character
// unpadded base64url digest (the final character drawn from the aligned set
// the config schema requires), not upgradable.
const DEFAULT_FINGERPRINT_LINE =
  JSON.stringify({
    version: 1,
    fingerprint: "B".repeat(42) + "A",
    boundIdentity: "Agency A",
    upgradable: false,
  }) + "\n";

// The CLI's usage-error exit code, which is what the real command answers when
// it cannot create the identity at the path it was given.
const FINGERPRINT_USAGE_EXIT_CODE = 64;

/**
 * Create the identity file, refusing (false) rather than writing through
 * anything already at the name. The real command creates via a temp file plus
 * linkSync, so an existing name is EEXIST -- a dangling symlink included, which
 * a plain write would follow, creating the key in whatever directory the link
 * points at. A missing folder is made first, as the real command's writer does.
 */
function createIdentityExclusively(filePath) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ stub: "identity" }), {
      flag: "wx",
    });
    return true;
  } catch {
    return false;
  }
}

/** The `--json` line for the identity in `filePath`, or undefined where the
 * file holds none. */
async function fingerprintLineOf(filePath) {
  const { certificateFromIdentityDocument, computeCertificateFingerprint } =
    await import("@alcove/core/records/signingIdentity");
  try {
    const certificate = await certificateFromIdentityDocument(
      JSON.parse(fs.readFileSync(filePath, "utf8")),
    );
    return (
      JSON.stringify({
        version: 1,
        fingerprint: await computeCertificateFingerprint(certificate),
        boundIdentity: certificate.identity,
        upgradable: false,
      }) + "\n"
    );
  } catch {
    return undefined;
  }
}

/** The value of a single `--flag=value` argv token, or undefined when absent. */
function flagValue(argv, flag) {
  const prefix = `${flag}=`;
  const token = argv.find((candidate) => candidate.startsWith(prefix));
  return token === undefined ? undefined : token.slice(prefix.length);
}

if (process.env.STUB_ARGV_FILE !== undefined)
  fs.writeFileSync(process.env.STUB_ARGV_FILE, JSON.stringify(process.argv));

if (process.env.STUB_RUNTIME_FILE !== undefined)
  fs.writeFileSync(
    process.env.STUB_RUNTIME_FILE,
    JSON.stringify({
      heapSizeLimit: getHeapStatistics().heap_size_limit,
      gc: typeof globalThis.gc,
      nodeOptions: process.env.NODE_OPTIONS ?? null,
      extraCaCerts: process.env.NODE_EXTRA_CA_CERTS ?? null,
    }),
  );

// Writes to stdout and stderr still queued at exit. A pipe write is
// asynchronous on macOS, so a process.exit taken while one is queued cuts the
// stream short of what the stub was told to write.
const pendingStdioWrites = [];

function writeStdio(stream, text) {
  pendingStdioWrites.push(
    new Promise((resolve) => stream.write(text, () => resolve())),
  );
}

function exitAfterDelay(code, delayVariable = "STUB_DELAY_MS") {
  const delayMs = Number.parseInt(process.env[delayVariable] ?? "0", 10);
  const exitOnceFlushed = () =>
    void Promise.all(pendingStdioWrites).then(() => process.exit(code));
  if (delayMs > 0) setTimeout(exitOnceFlushed, delayMs);
  else exitOnceFlushed();
}

function armStdinStop() {
  if (process.env.ALCOVE_STOP_ON_STDIN_END !== "1") return;
  process.stdin.on("end", () => {
    if (process.env.STUB_IGNORE_STDIN_STOP !== "1") process.exit(130);
  });
  process.stdin.resume();
}

// A console subcommand's signal handling, then its pid: STUB_IGNORE_SIGTERM so
// the SIGKILL escalation can be exercised, and STUB_PID_FILE written after it,
// so a test that waits for the file signals a child already prepared.
function prepareSubcommand() {
  armStdinStop();
  if (process.env.STUB_IGNORE_SIGTERM === "1")
    process.on("SIGTERM", () => {
      /* swallow: force escalation to SIGKILL */
    });
  if (process.env.STUB_PID_FILE !== undefined)
    fs.writeFileSync(process.env.STUB_PID_FILE, String(process.pid));
}

// The doctor host-key subcommand the console's host-key probe driver spawns is
// self-contained: emit a chosen stdout line and exit, never touching the
// exchange emulation below.
if (process.argv[2] === "doctor" && process.argv[3] === "host-key") {
  prepareSubcommand();
  writeStdio(
    process.stdout,
    process.env.STUB_PROBE_STDOUT ?? DEFAULT_PROBE_LINE,
  );
  exitAfterDelay(Number.parseInt(process.env.STUB_EXIT_CODE ?? "0", 10));
} else if (
  process.argv[2] === "signing" &&
  process.argv[3] === "fingerprint" &&
  flagValue(process.argv, "--identity") === undefined &&
  !process.argv.includes("--upgrade")
) {
  prepareSubcommand();
  if (process.env.STUB_CWD_FILE !== undefined)
    fs.writeFileSync(process.env.STUB_CWD_FILE, process.cwd());
  const line =
    process.env.STUB_FINGERPRINT_READ_STDOUT ??
    (await fingerprintLineOf(flagValue(process.argv, "--identity-file")));
  if (line !== undefined) writeStdio(process.stdout, line);
  exitAfterDelay(line === undefined ? FINGERPRINT_USAGE_EXIT_CODE : 0);
} else if (process.argv[2] === "signing" && process.argv[3] === "fingerprint") {
  prepareSubcommand();
  if (process.env.STUB_CWD_FILE !== undefined)
    fs.writeFileSync(process.env.STUB_CWD_FILE, process.cwd());
  const exitCode = Number.parseInt(process.env.STUB_EXIT_CODE ?? "0", 10);
  let outcome = exitCode;
  const replacementIdentity = process.env.STUB_FINGERPRINT_REPLACE_IDENTITY;
  if (replacementIdentity !== undefined) {
    // An upgrade replaces the identity file before it writes the export, so a
    // run that then fails leaves the replacement on disk.
    const identityFile = flagValue(process.argv, "--identity-file");
    if (identityFile !== undefined)
      fs.writeFileSync(identityFile, replacementIdentity);
  }
  if (exitCode === 0) {
    // The real command creates the identity file (and the export) before it
    // prints, so the stub does too: the driver reads the identity path's presence
    // BEFORE spawning, and a second invocation must therefore see the file this
    // one left. Create-or-REUSE, as the real command is: an identity already
    // there is loaded, never rewritten, so a read of one in a read-only mount
    // writes nothing.
    const identityFile = flagValue(process.argv, "--identity-file");
    if (
      identityFile !== undefined &&
      !fs.existsSync(identityFile) &&
      !createIdentityExclusively(identityFile)
    )
      outcome = FINGERPRINT_USAGE_EXIT_CODE;
    if (outcome === 0) {
      const exportFile = flagValue(process.argv, "--export-certificate");
      if (exportFile !== undefined)
        fs.writeFileSync(exportFile, JSON.stringify({ stub: "certificate" }));
      writeStdio(
        process.stdout,
        process.env.STUB_FINGERPRINT_STDOUT ?? DEFAULT_FINGERPRINT_LINE,
      );
    }
  }
  exitAfterDelay(outcome);
} else if (process.argv[2] === "terms" && process.argv[3] === "apply") {
  prepareSubcommand();
  runApplyStub();
} else if (process.argv[2] === "relay" && process.argv[3] === "check") {
  prepareSubcommand();
  writeStdio(
    process.stdout,
    process.env.STUB_DOCTOR_STDOUT ?? DEFAULT_DOCTOR_RELAY_LINE,
  );
  exitAfterDelay(Number.parseInt(process.env.STUB_EXIT_CODE ?? "0", 10));
} else if (process.argv[2] === "config" && process.argv[3] === "show") {
  prepareSubcommand();
  runConfigShowStub();
} else if (process.argv[2] === "invite") {
  prepareSubcommand();
  runInviteStub();
} else if (process.argv[2] === "accept") {
  prepareSubcommand();
  runAcceptStub();
} else if (process.argv[2] === "terms" && process.argv[3] === "update") {
  prepareSubcommand();
  runUpdateStub();
} else if (process.argv[2] === "record" && process.argv[3] === "verify") {
  prepareSubcommand();
  if (process.env.STUB_VERIFY_RECORD_FILE !== undefined)
    fs.writeFileSync(
      process.env.STUB_VERIFY_RECORD_FILE,
      JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }),
    );
  if (process.env.STUB_STDERR !== undefined)
    writeStdio(process.stderr, process.env.STUB_STDERR);
  writeStdio(
    process.stdout,
    process.env.STUB_VERIFY_STDOUT ?? "VERIFIED: every check passed.\n",
  );
  exitAfterDelay(Number.parseInt(process.env.STUB_EXIT_CODE ?? "0", 10));
} else {
  runExchangeStub();
}

// The `config show --json` subcommand: list each setting the --config-file
// states, by its snake_case key, as the file's own. The real command also
// validates the file and lists defaults.
function runConfigShowStub() {
  const config = readConfigMapping(flagValue(process.argv, "--config-file"));
  const settings = [];
  const list = (value, key) => {
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      for (const [name, item] of Object.entries(value))
        list(item, key === "" ? name : `${key}.${name}`);
    else settings.push({ key, source: "file", value });
  };
  if (config !== undefined) list(snakeizeKeys(config), "");
  if (process.env.STUB_SHOW_STDERR !== undefined)
    writeStdio(process.stderr, process.env.STUB_SHOW_STDERR);
  const exitCode = Number.parseInt(
    process.env.STUB_SHOW_EXIT_CODE ?? (config === undefined ? "64" : "0"),
    10,
  );
  if (exitCode === 0)
    writeStdio(
      process.stdout,
      process.env.STUB_SHOW_STDOUT ??
        `${JSON.stringify({ version: CONFIG_SHOW_OUTPUT_VERSION, settings })}\n`,
    );
  exitAfterDelay(exitCode, "STUB_SHOW_DELAY_MS");
}

// The offline `invite` subcommand the console's invitation mint spawns:
// refuse an existing --key-file as the real command does, write
// STUB_INVITE_KEY there exclusively when set and the --config-file names no
// key_store, which takes the secret in its place, write STUB_STDERR, then exit
// STUB_EXIT_CODE, printing STUB_INVITE_TOKEN and a line break only on 0.
function runInviteStub() {
  const keyFile = flagValue(process.argv, "--key-file");
  if (keyFile !== undefined && fs.existsSync(keyFile)) {
    writeStdio(
      process.stderr,
      `refusing to overwrite existing file: ${keyFile}\n`,
    );
    exitAfterDelay(64);
    return;
  }
  if (
    keyFile !== undefined &&
    process.env.STUB_INVITE_KEY !== undefined &&
    !namesKeyStore(flagValue(process.argv, "--config-file"))
  )
    fs.writeFileSync(keyFile, process.env.STUB_INVITE_KEY, {
      flag: "wx",
      mode: 0o600,
    });
  if (process.env.STUB_STDERR !== undefined)
    writeStdio(process.stderr, process.env.STUB_STDERR);
  const exitCode = Number.parseInt(process.env.STUB_EXIT_CODE ?? "0", 10);
  if (exitCode === 0)
    writeStdio(process.stdout, `${process.env.STUB_INVITE_TOKEN ?? ""}\n`);
  exitAfterDelay(exitCode);
}

// The offline `alcove accept --no-run` the console's acceptance spawns:
// record what it was given, refuse an existing --key-file with no
// --config-file beside it as the real command does, then exit
// STUB_ACCEPT_EXIT_CODE, writing only on 0: a --config-file already there is
// kept and STUB_ACCEPT_KEY written over the key in place; where a key was
// beside it, the take also writes its records into the configuration, as
// the real take does (takeRecordsInto). Otherwise STUB_ACCEPT_CONFIG and
// STUB_ACCEPT_KEY are written exclusively. Its own variables, since one
// child environment serves the exchange run that follows it. With
// --review-only it writes nothing (reviewOnly).
function runAcceptStub() {
  if (process.argv.includes("--review-only")) {
    reviewOnly();
    return;
  }
  const configFile = flagValue(process.argv, "--config-file");
  const keyFile = flagValue(process.argv, "--key-file");
  if (process.env.STUB_ACCEPT_RECORD_FILE !== undefined) {
    const invitationArg = process.argv.find((token) => token.startsWith("@"));
    fs.writeFileSync(
      process.env.STUB_ACCEPT_RECORD_FILE,
      JSON.stringify({
        argv: process.argv.slice(2),
        cwd: process.cwd(),
        invitationPath: invitationArg?.slice(1),
        invitation:
          invitationArg === undefined
            ? undefined
            : fs.readFileSync(invitationArg.slice(1), "utf8"),
      }),
    );
  }
  const configKept = configFile !== undefined && fs.existsSync(configFile);
  if (keyFile !== undefined && fs.existsSync(keyFile) && !configKept) {
    writeStdio(
      process.stderr,
      `refusing to overwrite existing file: ${keyFile}\n`,
    );
    exitAfterDelay(64, "STUB_ACCEPT_DELAY_MS");
    return;
  }
  if (process.env.STUB_ACCEPT_STDERR !== undefined)
    writeStdio(process.stderr, process.env.STUB_ACCEPT_STDERR);
  const exitCode = Number.parseInt(
    process.env.STUB_ACCEPT_EXIT_CODE ?? "0",
    10,
  );
  if (exitCode === 0) {
    if (!configKept && configFile !== undefined)
      writeAcceptFile(
        configFile,
        process.env.STUB_ACCEPT_CONFIG?.replace(
          "@stub-server-password",
          () => flagValue(process.argv, "--server-password") ?? "",
        ),
        "wx",
      );
    if (configKept && keyStoredBeside(configFile, keyFile))
      takeRecordsInto(configFile);
    if (keyFile !== undefined && !namesKeyStore(configFile))
      writeAcceptFile(
        keyFile,
        process.env.STUB_ACCEPT_KEY,
        configKept ? "w" : "wx",
      );
  }
  exitAfterDelay(exitCode, "STUB_ACCEPT_DELAY_MS");
}

// The configuration at `configFile` as a YAML mapping, or undefined.
function readConfigMapping(configFile) {
  try {
    const parsed = YAML.parse(fs.readFileSync(configFile, "utf8"));
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

// Whether the configuration names a key_store, which holds the secret in
// place of a key file: the take then saves it there and writes no key file.
function namesKeyStore(configFile) {
  const config =
    configFile === undefined ? undefined : readConfigMapping(configFile);
  return config?.key_store !== undefined;
}

// Whether a key is stored beside the kept configuration: the key file, or
// the key_store it names. Only then is the invitation taken in place.
function keyStoredBeside(configFile, keyFile) {
  return (
    namesKeyStore(configFile) ||
    (keyFile !== undefined && fs.existsSync(keyFile))
  );
}

// The records a take writes into the kept configuration, as the real take
// does: `expected_partner_deduplicate` where the file has none
// (STUB_ACCEPT_PARTNER_DEDUPLICATE, default false), and, where
// STUB_ACCEPT_TAKE_PIN is set, `signing.partner_fingerprint` over the pin on
// file, under an unsigned block where the file has none.
function takeRecordsInto(configFile) {
  const config = readConfigMapping(configFile);
  if (config === undefined) return;
  if (config.expected_partner_deduplicate === undefined)
    config.expected_partner_deduplicate =
      process.env.STUB_ACCEPT_PARTNER_DEDUPLICATE === "true";
  if (process.env.STUB_ACCEPT_TAKE_PIN !== undefined)
    config.signing = {
      mode: "none",
      ...(config.signing ?? {}),
      partner_fingerprint: process.env.STUB_ACCEPT_TAKE_PIN,
    };
  fs.writeFileSync(configFile, YAML.stringify(config), { mode: 0o600 });
}

// `alcove accept --review-only`: print STUB_REVIEW_STDOUT (default nothing)
// and STUB_REVIEW_STDERR, then exit STUB_REVIEW_EXIT_CODE (default 0),
// writing no file, over kept --config-file and --key-file paths as over none.
function reviewOnly() {
  if (process.env.STUB_REVIEW_STDERR !== undefined)
    writeStdio(process.stderr, process.env.STUB_REVIEW_STDERR);
  if (process.env.STUB_REVIEW_STDOUT !== undefined)
    writeStdio(process.stdout, process.env.STUB_REVIEW_STDOUT);
  exitAfterDelay(Number.parseInt(process.env.STUB_REVIEW_EXIT_CODE ?? "0", 10));
}

function writeAcceptFile(file, content, flag) {
  if (content !== undefined)
    fs.writeFileSync(file, content, { flag, mode: 0o600 });
}

// The `terms update` child the console's terms update spawns: record its argv
// and cwd, replace the configuration with STUB_UPDATE_CONTENT and print
// STUB_UPDATE_STDOUT on a 0 exit, write STUB_UPDATE_STDERR, then exit.
function runUpdateStub() {
  if (process.env.STUB_UPDATE_RECORD_FILE !== undefined)
    fs.writeFileSync(
      process.env.STUB_UPDATE_RECORD_FILE,
      JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }),
    );
  const exitCode = Number.parseInt(
    process.env.STUB_UPDATE_EXIT_CODE ?? "0",
    10,
  );
  const configFile = flagValue(process.argv, "--config-file");
  if (exitCode === 0) {
    if (
      configFile !== undefined &&
      process.env.STUB_UPDATE_CONTENT !== undefined
    )
      fs.writeFileSync(configFile, process.env.STUB_UPDATE_CONTENT);
    if (process.env.STUB_UPDATE_STDOUT !== undefined)
      writeStdio(process.stdout, process.env.STUB_UPDATE_STDOUT);
  }
  if (process.env.STUB_UPDATE_STDERR !== undefined)
    writeStdio(process.stderr, process.env.STUB_UPDATE_STDERR);
  exitAfterDelay(exitCode, "STUB_UPDATE_DELAY_MS");
}

// The `terms apply` subcommand the console's terms-proposal apply spawns: with
// --consent-to-terms, append a line to the file --config-file names, standing
// in for the rewrite. An `@path` update naming no file is the real command's usage exit.
// STUB_APPLY_EXIT_CODE, when set, replaces the whole run with that exit -- its
// own variable, since one child environment serves the exchange a test stages
// alongside it.
function runApplyStub() {
  const chunks = [];
  process.stdin.on("data", (chunk) => chunks.push(chunk));
  process.stdin.on("end", () => {
    const answer = Buffer.concat(chunks).toString("utf8");
    if (process.env.STUB_APPLY_STDIN_FILE !== undefined)
      fs.writeFileSync(process.env.STUB_APPLY_STDIN_FILE, answer);
    const updateArgument = process.argv.find((token) => token.startsWith("@"));
    if (process.env.STUB_APPLY_LOG_FILE !== undefined)
      fs.appendFileSync(
        process.env.STUB_APPLY_LOG_FILE,
        `${JSON.stringify(process.argv.slice(2))}\n`,
      );
    if (process.env.STUB_APPLY_RECORD_FILE !== undefined) {
      let update = null;
      try {
        update =
          updateArgument === undefined
            ? null
            : fs.readFileSync(updateArgument.slice(1), "utf8");
      } catch {
        update = null;
      }
      fs.writeFileSync(
        process.env.STUB_APPLY_RECORD_FILE,
        JSON.stringify({
          argv: process.argv.slice(2),
          cwd: process.cwd(),
          update,
        }),
      );
    }
    if (process.env.STUB_APPLY_STDERR !== undefined)
      writeStdio(process.stderr, process.env.STUB_APPLY_STDERR);
    const applyExitCode = process.argv.includes("--consent-to-terms")
      ? (process.env.STUB_APPLY_CONSENT_EXIT_CODE ??
        process.env.STUB_APPLY_EXIT_CODE)
      : process.env.STUB_APPLY_EXIT_CODE;
    if (applyExitCode !== undefined) {
      exitAfterDelay(Number.parseInt(applyExitCode, 10), "STUB_APPLY_DELAY_MS");
      return;
    }
    if (
      updateArgument === undefined ||
      !fs.existsSync(updateArgument.slice(1))
    ) {
      exitAfterDelay(64, "STUB_APPLY_DELAY_MS");
      return;
    }
    if (process.argv.includes("--dry-run")) {
      const dryRunConfig = flagValue(process.argv, "--config-file");
      const stated =
        process.env.STUB_APPLY_DRY_RUN_STATES_CONFIG !== undefined &&
        dryRunConfig !== undefined
          ? `configuration ${createHash("sha256").update(fs.readFileSync(dryRunConfig)).digest("hex")}`
          : "linkage terms: no change";
      writeStdio(
        process.stdout,
        process.env.STUB_APPLY_DRY_RUN_STDOUT ??
          `${JSON.stringify({ version: 1, otherTerms: [], stated: [stated] })}\n`,
      );
      exitAfterDelay(0, "STUB_APPLY_DELAY_MS");
      return;
    }
    const configFile = flagValue(process.argv, "--config-file");
    if (
      process.argv.includes("--consent-to-terms") &&
      configFile !== undefined
    ) {
      if (process.env.STUB_APPLY_CONTENT !== undefined)
        fs.writeFileSync(configFile, process.env.STUB_APPLY_CONTENT);
      else fs.appendFileSync(configFile, "# applied by the stub\n");
    }
    exitAfterDelay(0, "STUB_APPLY_DELAY_MS");
  });
}

function runExchangeStub() {
  // Write the result artifacts BEFORE the fd-3 events, so a terminal `result`
  // event implies the output/record/keys files are already on disk. This mirrors
  // the real CLI (whose result event means the result has been written) and lets a
  // test that waits for the terminal event read the files without racing the
  // child's write.
  if (process.env.STUB_CWD_FILE !== undefined)
    fs.writeFileSync(process.env.STUB_CWD_FILE, process.cwd());
  const stamp = runStamp();
  let writtenResultPath;
  if (process.env.STUB_OUTPUT_FILE !== undefined) {
    writtenResultPath = resultFilePath(
      process.argv[process.argv.length - 1],
      stamp,
    );
    fs.writeFileSync(writtenResultPath, process.env.STUB_OUTPUT_FILE);
  }

  if (process.env.STUB_KEY_FILE !== undefined)
    writeKeyFile(process.env.STUB_KEY_FILE);

  // The real CLI persists an adopted pin into its configuration file and only
  // then emits the warning naming it, so the stub writes before its fd-3 events
  // too: a relay that reads the value back must find it already on file.
  if (process.env.STUB_PARTNER_PIN !== undefined) {
    const configPath = separatedFlagValue(process.argv, "--config-file");
    if (configPath !== undefined) {
      const document = YAML.parseDocument(fs.readFileSync(configPath, "utf8"));
      if (!document.hasIn(["signing", "mode"]))
        document.setIn(["signing", "mode"], "none");
      document.setIn(
        ["signing", "partner_fingerprint"],
        process.env.STUB_PARTNER_PIN,
      );
      fs.writeFileSync(configPath, document.toString());
    }
  }

  // The real CLI writes a partner's changed terms beside its configuration
  // before it emits the refusal naming them, so the stub does too.
  if (process.env.STUB_TERMS_PROPOSAL !== undefined) {
    const configPath = separatedFlagValue(process.argv, "--config-file");
    if (configPath !== undefined)
      fs.writeFileSync(
        configPath.replace(/\.yaml$/, ".proposed-terms"),
        process.env.STUB_TERMS_PROPOSAL,
      );
  }

  if (process.env.STUB_RECORD_JSON !== undefined) {
    const recordPath = `./alcove-record-${stamp}.json`;
    const keysPath = recordPath.endsWith(".json")
      ? recordPath.slice(0, -".json".length) + ".keys.json"
      : recordPath + ".keys.json";
    fs.writeFileSync(recordPath, process.env.STUB_RECORD_JSON);
    fs.writeFileSync(keysPath, JSON.stringify({ salts: {} }));
    if (process.env.STUB_TERMS_JSON !== undefined)
      fs.writeFileSync(
        recordPath.slice(0, -".json".length) + ".terms.json",
        process.env.STUB_TERMS_JSON,
      );
  }

  if (process.env.STUB_RECEIPT_JSON !== undefined)
    fs.writeFileSync(
      `./alcove-receipt-${stamp}.json`,
      process.env.STUB_RECEIPT_JSON,
    );

  if (process.env.STUB_FD3_RAW !== undefined)
    writeFd3(process.env.STUB_FD3_RAW);
  // Substituted after the parse, per string field, rather than into the JSON
  // text: the replacement holds a backslash for every character the display
  // escape rewrites, which is no valid escape inside a JSON string.
  const events = JSON.parse(process.env.STUB_FD3_EVENTS ?? "[]").map((event) =>
    withResultPath(
      Object.fromEntries(
        Object.entries(event).map(([key, value]) => [
          key,
          typeof value === "string" ? withConfigFile(value) : value,
        ]),
      ),
      writtenResultPath,
    ),
  );
  for (const event of events) writeFd3(JSON.stringify(event) + "\n");

  if (process.env.STUB_STDERR !== undefined)
    writeStdio(process.stderr, withConfigFile(process.env.STUB_STDERR));
  if (process.env.STUB_STDOUT !== undefined)
    writeStdio(process.stdout, process.env.STUB_STDOUT);
  if (process.env.STUB_STDOUT_BYTES !== undefined)
    writeStdio(
      process.stdout,
      "x".repeat(Number.parseInt(process.env.STUB_STDOUT_BYTES, 10)),
    );

  const exitCode = Number.parseInt(process.env.STUB_EXIT_CODE ?? "0", 10);

  armStdinStop();
  if (process.env.STUB_IGNORE_SIGINT === "1")
    process.on("SIGINT", () => {
      /* swallow: force escalation to SIGTERM */
    });
  if (process.env.STUB_IGNORE_SIGTERM === "1")
    process.on("SIGTERM", () => {
      /* swallow: force escalation to SIGKILL */
    });

  // A default SIGINT/SIGTERM (not ignored above) exits with the conventional
  // signal code so the driver's cancellation classification can be exercised.
  if (process.env.STUB_IGNORE_SIGINT !== "1")
    process.on("SIGINT", () => process.exit(130));
  if (process.env.STUB_IGNORE_SIGTERM !== "1")
    process.on("SIGTERM", () => {
      const cleanupMs = Number.parseInt(
        process.env.STUB_SIGTERM_CLEANUP_MS ?? "0",
        10,
      );
      const exitCleanedUp = () => {
        if (process.env.STUB_SIGTERM_CLEANUP_FILE !== undefined)
          fs.writeFileSync(process.env.STUB_SIGTERM_CLEANUP_FILE, "cleaned up");
        process.exit(143);
      };
      if (cleanupMs > 0) setTimeout(exitCleanedUp, cleanupMs);
      else exitCleanedUp();
    });

  // Written only once every handler above is installed, so a signalling test can
  // wait for the state it is exercising to actually be in place. Sleeping
  // instead races the child's startup: a signal delivered before registration
  // takes the DEFAULT action, so an ignore-and-escalate case silently becomes a
  // first-signal kill and the terminal holds the wrong code.
  if (process.env.STUB_READY_FILE !== undefined)
    fs.writeFileSync(process.env.STUB_READY_FILE, "ready");

  exitAfterDelay(exitCode);
}

/** Replace the file --key-file names, through a rename, as the real CLI's
 * owner-only key-file write does. */
function writeKeyFile(content) {
  const keyPath = separatedFlagValue(process.argv, "--key-file");
  if (keyPath === undefined) return;
  const temporaryPath = `${keyPath}.stub-tmp`;
  fs.writeFileSync(temporaryPath, content, { mode: 0o600 });
  fs.renameSync(temporaryPath, keyPath);
}

/** Text with the placeholder token spelled as the --config-file value, so a
 * staged message names the file the real CLI would name. A function replacement
 * rather than a string one, so a `$` in the path is a character and not a
 * replacement pattern. */
function withConfigFile(text) {
  return text.replaceAll(CONFIG_FILE_PLACEHOLDER, () => displayedConfigFile());
}

/**
 * The --config-file value as the real CLI spells it in a message it emits:
 * display-escaped, because the CLI escapes every message it puts on fd 3 or on
 * stderr (`buildErrorEvent` and `buildWarningEvent` in
 * `apps/cli/src/eventStream.ts`, and the top-level stderr render in
 * `apps/cli/src/index.ts`). A path of printable ASCII with no backslash comes
 * back unchanged; one holding anything else does not, and staging it raw leaves
 * a relay searching a message for the escaped spelling untested against the
 * spelling that actually arrives.
 */
function displayedConfigFile() {
  return sanitizeForDisplay(
    separatedFlagValue(process.argv, "--config-file") ?? "",
    { maxLength: Infinity },
  );
}

function writeFd3(line) {
  try {
    fs.writeSync(3, line);
  } catch {
    // fd 3 not wired; ignore (mirrors the real CLI's fail-safe writer).
  }
}

/** The stamp this run's artifact names share, made from its createdAt as the
 * CLI's recordFileStamp makes it. */
function runStamp() {
  return runCreatedAt().replace(/[:.]/g, "-");
}

function runCreatedAt() {
  if (process.env.STUB_RUN_CREATED_AT !== undefined)
    return process.env.STUB_RUN_CREATED_AT;
  if (process.env.STUB_RECORD_JSON !== undefined) {
    try {
      const createdAt = JSON.parse(process.env.STUB_RECORD_JSON).createdAt;
      if (typeof createdAt === "string") return createdAt;
    } catch {
      // A record body a test made unparseable on purpose names no stamp.
    }
  }
  return new Date().toISOString();
}

/** Where the result goes, by the CLI's own rule: a path ending in a separator
 * or naming an existing directory is a folder, and gets a stamped name. */
function resultFilePath(output, stamp) {
  let folder = output.endsWith("/") || output.endsWith(path.sep);
  if (!folder)
    try {
      folder = fs.statSync(output).isDirectory();
    } catch {
      folder = false;
    }
  return folder ? path.join(output, `alcove-results-${stamp}.csv`) : output;
}

/** A `result` event as the real CLI emits it: holding the absolute path of the
 * result file it wrote, unless the test staged one of its own. */
function withResultPath(event, writtenResultPath) {
  if (
    event.type !== "result" ||
    event.resultWritten === false ||
    writtenResultPath === undefined ||
    event.resultPath !== undefined
  )
    return event;
  return { ...event, resultPath: path.resolve(writtenResultPath) };
}

/** The value of a flag the exchange argv passes as two tokens, tolerating the
 * `--flag=value` spelling as well. The exchange driver uses the separated form
 * for every flag it passes; `flagValue` above answers the fingerprint and probe
 * subcommands, which use the joined one. */
function separatedFlagValue(argv, flag) {
  const flagIndex = argv.indexOf(flag);
  if (flagIndex !== -1 && flagIndex + 1 < argv.length)
    return argv[flagIndex + 1];
  return flagValue(argv, flag);
}
