import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";
import { parseDocument } from "yaml";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  ERROR_MESSAGE_CHAIN_FIELD,
  ERROR_NEXT_STEP_FIELD,
  ERROR_NEXT_STEP_SPANS_FIELD,
} from "@alcove/console-job-api/relayErrorChain";
import {
  PARTNER_PIN_UNRECORDABLE_FAILURE,
  partnerCertificatePinnedNotice,
  recordedPartnerFingerprint,
} from "@jobs/partnerPinNotice";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { WARNING_MESSAGE_SPANS_FIELD } from "@alcove/console-job-api/relayEvent";
import { composeConfigDocument } from "@jobs/intentConfig";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import {
  STUB_CLI_PATH,
  STUB_CONFIG_FILE_AS_TYPED_TOKEN,
  STUB_CONFIG_FILE_TOKEN,
  awaitTerminalEmitted,
  openedConfigurationRun,
  validIntent,
  validLinkageTerms,
} from "../../utils/jobFixtures";

import type { JobExchangeIntent } from "@alcove/console-job-api/intentSchemas";
import type { JobRecord } from "@jobs/jobManager";
import type { RelayEvent } from "@alcove/console-job-api/relayEvent";

// What the console tells an operator about a first authenticated contact: the
// notice a run that pinned the partner's certificate raises, and the failure a
// run that could not record the pin stops on. Each of the CLI's own sentences
// names the configuration file the pin goes into, a path inside this container,
// so the relay rebuilds them from console copy and the recorded value.

/** A canonical 43-character fingerprint (the final character drawn from the
 * aligned set the config schema requires). */
const ADOPTED_FINGERPRINT = "E".repeat(42) + "A";

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();
const managers: Array<JobManager> = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  removeScratchDirs();
});

/** The buffered record of a job driven to its terminal event. */
async function awaitTerminal(
  manager: JobManager,
  id: string,
): Promise<JobRecord> {
  const record = manager.getJob(id)!;
  await awaitTerminalEmitted(record);
  return record;
}

/** A certificate-mode exchange configuration on disk, as a mint composes one,
 * with `pin` as the `signing.partner_fingerprint` a run records there. */
function composedConfigFile(pin: string | undefined): string {
  const dir = scratchDir("pin-config");
  const intent = validIntent({
    linkageTerms: { ...validLinkageTerms(), identity: "Agency A" },
    signing: { mode: "certificate" },
  });
  const document = parseDocument(
    composeConfigDocument(
      intent,
      path.join(dir, "rendezvous"),
      undefined,
      path.join(dir, ".alcove-signing-identity.json"),
    ),
  );
  if (pin !== undefined)
    document.setIn(["signing", "partner_fingerprint"], pin);
  const configPath = path.join(dir, JOB_FILE_NAMES.config);
  fs.writeFileSync(configPath, document.toString());
  return configPath;
}

/** One job driven to its terminal event under the given stub environment, with
 * the signing block given: the data root it ran under and the buffered record. */
async function runJob(
  label: string,
  childEnv: Record<string, string>,
  signing: JobExchangeIntent["signing"],
): Promise<{ dataRoot: string; record: JobRecord }> {
  const dataRoot = scratchDir(`${label}-root`);
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    childEnv,
  });
  managers.push(manager);
  const id = await manager.createJob(
    openedConfigurationRun(
      dataRoot,
      validIntent({
        linkageTerms: { ...validLinkageTerms(), identity: "Agency A" },
        ...(signing !== undefined ? { signing } : {}),
      }),
      { sharedFolder: scratchDir(`${label}-shared`) },
    ),
  );
  return { dataRoot, record: await awaitTerminal(manager, id) };
}

/** One certificate-mode job driven to its terminal event under the given stub
 * environment: the data root it ran under and the buffered record. */
async function runCertificateJob(
  label: string,
  childEnv: Record<string, string>,
): Promise<{ dataRoot: string; record: JobRecord }> {
  return runJob(label, childEnv, { mode: "certificate" });
}

/** The single terminal failure among the events a record buffered. */
function soleFailure(record: JobRecord): RelayEvent {
  const failures = record.events
    .map((entry) => entry.event)
    .filter((event) => event.type === "error");
  expect(failures).toHaveLength(1);
  return failures[0];
}

/** Every string value on every event the browser would be served, read out of
 * the fields themselves rather than a JSON rendering of them: that rendering
 * escapes a backslash of its own, so a path spelling that did cross would not be
 * found in it. */
function relayedStrings(record: JobRecord): Array<string> {
  const strings: Array<string> = [];
  const collect = (value: unknown): void => {
    if (typeof value === "string") strings.push(value);
    else if (Array.isArray(value)) for (const item of value) collect(item);
    else if (value !== null && typeof value === "object")
      for (const item of Object.values(value)) collect(item);
  };
  collect(record.events.map((entry) => entry.event));
  return strings;
}

/** Assert that no spelling of `value` reached the browser: neither the raw one
 * nor the one or two display escapes the CLI and the relay each apply. */
function expectNothingCrossed(record: JobRecord, value: string): void {
  const escapedOnce = sanitizeForDisplay(value, { maxLength: Infinity });
  const spellings = [
    value,
    escapedOnce,
    sanitizeForDisplay(escapedOnce, { maxLength: Infinity }),
  ];
  for (const text of relayedStrings(record))
    for (const spelling of spellings) expect(text).not.toContain(spelling);
}

/** The single warning among the events a record buffered. */
function soleWarning(record: JobRecord): RelayEvent {
  const warnings = record.events
    .map((entry) => entry.event)
    .filter((event) => event.type === "warning");
  expect(warnings).toHaveLength(1);
  return warnings[0];
}

describe("the recorded pin is read back from the configuration", () => {
  test("a pin on file is found under signing.partner_fingerprint", () => {
    expect(
      recordedPartnerFingerprint(composedConfigFile(ADOPTED_FINGERPRINT)),
    ).toBe(ADOPTED_FINGERPRINT);
  });

  test("a configuration with no pin yields none", () => {
    expect(recordedPartnerFingerprint(composedConfigFile(undefined))).toBe(
      undefined,
    );
  });

  test("a value that is not a canonical digest is not shown", () => {
    // The value comes back through a file. It is a digest the CLI derived, but
    // only a canonical one is put in front of the operator as a fingerprint to
    // compare.
    const configPath = composedConfigFile(ADOPTED_FINGERPRINT);
    fs.writeFileSync(
      configPath,
      fs
        .readFileSync(configPath, "utf8")
        .replace(ADOPTED_FINGERPRINT, "not-a-fingerprint"),
    );
    expect(recordedPartnerFingerprint(configPath)).toBe(undefined);
  });

  test("an unreadable or unparsable configuration yields none rather than throwing", () => {
    const dir = scratchDir("pin-unreadable");
    expect(recordedPartnerFingerprint(path.join(dir, "absent.yaml"))).toBe(
      undefined,
    );
    const broken = path.join(dir, JOB_FILE_NAMES.config);
    fs.writeFileSync(broken, "signing: [unclosed\n");
    expect(recordedPartnerFingerprint(broken)).toBe(undefined);
  });
});

describe("the notice states the pin without naming a file", () => {
  test("it gives the value and what to do next", () => {
    const notice = partnerCertificatePinnedNotice(ADOPTED_FINGERPRINT);
    expect(notice).toContain(ADOPTED_FINGERPRINT);
    // The invitation's channel is trusted, so the notice asks for no
    // comparison over another one.
    expect(notice).not.toMatch(/compare|channel|out of band|out-of-band/i);
    // A partner may be a web party, whose fingerprint no command prints.
    expect(notice).not.toMatch(/alcove ((identity|signing) )?fingerprint/);
    expect(notice).toBe(
      "This exchange had no partner fingerprint on file, so it pinned the " +
        "signing certificate your partner presented. Your partner's " +
        `fingerprint is ${ADOPTED_FINGERPRINT}. The pin is saved to ` +
        "alcove.yaml in your working folder, so the next exchange from that " +
        "folder checks your partner against it.",
    );
  });

  test("a value it could not read back asks for nothing", () => {
    expect(partnerCertificatePinnedNotice(undefined)).toBe(
      "This exchange had no partner fingerprint on file, so it pinned the " +
        "signing certificate your partner presented. The pin is saved to " +
        "alcove.yaml in your working folder, so the next exchange from that " +
        "folder checks your partner against it.",
    );
  });
});

// The CLI's pin notice as it writes it, naming the configuration file it
// recorded the value into (the token the stub replaces with the --config-file
// value it was spawned with): what must not reach the browser.
const PARTNER_PINNED_WARNING =
  "Pinned the partner's signing certificate on this first contact: " +
  `fingerprint ${ADOPTED_FINGERPRINT}, recorded as ` +
  `signing.partner_fingerprint in ${STUB_CONFIG_FILE_TOKEN}.`;

/** The stub environment of a run that adopts a pin and reports it in the CLI's
 * own order: the value is written into the configuration before the warning
 * naming it is emitted, so a relay reading the value back finds it on file.
 * `extra` is added to the warning. */
function pinAdoptingChildEnv(
  extra: Record<string, unknown> = {},
): Record<string, string> {
  return {
    STUB_EXIT_CODE: "0",
    STUB_PARTNER_PIN: ADOPTED_FINGERPRINT,
    STUB_FD3_EVENTS: JSON.stringify([
      {
        v: 1,
        type: "warning",
        source: "partnerCertificatePinned",
        message: PARTNER_PINNED_WARNING,
        ...extra,
      },
      { v: 1, type: "result", resultWritten: true },
    ]),
  };
}

describe("a pinned certificate whose ML-DSA-87 self-signature was not checked", () => {
  const QUALIFIER =
    " This run checked the pinned certificate's ECDSA signature only, since " +
    "it cannot verify ML-DSA-87. To check its ML-DSA-87 signature, open " +
    "this run's receipt on the Verify an exchange " +
    "record page of the Alcove web app in Chromium, or run 'alcove " +
    "record verify' on it from the standard Alcove image, not the -fips " +
    "one. If this run writes no receipt, check the first receipt from this " +
    "partner that way before you rely on them.";

  test("the qualifier names only the receipt check, for a run with a receipt and one without", () => {
    expect(QUALIFIER).not.toContain("run an exchange");
    expect(QUALIFIER).toContain("open this run's receipt");
    expect(QUALIFIER).toContain(
      "If this run writes no receipt, check the first receipt",
    );
  });

  test("the notice ends on the qualifier only where the event states it", () => {
    const plain = partnerCertificatePinnedNotice(ADOPTED_FINGERPRINT);
    expect(partnerCertificatePinnedNotice(ADOPTED_FINGERPRINT, true)).toBe(
      plain + QUALIFIER,
    );
    expect(plain).not.toContain("ML-DSA-87");
  });

  test("the relayed notice keeps the field and states the qualifier", async () => {
    const { record } = await runCertificateJob(
      "pin-ml-dsa-not-checked",
      pinAdoptingChildEnv({ mlDsa87SelfSignature: "notChecked" }),
    );
    const notice = soleWarning(record);
    expect(notice.mlDsa87SelfSignature).toBe("notChecked");
    expect(notice.message).toBe(
      partnerCertificatePinnedNotice(ADOPTED_FINGERPRINT, true),
    );
  });

  test("a value the CLI does not emit is dropped, and the notice states no qualifier", async () => {
    const { record } = await runCertificateJob(
      "pin-ml-dsa-other",
      pinAdoptingChildEnv({ mlDsa87SelfSignature: "checked" }),
    );
    const notice = soleWarning(record);
    expect(notice).not.toHaveProperty("mlDsa87SelfSignature");
    expect(notice.message).toBe(
      partnerCertificatePinnedNotice(ADOPTED_FINGERPRINT),
    );
  });
});

describe("the relayed notice states no container path", () => {
  test("the CLI's wording is replaced by the console's, holding the pin", async () => {
    const { dataRoot, record } = await runCertificateJob(
      "pin-relay",
      pinAdoptingChildEnv(),
    );
    const notice = soleWarning(record);
    // The source is relayed unchanged, so a supervisor still switches on it.
    expect(notice.source).toBe("partnerCertificatePinned");
    expect(notice.message).toContain(ADOPTED_FINGERPRINT);
    expect(notice.message).not.toContain(dataRoot);
    // The working folder's file is named by its name alone, never a path.
    expect(notice.message).not.toContain(`/${JOB_FILE_NAMES.config}`);
    expect(notice.message).toBe(
      partnerCertificatePinnedNotice(ADOPTED_FINGERPRINT),
    );
  });

  test("the parts the CLI marked its path in do not cross either", async () => {
    const before = `Pinned ${ADOPTED_FINGERPRINT} in `;
    const { dataRoot, record } = await runCertificateJob(
      "pin-spans",
      pinAdoptingChildEnv({
        unescapedMessage: `${before}${STUB_CONFIG_FILE_AS_TYPED_TOKEN}`,
        unescapedMessageSpans: [
          { text: before, operatorSupplied: false },
          { text: STUB_CONFIG_FILE_AS_TYPED_TOKEN, operatorSupplied: true },
        ],
      }),
    );
    const notice = soleWarning(record);
    expect(notice.message).toBe(
      partnerCertificatePinnedNotice(ADOPTED_FINGERPRINT),
    );
    expect(notice).not.toHaveProperty(WARNING_MESSAGE_SPANS_FIELD);
    expectNothingCrossed(record, dataRoot);
  });

  test("a run that signs nothing relays the CLI's warning as written", async () => {
    // Only a signing run pins a certificate, so console copy stating this run
    // adopted a pin is composed only where this server launched one that could:
    // the same gate the failure rebuild holds. A `partnerCertificatePinned`
    // warning on an unsigned run is a claim about the child's run this server
    // did not ask for, and it reaches the operator in the child's own words.
    const { dataRoot, record } = await runJob(
      "pin-unsigned",
      pinAdoptingChildEnv(),
      undefined,
    );
    const notice = soleWarning(record);
    expect(notice.source).toBe("partnerCertificatePinned");
    expect(notice.message).toBe(
      PARTNER_PINNED_WARNING.replace(
        STUB_CONFIG_FILE_TOKEN,
        path.join(dataRoot, JOB_FILE_NAMES.config),
      ),
    );
  });
});

// The CLI's two first-contact refusals as it writes them: each names the
// configuration file the pin goes into (the token the stub replaces with the
// --config-file value it was spawned with) and offers an edit of that file or a
// writable mount of it, neither of which a console operator can act on. Both
// reach the console as the run's terminal `config` event: the adoption write
// fails inside the protocol run, and the check before connecting fails at the
// command's exit boundary, with the event stream already open.
const PRE_CONNECTION_REFUSAL =
  "this exchange signs receipts (signing.mode: certificate) and pins no " +
  "partner fingerprint, so its first authenticated contact records the " +
  `certificate the partner presents into ${STUB_CONFIG_FILE_TOKEN} -- and ` +
  "that file cannot be replaced: recording the pin writes a new file in the " +
  "directory holding it and renames that over the old one, which needs the " +
  "directory writable by the user this run is. The run stopped before " +
  "connecting. Either mount the configuration writable for the run that " +
  "records the pin, or set signing.partner_fingerprint in that file by hand.";

const ADOPTION_WRITE_FAILURE =
  "the partner's signing certificate was pinned on this first contact, but " +
  `the fingerprint could not be recorded in ${STUB_CONFIG_FILE_TOKEN} ` +
  "(EROFS: read-only file system), so the run stops here. The partner's " +
  `fingerprint is ${ADOPTED_FINGERPRINT}; before the next run, either mount ` +
  "the configuration writable for the run that records the pin, or set " +
  "signing.partner_fingerprint in that file by hand.";

/** One certificate-mode job whose child emits `message` as its terminal
 * failure, with `fields` beside it, run to that terminal: the data root it ran under, the buffered
 * record, and the single failure among its events. */
async function runWithTerminalFailure(
  label: string,
  message: string,
  fields: Partial<RelayEvent> = {},
): Promise<{ dataRoot: string; record: JobRecord; failure: RelayEvent }> {
  const { dataRoot, record } = await runCertificateJob(label, {
    STUB_EXIT_CODE: "64",
    STUB_FD3_EVENTS: JSON.stringify([
      { v: 1, type: "error", category: "config", message, ...fields },
    ]),
  });
  return { dataRoot, record, failure: soleFailure(record) };
}

describe("the relayed first-contact failure states no container path", () => {
  test("the adoption write's own failure is rebuilt", async () => {
    const { dataRoot, record, failure } = await runWithTerminalFailure(
      "pin-adoption",
      ADOPTION_WRITE_FAILURE,
    );
    // Both fields, since the seat renders the chain where it holds text and the
    // flat field otherwise.
    expect(failure.message).toBe(PARTNER_PIN_UNRECORDABLE_FAILURE);
    expect(failure[ERROR_MESSAGE_CHAIN_FIELD]).toEqual([
      PARTNER_PIN_UNRECORDABLE_FAILURE,
    ]);
    // The category is relayed unchanged, so the seat routes the failure as it
    // did before the message was rebuilt.
    expect(failure.category).toBe("config");
    expectNothingCrossed(record, dataRoot);
    for (const text of relayedStrings(record))
      expect(text).not.toContain(JOB_FILE_NAMES.config);
  });

  test.each([
    ["a character outside printable ASCII", "pin-escaped-ü"],
    ["a backslash", "pin-escaped-back\\slash"],
  ])("a data root holding %s is still recognized", async (_shape, label) => {
    // TWO display escapes stand between the path and the relay's search, not
    // one: the CLI escapes its whole terminal message where it builds the
    // event, and the relay escapes every string field it validates again. The
    // second pass doubles the first pass's backslashes, so a needle escaped
    // once does not occur in what arrives and the CLI's message -- with the
    // container path on it -- would cross unrecognized.
    const { dataRoot, record, failure } = await runWithTerminalFailure(
      label,
      ADOPTION_WRITE_FAILURE,
    );
    expect(sanitizeForDisplay(dataRoot, { maxLength: Infinity })).not.toBe(
      dataRoot,
    );
    expect(failure.message).toBe(PARTNER_PIN_UNRECORDABLE_FAILURE);
    expect(failure[ERROR_MESSAGE_CHAIN_FIELD]).toEqual([
      PARTNER_PIN_UNRECORDABLE_FAILURE,
    ]);
    expectNothingCrossed(record, dataRoot);
  });

  test("a data root the CLI's message spells as typed is still recognized", async () => {
    const { dataRoot, record, failure } = await runWithTerminalFailure(
      "pin-typed-back\\slash",
      ADOPTION_WRITE_FAILURE.replaceAll(
        STUB_CONFIG_FILE_TOKEN,
        STUB_CONFIG_FILE_AS_TYPED_TOKEN,
      ),
    );
    expect(failure.message).toBe(PARTNER_PIN_UNRECORDABLE_FAILURE);
    expectNothingCrossed(record, dataRoot);
  });

  test("a data root the CLI marks as typed in its next step is still recognized", async () => {
    const report = "the fingerprint could not be recorded";
    const parts = [
      { text: "Make ", operatorSupplied: false },
      { text: STUB_CONFIG_FILE_AS_TYPED_TOKEN, operatorSupplied: true },
      { text: " writable.", operatorSupplied: false },
    ];
    const nextStep = parts.map(({ text }) => text).join("");
    const { dataRoot, record, failure } = await runWithTerminalFailure(
      "pin-step-back\\slash",
      `${report}\n${nextStep}`,
      { nextStep, nextStepSpans: parts },
    );
    expect(failure.message).toBe(PARTNER_PIN_UNRECORDABLE_FAILURE);
    expect(failure).not.toHaveProperty(ERROR_NEXT_STEP_FIELD);
    expect(failure).not.toHaveProperty(ERROR_NEXT_STEP_SPANS_FIELD);
    expectNothingCrossed(record, dataRoot);
  });

  test("the refusal raised before connecting is rebuilt", async () => {
    // This check runs before the protocol does
    // (assertPartnerFingerprintRecordable, apps/cli/src/commands/exchange.ts),
    // after the CLI has opened its event stream, so it arrives as the same
    // terminal `config` event the adoption write's failure does.
    const { dataRoot, record, failure } = await runWithTerminalFailure(
      "pin-preflight",
      PRE_CONNECTION_REFUSAL,
    );
    expect(failure.message).toBe(PARTNER_PIN_UNRECORDABLE_FAILURE);
    expect(failure[ERROR_MESSAGE_CHAIN_FIELD]).toEqual([
      PARTNER_PIN_UNRECORDABLE_FAILURE,
    ]);
    expect(failure.category).toBe("config");
    expectNothingCrossed(record, dataRoot);
  });

  test("a failure naming no console path is relayed as the CLI wrote it", async () => {
    // The rebuild is keyed on the configuration path the message states, so a
    // config failure about anything else reaches the operator in the CLI's own
    // words.
    const message =
      "the linkage terms name a key no column supplies, so the run stopped " +
      "before connecting.";
    const { failure } = await runWithTerminalFailure("pin-unrelated", message);
    expect(failure.message).toBe(message);
  });

  test("the console's own copy names no file and states the action", () => {
    expect(PARTNER_PIN_UNRECORDABLE_FAILURE).not.toContain(
      JOB_FILE_NAMES.config,
    );
    expect(PARTNER_PIN_UNRECORDABLE_FAILURE).not.toContain(
      "signing.partner_fingerprint",
    );
    // No screen holds a field for a partner pin, so the copy asks no one for
    // a fingerprint; a new invitation stating one is the acceptor's other way.
    expect(PARTNER_PIN_UNRECORDABLE_FAILURE).not.toMatch(
      /ask your partner for their fingerprint|Your partner's fingerprint/i,
    );
    expect(PARTNER_PIN_UNRECORDABLE_FAILURE).toMatch(
      /Check that your working folder is writable, then run the exchange again/,
    );
    expect(PARTNER_PIN_UNRECORDABLE_FAILURE).toMatch(
      /a new one from your partner also works/,
    );
    expect(PARTNER_PIN_UNRECORDABLE_FAILURE).not.toMatch(
      /alcove ((identity|signing) )?fingerprint/,
    );
    // The run stopped at or before the terms exchange, so no row of the
    // operator's file moved (packages/core/src/exchange/signingChecks.ts, the
    // terms-time pin resolution).
    expect(PARTNER_PIN_UNRECORDABLE_FAILURE).toMatch(/sent none of your data/);
  });
});
