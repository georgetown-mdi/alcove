import crypto from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Arguments } from "yargs";
import YAML from "yaml";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { serializeKeyFile } from "@alcove/session/keyFile";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import {
  decodeTermsUpdate,
  encodeTermsUpdate,
  termsUpdateFor,
} from "@alcove/exchange-file/termsUpdate";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import {
  TERMS_UPDATE_FILE_NAME_PATTERN,
  TERMS_UPDATE_OUTPUT_VERSION,
} from "@alcove/cli-contract";
import { PEM_MAPPING_KEY } from "@alcove/untrusted-text/testing/pemMappingKey";

vi.mock("../../../src/util/prompt", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/util/prompt")
  >("../../../src/util/prompt");
  return { ...actual, promptConfirmOrClosed: vi.fn() };
});

import { handler as applyHandler } from "../../../src/commands/apply";
import { unusedAuthentication } from "../../../src/config/unusedSettings";
import { handler as updateHandler } from "../../../src/commands/update";
import { saveConfig } from "../../../src/config";
import { saveKeyFile } from "../../../src/keyFile";
import { termsUpdateInvalidTerm } from "../../../src/config/termsUpdate";
import { termsProposalPath } from "../../../src/termsChange";
import { promptConfirmOrClosed } from "../../../src/util/prompt";
import { captureProcessExit } from "../../exitCapture";
import { fakeVault, type FakeVault } from "../../fakeVault";
import { captureStdio } from "../../loggingTestSupport";
import { setStdoutTerminal } from "../../stdoutTerminal";
import { pathAsShellWord } from "../../platformPaths";

const promptConfirmMock = vi.mocked(promptConfirmOrClosed);

const LINKAGE_COLUMNS = ["first_name", "last_name", "dob", "ssn"];

interface Party {
  config: string;
  key: string;
}

interface Partnership {
  dir: string;
  a: Party;
  b: Party;
  secret: string;
  aTerms: LinkageTerms;
}

let partnership: Partnership;

/** The linkage columns, plus each of `sent` declared as sent to the partner. */
function metadataWith(...sent: string[]): Metadata {
  return [
    ...inferMetadata(LINKAGE_COLUMNS, []),
    ...sent.map((name) => ({
      name,
      type: "other" as const,
      role: "payload" as const,
      isPayload: true,
    })),
  ];
}

/**
 * An established partnership: Agency A's metadata discloses `notes` and its
 * terms leave `payload.send` unset, Agency B's `payload.receive` lists the
 * `notes` it receives and its metadata discloses `program`, and both key files
 * hold one secret.
 */
function establishPartnership(): Partnership {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-terms-update-"));
  const a = { config: path.join(dir, "a.yaml"), key: path.join(dir, "a.key") };
  const b = { config: path.join(dir, "b.yaml"), key: path.join(dir, "b.key") };
  const aTerms = getDefaultLinkageTerms(
    "Agency A",
    inferMetadata(LINKAGE_COLUMNS, []),
  );
  saveConfig(a.config, {
    connection: { channel: "filedrop", path: "/mnt/a" },
    linkageTerms: aTerms,
    metadata: metadataWith("notes"),
  });
  const bTerms = deriveAcceptedLinkageTerms(
    { ...aTerms, payload: { send: [{ name: "notes" }] } },
    "Agency B",
  );
  saveConfig(b.config, {
    connection: { channel: "filedrop", path: "/mnt/b" },
    linkageTerms: bTerms,
    metadata: metadataWith("program"),
    expectedPartnerDeduplicate: false,
  });
  const secret = generateSharedSecret();
  saveKeyFile(a.key, { sharedSecret: secret });
  saveKeyFile(b.key, { sharedSecret: secret });
  return { dir, a, b, secret, aTerms };
}

/** Agency A's edit: one linkage key fewer, and `county` disclosed too. */
function editAgencyA(): LinkageTerms {
  const edited: LinkageTerms = {
    ...partnership.aTerms,
    linkageKeys: partnership.aTerms.linkageKeys.slice(1),
  };
  saveConfig(partnership.a.config, {
    ...readSpec(partnership.a.config),
    linkageTerms: edited,
    metadata: metadataWith("notes", "county"),
  });
  return edited;
}

function readSpec(configPath: string): ExchangeSpec {
  return parseExchangeSpec(YAML.parse(fs.readFileSync(configPath, "utf8")));
}

function argv(
  command: string,
  party: Party,
  extra: Record<string, unknown> = {},
): Arguments {
  return {
    _: ["terms", command],
    $0: "alcove",
    "config-file": party.config,
    "key-file": party.key,
    "log-level": "info",
    ...extra,
  } as unknown as Arguments;
}

/** Run `alcove terms update` for Agency A, returning the printed update,
 *  each line it printed, and what the run wrote to stderr. */
async function runUpdateWithStderr(
  extra: Record<string, unknown> = {},
): Promise<{
  printed: string;
  printedLines: string[];
  stderr: string;
}> {
  const printedLines: string[] = [];
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      printedLines.push(args.map(String).join(" "));
    });
  const stdio = captureStdio();
  try {
    await updateHandler(argv("update", partnership.a, extra));
  } finally {
    stdio.restore();
    logSpy.mockRestore();
  }
  const printed = printedLines.join("\n").trim();
  expect(printed).not.toBe("");
  expect(stdio.stdoutWrites).toEqual([]);
  return { printed, printedLines, stderr: stdio.stderrWrites.join("") };
}

/** Run `alcove terms update` for Agency A, returning the printed update. */
async function runUpdate(): Promise<string> {
  return (await runUpdateWithStderr()).printed;
}

/** The distinctive clause of the warning `alcove terms update` logs when it
 *  replaces a present payload.send. */
const REPLACED_SEND_CLAUSE = "named other columns than its metadata sends";

/** The line `alcove terms update` logs when it writes a payload.send the
 *  configuration left unset. */
function unsetSendWrittenLine(configPath: string): string {
  return (
    `linkage_terms.payload.send in ${configPath} was not set, so it was ` +
    "written with the columns your metadata discloses."
  );
}

/** Agency A's configuration with `payload.send` naming `send`, and its
 *  metadata disclosing `notes`. */
function stateAgencyASend(...send: string[]): void {
  saveConfig(partnership.a.config, {
    ...readSpec(partnership.a.config),
    linkageTerms: {
      ...partnership.aTerms,
      payload: { send: send.map((name) => ({ name })) },
    },
  });
}

/** Run `alcove terms apply` for Agency B; returns stderr and the exit code. */
/** The JSON body of an encoded terms update. */
function updateBody(encoded: string): Record<string, unknown> {
  const [body] = encoded.split(".") as [string];
  return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;
}

/** `content` as a terms update authenticated under `secret`, by the MAC
 * derivation docs/spec/EXCHANGE_FILE.md states (HKDF-SHA-256, zero salt). */
function authenticatedUpdate(content: object, secret: string): string {
  const bytes = Buffer.from(JSON.stringify(content), "utf8");
  const macKey = Buffer.from(
    crypto.hkdfSync(
      "sha256",
      Buffer.from(secret, "base64url"),
      Buffer.alloc(0),
      "alcove-terms-update-v2:mac",
      32,
    ),
  );
  const mac = crypto.createHmac("sha256", macKey).update(bytes).digest();
  return `${bytes.toString("base64url")}.${mac.toString("base64url")}`;
}

async function runApply(
  update: string,
  party: Party = partnership.b,
  extra: Record<string, unknown> = {},
): Promise<{ stderr: string; exit: string | undefined }> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit: string | undefined;
  try {
    await applyHandler(argv("apply", party, { args: [update], ...extra }));
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return { stderr: stdio.stderrWrites.join(""), exit };
}

let stdinIsTTY: PropertyDescriptor | undefined;

beforeEach(() => {
  partnership = establishPartnership();
  promptConfirmMock.mockReset();
  // apply asks only at a terminal; a test of the unattended refusal sets it
  // back to undefined.
  stdinIsTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", {
    value: true,
    configurable: true,
  });
});

afterEach(() => {
  fs.rmSync(partnership.dir, { recursive: true, force: true });
  vi.restoreAllMocks();
  if (stdinIsTTY !== undefined)
    Object.defineProperty(process.stdin, "isTTY", stdinIsTTY);
  else delete (process.stdin as { isTTY?: boolean }).isTTY;
});

const ALSO_RECEIVES_COUNTY =
  "    With these terms, you also receive these columns from your partner: " +
  '"county".';

/** The lines `alcove terms apply` shows the update's changes on, between its
 * heading and the terms. */
function changesShown(stderr: string): string[] {
  const lines = stderr.split("\n");
  const heading = lines.findIndex((line) =>
    line.includes("Changes this update makes to "),
  );
  expect(heading).not.toBe(-1);
  const after = lines.slice(heading + 1);
  return after.slice(
    0,
    after.findIndex((line) => !line.startsWith("  ")),
  );
}

function stdinIsNotATerminal(): void {
  Object.defineProperty(process.stdin, "isTTY", {
    value: undefined,
    configurable: true,
  });
}

describe("alcove terms update", () => {
  test("prints the edited terms and disclosed columns, authenticated under the key file's secret", async () => {
    const edited = editAgencyA();
    const keyBefore = fs.readFileSync(partnership.a.key, "utf8");
    const printed = await runUpdate();

    const update = await decodeTermsUpdate(printed, partnership.secret);
    expect(update.linkageTerms).toEqual({
      ...edited,
      payload: { send: [{ name: "notes" }, { name: "county" }] },
    });
    expect(printed).not.toContain(partnership.secret);
    expect(fs.readFileSync(partnership.a.key, "utf8")).toBe(keyBefore);
  });

  test("holds nothing of allowed_blank_columns, which the configuration keeps", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      allowedBlankColumns: ["Column Only Here"],
    });
    const body = JSON.stringify(updateBody(await runUpdate()));

    expect(body).toContain("linkageKeys");
    expect(body).not.toMatch(/allowed_?blank/i);
    expect(body).not.toContain("Column Only Here");
    expect(readSpec(partnership.a.config).allowedBlankColumns).toEqual([
      "Column Only Here",
    ]);
  });

  test("prints the update the library's shared composition encodes for the configuration", async () => {
    editAgencyA();
    const spec = readSpec(partnership.a.config);
    const printed = await runUpdate();

    expect(printed).toBe(
      await encodeTermsUpdate(
        termsUpdateFor(spec.linkageTerms, spec.metadata),
        partnership.secret,
      ),
    );
  });

  test("writes the stated payload.send into a configuration that leaves it unset, keeping comments", async () => {
    fs.writeFileSync(
      partnership.a.config,
      "# operator-authored note\n" +
        fs.readFileSync(partnership.a.config, "utf8"),
    );
    const { printed, stderr } = await runUpdateWithStderr();

    const update = await decodeTermsUpdate(printed, partnership.secret);
    expect(update.linkageTerms.payload?.send).toEqual([{ name: "notes" }]);
    const raw = fs.readFileSync(partnership.a.config, "utf8");
    expect(raw).toContain("# operator-authored note");
    // Filling an unset payload.send replaces nothing the operator wrote.
    expect(stderr).not.toContain(REPLACED_SEND_CLAUSE);
    expect(
      stderr.split(unsetSendWrittenLine(partnership.a.config)),
    ).toHaveLength(2);
    expect(readSpec(partnership.a.config).linkageTerms).toEqual(
      update.linkageTerms,
    );
  });

  test("leaves a configuration already stating the send set byte-identical", async () => {
    stateAgencyASend("notes");
    const before = fs.readFileSync(partnership.a.config, "utf8");
    const { printed, stderr } = await runUpdateWithStderr();

    const update = await decodeTermsUpdate(printed, partnership.secret);
    expect(update.linkageTerms.payload?.send).toEqual([{ name: "notes" }]);
    expect(fs.readFileSync(partnership.a.config, "utf8")).toBe(before);
    expect(stderr).not.toContain("payload.send");
  });

  test.each([
    ["leaves payload.send unset", () => undefined],
    [
      "states payload.send naming other columns",
      () => stateAgencyASend("county"),
    ],
    [
      "states the payload.send its metadata sends",
      () => stateAgencyASend("notes"),
    ],
  ])(
    "prints the update alone on stdout where the configuration %s",
    async (_label, arrange) => {
      arrange();
      const spec = readSpec(partnership.a.config);
      const expected = await encodeTermsUpdate(
        termsUpdateFor(spec.linkageTerms, spec.metadata),
        partnership.secret,
      );
      const { printedLines } = await runUpdateWithStderr();

      expect(printedLines).toEqual([expected]);
    },
  );

  test("an anchored payload.send is refused, saying the update writes it, and nothing is printed", async () => {
    const anchored = fs
      .readFileSync(partnership.a.config, "utf8")
      .replace(/^linkage_terms:/m, "linkage_terms: &terms");
    fs.writeFileSync(partnership.a.config, anchored);
    const exitSpy = captureProcessExit();
    const printed: unknown[] = [];
    const logSpy = vi
      .spyOn(console, "log")
      .mockImplementation((...args: unknown[]) => {
        printed.push(...args);
      });
    const stdio = captureStdio();
    try {
      await expect(
        updateHandler(argv("update", partnership.a)),
      ).rejects.toThrow("exit:64");
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
      logSpy.mockRestore();
    }
    expect(printed).toEqual([]);
    expect(stdio.stderrWrites.join("").replace(/\s+/g, " ")).toMatch(
      /uses a YAML anchor, alias, or merge key for linkage_terms\.payload\.send at line \d+, so the terms update, which writes the columns your metadata discloses there, was not made\. Remove the anchor, alias, or merge key on that line/,
    );
    expect(fs.readFileSync(partnership.a.config, "utf8")).toBe(anchored);
  });

  test("states no send set and leaves the configuration unchanged without a metadata block", async () => {
    const { metadata: _metadata, ...withoutMetadata } = readSpec(
      partnership.a.config,
    );
    saveConfig(partnership.a.config, withoutMetadata);
    const before = fs.readFileSync(partnership.a.config, "utf8");
    const printed = await runUpdate();

    const update = await decodeTermsUpdate(printed, partnership.secret);
    expect(update.linkageTerms.payload?.send).toBeUndefined();
    expect(fs.readFileSync(partnership.a.config, "utf8")).toBe(before);
  });

  test("states the metadata's columns over a payload.send naming others, rewrites it, and warns", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      linkageTerms: {
        ...partnership.aTerms,
        payload: { send: [{ name: "notes" }] },
      },
      metadata: metadataWith("notes", "county"),
    });
    const { printed, stderr } = await runUpdateWithStderr();

    const update = await decodeTermsUpdate(printed, partnership.secret);
    const stated = [{ name: "notes" }, { name: "county" }];
    expect(update.linkageTerms.payload?.send).toEqual(stated);
    expect(readSpec(partnership.a.config).linkageTerms.payload?.send).toEqual(
      stated,
    );
    expect(stderr).toContain(
      `linkage_terms.payload.send in ${partnership.a.config} ${REPLACED_SEND_CLAUSE}`,
    );
    expect(stderr).toContain("change is_payload or role");
    expect(stderr).toContain("generate the terms update again");
    expect(stderr.split(REPLACED_SEND_CLAUSE)).toHaveLength(2);
    expect(stderr).not.toContain(unsetSendWrittenLine(partnership.a.config));
  });

  test("refuses without a key file, printing nothing", async () => {
    fs.rmSync(partnership.a.key);
    const exitSpy = captureProcessExit();
    const printed: unknown[] = [];
    const logSpy = vi
      .spyOn(console, "log")
      .mockImplementation((...args: unknown[]) => {
        printed.push(...args);
      });
    const stdio = captureStdio();
    try {
      await expect(
        updateHandler(argv("update", partnership.a)),
      ).rejects.toThrow("exit:64");
    } finally {
      stdio.restore();
      exitSpy.mockRestore();
      logSpy.mockRestore();
    }
    expect(printed).toEqual([]);
    expect(stdio.stderrWrites.join("")).toContain("no key file at");
    expect(savedUpdateFiles()).toEqual([]);
  });

  test("logs the payload.send it wrote into an unset field as a warning", async () => {
    const { stderr } = await runUpdateWithStderr({ "log-level": "warn" });

    const line = unsetSendWrittenLine(partnership.a.config);
    expect(stderr).toContain(line);
    expect(
      stderr.split("\n").find((written) => written.includes(line)),
    ).toContain("[WARN]");
    expect(stderr).not.toContain("Send this terms update");
  });
});

/** The names of the terms update files in the partnership's folder. */
function savedUpdateFiles(): string[] {
  return fs
    .readdirSync(partnership.dir)
    .filter((name) => name.startsWith("terms-update-"));
}

describe("alcove terms update at a terminal", () => {
  let restoreStdout: () => void;

  beforeEach(() => {
    restoreStdout = setStdoutTerminal(true);
  });

  afterEach(() => {
    restoreStdout();
  });

  test("prints the name of the file it saved, not the update", async () => {
    const { printedLines, stderr } = await runUpdateWithStderr();

    const [name] = savedUpdateFiles();
    const saved = path.join(partnership.dir, name!);
    expect(printedLines).toEqual([`Terms update saved to ${saved}`]);
    const update = fs.readFileSync(saved, "utf8").trimEnd();
    await decodeTermsUpdate(update, partnership.secret);
    expect(stderr).not.toContain(update);
    const oneLine = stderr.replace(/\s+/g, " ");
    expect(oneLine).toContain(
      "Send this file to your partner unchanged. It holds your linkage " +
        "terms and the names of the columns you disclose, and no secret.",
    );
    expect(oneLine).toContain(
      "in the web app by opening the file on their exchange's page",
    );
    expect(stderr).toContain(`\n  alcove terms apply "@${name}"\n`);
    expect(oneLine).not.toContain("printed on stdout");
  });

  test("prints the update where it was not saved", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      await runUpdate();
      const { printed, stderr } = await runUpdateWithStderr();
      await decodeTermsUpdate(printed, partnership.secret);
      expect(stderr).toContain("The terms update was not saved to a file");
    } finally {
      vi.useRealTimers();
    }
  });

  test("with --json, prints the line a program reads", async () => {
    const { printedLines } = await runUpdateWithStderr({ json: true });

    expect(printedLines).toHaveLength(1);
    expect(JSON.parse(printedLines[0]!)).toMatchObject({
      version: TERMS_UPDATE_OUTPUT_VERSION,
      updateFile: savedUpdateFiles()[0],
    });
  });
});

describe("the file alcove terms update saves the update to", () => {
  const MADE_AT = new Date("2026-12-10T09:05:03.250Z");
  const SAVED_NAME = "terms-update-20261210T090503Z.txt";

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(MADE_AT);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("is a new owner-only file beside the configuration, named for the UTC second, holding the printed update", async () => {
    editAgencyA();
    const { printed, stderr } = await runUpdateWithStderr();

    expect(savedUpdateFiles()).toEqual([SAVED_NAME]);
    const saved = path.join(partnership.dir, SAVED_NAME);
    expect(fs.readFileSync(saved, "utf8")).toBe(`${printed}\n`);
    if (process.platform !== "win32")
      expect(fs.statSync(saved).mode & 0o777).toBe(0o600);
    const oneLine = stderr.replace(/\s+/g, " ");
    expect(oneLine).toContain(`The update was saved to ${saved}.`);
    expect(oneLine).toContain(
      "or on the command line. They run the command for their version of " +
        "Alcove:",
    );
    expect(stderr.split("\n")).toEqual(
      expect.arrayContaining([
        `  alcove terms apply "@${SAVED_NAME}"`,
        `  alcove apply "@${SAVED_NAME}"         (Alcove 0.9.0-beta.1)`,
      ]),
    );
    expect(oneLine).toContain("in the console by choosing the file");
    expect(oneLine).toContain("in the web app by pasting the update");
  });

  test("applies on the partner's side with alcove terms apply @<file>", async () => {
    editAgencyA();
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("yes");

    const { exit } = await runApply(
      `@${path.join(partnership.dir, SAVED_NAME)}`,
    );

    expect(exit).toBeUndefined();
    const stated = await decodeTermsUpdate(update, partnership.secret);
    expect(readSpec(partnership.b.config).linkageTerms).toEqual(
      deriveAcceptedLinkageTerms(stated.linkageTerms, "Agency B", false),
    );
  });

  test("a second update in the same second overwrites nothing: it is printed, with a warning that names the file", async () => {
    const first = await runUpdate();
    editAgencyA();
    const { printed, stderr } = await runUpdateWithStderr({
      "log-level": "warn",
    });

    expect(printed).not.toBe(first);
    expect(savedUpdateFiles()).toEqual([SAVED_NAME]);
    expect(
      fs.readFileSync(path.join(partnership.dir, SAVED_NAME), "utf8"),
    ).toBe(`${first}\n`);
    const oneLine = stderr.replace(/\s+/g, " ");
    expect(oneLine).toContain("[WARN]");
    expect(oneLine).toContain("The terms update was not saved to a file");
    expect(oneLine).toContain(SAVED_NAME);
    expect(oneLine).toContain("it already exists");
    expect(oneLine).toContain("Send your partner the update text instead.");
  });

  test.skipIf(process.platform === "win32")(
    "a symbolic link at the name is left alone, and nothing is written through it",
    async () => {
      const outside = path.join(partnership.dir, "outside.txt");
      fs.writeFileSync(outside, "untouched");
      fs.symlinkSync(outside, path.join(partnership.dir, SAVED_NAME));
      const { printed } = await runUpdateWithStderr();

      expect(printed).not.toBe("");
      expect(fs.readFileSync(outside, "utf8")).toBe("untouched");
      expect(
        fs.lstatSync(path.join(partnership.dir, SAVED_NAME)).isSymbolicLink(),
      ).toBe(true);
    },
  );

  test("with --json, prints one line holding the update and the saved file's name", async () => {
    const { printedLines } = await runUpdateWithStderr({ json: true });

    expect(printedLines).toHaveLength(1);
    const output = JSON.parse(printedLines[0]!) as Record<string, unknown>;
    const spec = readSpec(partnership.a.config);
    expect(output).toEqual({
      version: TERMS_UPDATE_OUTPUT_VERSION,
      update: await encodeTermsUpdate(
        termsUpdateFor(spec.linkageTerms, spec.metadata),
        partnership.secret,
      ),
      updateFile: SAVED_NAME,
    });
    expect(SAVED_NAME).toMatch(TERMS_UPDATE_FILE_NAME_PATTERN);
  });

  test("with --json, leaves the file's name out where the update was not saved", async () => {
    await runUpdate();
    const { printedLines } = await runUpdateWithStderr({ json: true });

    const output = JSON.parse(printedLines[0]!) as Record<string, unknown>;
    expect(output.version).toBe(TERMS_UPDATE_OUTPUT_VERSION);
    expect(typeof output.update).toBe("string");
    expect(output).not.toHaveProperty("updateFile");
  });
});

describe("alcove terms apply", () => {
  test("rewrites the linkage terms and refreshes the record in one write", async () => {
    const edited = editAgencyA();
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("yes");

    const { exit } = await runApply(update);
    expect(exit).toBeUndefined();
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);

    const stated = await decodeTermsUpdate(update, partnership.secret);
    const after = readSpec(partnership.b.config);
    expect(after.linkageTerms).toEqual(
      deriveAcceptedLinkageTerms(stated.linkageTerms, "Agency B", false),
    );
    expect(after.linkageTerms.payload?.receive).toEqual([
      { name: "notes" },
      { name: "county" },
    ]);
    expect(after.expectedPartnerDeduplicate).toBe(edited.deduplicate);
  });

  test("a malformed shared secret and expiry the file states are warned of as alcove exchange warns, and kept", async () => {
    const edited = editAgencyA();
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("yes");
    const lines =
      "authentication:\n" +
      "  shared_secret: hunter2-not-a-secret # kept by hand\n" +
      "  expires: hunter2-not-a-date\n";
    fs.appendFileSync(partnership.b.config, lines);

    const { exit, stderr } = await runApply(update);
    expect(exit).toBeUndefined();
    const warnings = unusedAuthentication(
      [
        { key: "shared_secret", written: "shared_secret" },
        { key: "expires", written: "expires" },
      ],
      "file",
    );
    for (const { message } of warnings)
      expect(stderr.split(message)).toHaveLength(2);
    expect(stderr).not.toContain("hunter2");
    const after = fs.readFileSync(partnership.b.config, "utf8");
    expect(after).toContain(lines);
    expect(
      (YAML.parse(after) as { linkage_terms: { linkage_keys: unknown[] } })
        .linkage_terms.linkage_keys,
    ).toHaveLength(edited.linkageKeys.length);
  });

  test("records the partner's changed deduplicate and keeps this party's own", async () => {
    const edited: LinkageTerms = { ...partnership.aTerms, deduplicate: true };
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      linkageTerms: edited,
    });
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("yes");

    const { exit, stderr } = await runApply(update);
    expect(exit).toBeUndefined();
    expect(stderr).toContain("    Your partner's duplicate setting changes.");
    const after = readSpec(partnership.b.config);
    expect(after.expectedPartnerDeduplicate).toBe(true);
    expect(after.linkageTerms.deduplicate).toBe(false);
  });

  test("neither rotates the shared secret nor touches the connection block", async () => {
    editAgencyA();
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("yes");
    const keyBefore = fs.readFileSync(partnership.b.key, "utf8");
    const connectionBefore = readSpec(partnership.b.config).connection;

    const { exit } = await runApply(update);
    expect(exit).toBeUndefined();
    expect(fs.readFileSync(partnership.b.key, "utf8")).toBe(keyBefore);
    expect(readSpec(partnership.b.config).connection).toEqual(connectionBefore);
  });

  test("states a disclosed-column change under what is received, apart from the removed key", async () => {
    editAgencyA();
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("no");

    const { stderr } = await runApply(update);
    const lines = stderr.split("\n");
    expect(lines[lines.indexOf("  What you receive:") + 1]).toBe(
      ALSO_RECEIVES_COUNTY,
    );
    expect(lines[lines.indexOf("  Removed:") + 1]).toMatch(
      /^ {4}Linkage key "/,
    );
  });

  test("before the first exchange completes, no column is said to have changed", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      metadata: metadataWith("county"),
    });
    const update = await runUpdate();
    saveKeyFile(partnership.b.key, {
      sharedSecret: partnership.secret,
      invitationVerifier: await deriveHistoryVerifier(partnership.secret),
    });
    promptConfirmMock.mockResolvedValue("no");

    const { stderr } = await runApply(update);
    const lines = stderr.split("\n");
    expect(lines).toContain(ALSO_RECEIVES_COUNTY);
    expect(lines).toContain(
      "    With these terms, you will not receive these columns from your " +
        'partner: "notes".',
    );
    expect(stderr).not.toContain("no longer");
  });

  test("a disclosure-only update states the column and no other term", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      metadata: metadataWith("notes", "county"),
    });
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("no");

    const { stderr } = await runApply(update);
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    expect(changesShown(stderr)).toEqual([
      "  What is matched on: No change",
      "  What you send: No change",
      "  What you receive:",
      ALSO_RECEIVES_COUNTY,
      "  Who gets the results: No change",
    ]);
  });

  test("a description-only update is applied without asking", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      linkageTerms: {
        ...partnership.aTerms,
        payload: {
          send: [{ name: "notes", description: "case notes, reworded" }],
        },
      },
    });
    const update = await runUpdate();

    const { exit, stderr } = await runApply(update);
    expect(exit).toBeUndefined();
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(stderr).toContain("changes no linkage term");
    expect(stderr).not.toContain("Changes this update makes");
    expect(
      readSpec(partnership.b.config).linkageTerms.payload?.receive,
    ).toEqual([{ name: "notes", description: "case notes, reworded" }]);
  });

  test("an update changing a term the comparison shows still names one it does not", async () => {
    // Agency B's empty payload block against an update stating none: no
    // column direction for the comparison to show, beside linkage keys it does.
    const spec = readSpec(partnership.b.config);
    saveConfig(partnership.b.config, {
      ...spec,
      linkageTerms: { ...spec.linkageTerms, payload: {} },
    });
    const { metadata: _metadata, ...withoutMetadata } = readSpec(
      partnership.a.config,
    );
    saveConfig(partnership.a.config, {
      ...withoutMetadata,
      linkageTerms: {
        ...partnership.aTerms,
        linkageKeys: partnership.aTerms.linkageKeys.slice(1),
      },
    });
    const update = await runUpdate();
    expect(
      (await decodeTermsUpdate(update, partnership.secret)).linkageTerms
        .payload,
    ).toBeUndefined();
    promptConfirmMock.mockResolvedValue("no");

    const { stderr } = await runApply(update);
    const lines = stderr.split("\n");
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    expect(lines).toContain("  Removed:");
    expect(lines.slice(lines.indexOf("  Other terms:"))[1]).toBe(
      "    The lists of columns are written differently, with the same columns.",
    );
  });

  test("an update stating no columns the partner receives asks before dropping this party's send", async () => {
    const spec = readSpec(partnership.b.config);
    saveConfig(partnership.b.config, {
      ...spec,
      linkageTerms: {
        ...spec.linkageTerms,
        payload: { ...spec.linkageTerms.payload, send: [{ name: "program" }] },
      },
    });
    const update = await runUpdate();
    expect(
      (await decodeTermsUpdate(update, partnership.secret)).linkageTerms.payload
        ?.receive,
    ).toBeUndefined();
    promptConfirmMock.mockResolvedValue("no");

    const { stderr } = await runApply(update);
    const lines = stderr.split("\n");
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    const sent = lines.indexOf("  What you send:");
    expect(lines.slice(sent + 1, sent + 3)).toEqual([
      "    The new terms do not say which columns your partner expects from you.",
      "    You send these columns, and these terms do not change that: " +
        '"program".',
    ]);
  });

  test("an update filling the columns a configuration lists none of asks", async () => {
    const spec = readSpec(partnership.b.config);
    const { payload: _payload, ...withoutPayload } = spec.linkageTerms;
    saveConfig(partnership.b.config, { ...spec, linkageTerms: withoutPayload });
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("no");

    const { stderr } = await runApply(update);
    const lines = stderr.split("\n");
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    expect(lines).toContain("  What is matched on: No change");
    expect(lines).toContain(
      "    Your partner's terms now say which columns they send you: " +
        '"notes".',
    );
  });

  test("an update leaving the received columns unstated says what the next exchange takes, not columns removed", async () => {
    const { metadata: _metadata, ...withoutMetadata } = readSpec(
      partnership.a.config,
    );
    saveConfig(partnership.a.config, withoutMetadata);
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("no");

    const { stderr } = await runApply(update);
    const lines = stderr.split("\n");
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    expect(stderr).not.toContain("will not receive");
    const received = lines.indexOf("  What you receive:");
    expect(lines.slice(received + 1, received + 3)).toEqual([
      "    Your partner's terms do not say which columns they send you. " +
        'Before: "notes".',
      "    Your next exchange takes whatever columns your partner sends.",
    ]);
  });

  test("an update recording the partner's deduplicate for the first time asks", async () => {
    const { expectedPartnerDeduplicate: _unused, ...unrecorded } = readSpec(
      partnership.b.config,
    );
    saveConfig(partnership.b.config, unrecorded);
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("no");

    const { stderr } = await runApply(update);
    const lines = stderr.split("\n");
    expect(promptConfirmMock).toHaveBeenCalledTimes(1);
    expect(lines).toContain("  What is matched on: No change");
    expect(lines).toContain(
      "    Your partner's duplicate setting is new here: no more than one of " +
        "your partner's records matches one of yours.",
    );
  });

  test("an update recording that the partner's deduplicate is on says so once", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      linkageTerms: { ...partnership.aTerms, deduplicate: true },
    });
    const { expectedPartnerDeduplicate: _unused, ...unrecorded } = readSpec(
      partnership.b.config,
    );
    saveConfig(partnership.b.config, unrecorded);
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("no");

    const { stderr } = await runApply(update);
    expect(
      stderr.split(
        "Your partner's duplicate setting is new here: several of your " +
          "partner's records can match one of yours.",
      ),
    ).toHaveLength(2);
  });

  test("applies terms whose payload.send differs from what this party's metadata transmits", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      linkageTerms: { ...partnership.aTerms, payload: { receive: [] } },
    });
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("yes");

    const { exit } = await runApply(update);
    expect(exit).toBeUndefined();
    const after = readSpec(partnership.b.config);
    expect(after.linkageTerms.payload?.send).toEqual([]);
    expect(after.metadata).toEqual(metadataWith("program"));
  });

  test("declining leaves the configuration byte-identical", async () => {
    editAgencyA();
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("no");
    const before = fs.readFileSync(partnership.b.config, "utf8");

    const { exit, stderr } = await runApply(update);
    expect(exit).toBeUndefined();
    expect(stderr).toContain(
      "update declined; the configuration was not changed",
    );
    expect(fs.readFileSync(partnership.b.config, "utf8")).toBe(before);
  });

  test("with no terminal on stdin, apply is refused before it shows the terms, changing nothing", async () => {
    editAgencyA();
    const update = await runUpdate();
    stdinIsNotATerminal();
    const before = fs.readFileSync(partnership.b.config, "utf8");

    const { exit, stderr } = await runApply(update);
    expect(exit).toBe("exit:64");
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(stderr).toContain("standard input is not a terminal");
    expect(stderr).toContain("with docker, add -it");
    expect(stderr).toContain("--consent-to-terms");
    expect(stderr).not.toContain("update declined");
    expect(stderr).not.toContain("Changes this update makes");
    expect(fs.readFileSync(partnership.b.config, "utf8")).toBe(before);
  });

  test("with no terminal on stdin, a description-only update is still applied", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      linkageTerms: {
        ...partnership.aTerms,
        payload: {
          send: [{ name: "notes", description: "case notes, reworded" }],
        },
      },
    });
    const update = await runUpdate();
    stdinIsNotATerminal();

    const { exit, stderr } = await runApply(update);
    expect(exit).toBeUndefined();
    expect(stderr).toContain("changes no linkage term");
    expect(
      readSpec(partnership.b.config).linkageTerms.payload?.receive,
    ).toEqual([{ name: "notes", description: "case notes, reworded" }]);
  });

  test("stdin closing at the question is refused, not taken as a decline", async () => {
    editAgencyA();
    const update = await runUpdate();
    promptConfirmMock.mockResolvedValue("closed");
    const before = fs.readFileSync(partnership.b.config, "utf8");

    const { exit, stderr } = await runApply(update);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("standard input ended at the question above");
    expect(stderr).toContain("with docker, add -it");
    expect(stderr).not.toContain("update declined");
    expect(fs.readFileSync(partnership.b.config, "utf8")).toBe(before);
  });

  test("--consent-to-terms applies the update without asking, reading no answer", async () => {
    editAgencyA();
    const update = await runUpdate();

    const { exit, stderr } = await runApply(update, partnership.b, {
      "consent-to-terms": true,
    });
    expect(exit).toBeUndefined();
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(stderr).toContain("--consent-to-terms given");
    const stated = await decodeTermsUpdate(update, partnership.secret);
    expect(readSpec(partnership.b.config).linkageTerms).toEqual(
      deriveAcceptedLinkageTerms(stated.linkageTerms, "Agency B", false),
    );
  });

  test("--consent-to-terms still refuses an update made for another partnership", async () => {
    const encoded = await encodeTermsUpdate(
      { linkageTerms: partnership.aTerms },
      generateSharedSecret(),
    );
    const before = fs.readFileSync(partnership.b.config, "utf8");

    const { exit, stderr } = await runApply(encoded, partnership.b, {
      "consent-to-terms": true,
    });
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("refused by the partnership check");
    expect(fs.readFileSync(partnership.b.config, "utf8")).toBe(before);
  });

  test("an update altered after it was made is refused by the MAC check before anything is shown", async () => {
    const encoded = await encodeTermsUpdate(
      { linkageTerms: partnership.aTerms },
      partnership.secret,
    );
    const [body, mac] = encoded.split(".") as [string, string];
    const content = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as { linkageTerms: Record<string, unknown> };
    content.linkageTerms["deduplicate"] = !partnership.aTerms.deduplicate;
    const tampered = `${Buffer.from(JSON.stringify(content)).toString(
      "base64url",
    )}.${mac}`;
    const before = fs.readFileSync(partnership.b.config, "utf8");

    const { exit, stderr } = await runApply(tampered);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("refused by the MAC check");
    expect(stderr).not.toContain("Terms update details");
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(fs.readFileSync(partnership.b.config, "utf8")).toBe(before);
  });

  test.each([
    [
      "a newer format version",
      (content: Record<string, unknown>) => ({ ...content, version: "3" }),
      "This terms update is format version 3, made by a newer version of Alcove",
    ],
    [
      "a member it does not read",
      (content: Record<string, unknown>) => ({
        ...content,
        fromALaterBuild: 1,
      }),
      'This terms update has the field "fromALaterBuild"',
    ],
  ])(
    "an update with %s is refused by the decoder's own message and remedy alone",
    async (_case, edit, refusal) => {
      const content = updateBody(
        await encodeTermsUpdate(
          { linkageTerms: partnership.aTerms },
          partnership.secret,
        ),
      );
      const before = fs.readFileSync(partnership.b.config, "utf8");

      const { exit, stderr } = await runApply(
        authenticatedUpdate(edit(content), partnership.secret),
      );
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(refusal);
      expect(stderr).toContain(
        "Update Alcove, then try the terms update again. Nothing was changed.",
      );
      expect(stderr).not.toContain("could not be read");
      expect(stderr).not.toContain("make the update again");
      expect(stderr).not.toContain("..");
      expect(fs.readFileSync(partnership.b.config, "utf8")).toBe(before);
    },
  );

  test("an update that is not an Alcove terms update keeps the read refusal and its remedy", async () => {
    const { linkageTerms: _terms, ...content } = updateBody(
      await encodeTermsUpdate(
        { linkageTerms: partnership.aTerms },
        partnership.secret,
      ),
    );

    const { exit, stderr } = await runApply(
      authenticatedUpdate(content, partnership.secret),
    );
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "the terms update could not be read: this is not an Alcove terms update",
    );
    expect(stderr).not.toContain("\\x0a");
    expect(stderr.split("\n")).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          "Ask your partner to make the update again and send you its whole " +
            "output.",
        ),
        "They run the command for their version of Alcove:",
        "  alcove terms update",
        "  alcove update         (Alcove 0.9.0-beta.1)",
      ]),
    );
  });

  test("an update made for another partnership is refused by the partnership check", async () => {
    const encoded = await encodeTermsUpdate(
      { linkageTerms: partnership.aTerms },
      generateSharedSecret(),
    );
    const before = fs.readFileSync(partnership.b.config, "utf8");

    const { exit, stderr } = await runApply(encoded);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("refused by the partnership check");
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(fs.readFileSync(partnership.b.config, "utf8")).toBe(before);
  });

  test("a partnership refusal points at the terms proposal an exchange wrote beside the configuration", async () => {
    const stale = await encodeTermsUpdate(
      { linkageTerms: partnership.aTerms },
      generateSharedSecret(),
    );
    const proposal = termsProposalPath(partnership.b.config);
    fs.writeFileSync(
      proposal,
      `${await encodeTermsUpdate(
        { linkageTerms: partnership.aTerms },
        partnership.secret,
      )}\n`,
    );

    const { exit, stderr } = await runApply(stale);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("refused by the partnership check");
    expect(stderr).not.toContain("\\x0a");
    const lines = stderr.split("\n");
    expect(lines).toContain(
      `To fix, apply the terms your last exchange with your partner wrote to ${proposal}:`,
    );
    expect(lines).toContain(
      `  alcove terms apply --config-file=${pathAsShellWord(partnership.b.config)} --key-file=${pathAsShellWord(partnership.b.key)} ${pathAsShellWord(`@${proposal}`)}`,
    );
    expect(lines).toContain(
      "If those are not the terms you expect, ask your partner to make the " +
        "update again from the configuration and key file they use with you.",
    );
    expect(lines).toContain("  alcove update         (Alcove 0.9.0-beta.1)");

    // The proposal itself, applied, takes no such pointer to itself.
    const { exit: proposalExit } = await runApply(
      `@${proposal}`,
      partnership.b,
      {
        "consent-to-terms": true,
      },
    );
    expect(proposalExit).toBeUndefined();
  });

  /** Agency B's files moved into `folder` beneath the partnership's own. */
  function moveAgencyBInto(folder: string): Party {
    const dir = path.join(partnership.dir, folder);
    fs.mkdirSync(dir, { recursive: true });
    const moved = {
      config: path.join(dir, "b.yaml"),
      key: path.join(dir, "b.key"),
    };
    fs.renameSync(partnership.b.config, moved.config);
    fs.renameSync(partnership.b.key, moved.key);
    return moved;
  }

  const PARTNER_COMMAND_LINES = [
    "They run the command for their version of Alcove:",
    "  alcove terms update",
    "  alcove update         (Alcove 0.9.0-beta.1)",
  ];

  // Windows refuses a path over 260 characters unless it is configured not to.
  describe.skipIf(process.platform === "win32")(
    "a partnership refusal prints every command whole",
    () => {
      // macOS refuses a path over 1024 bytes, the temporary folder's included.
      test.each([
        ["over 300 characters long", "d".repeat(100), 3],
        ["over 700 characters long", "d".repeat(100), 7],
        [
          "over 300 characters long with a space and a quote",
          `it's ${"d".repeat(100)}`,
          3,
        ],
      ])("beside a proposal in a folder %s", async (_case, name, depth) => {
        const party = moveAgencyBInto(
          path.join(...Array<string>(depth).fill(name)),
        );
        expect(party.config.length).toBeGreaterThan(depth * 100);
        const proposal = termsProposalPath(party.config);
        fs.writeFileSync(proposal, "");
        const word = (argument: string) =>
          name.includes("'")
            ? `'${argument.replaceAll("'", "'\\''")}'`
            : argument;

        const { exit, stderr } = await runApply(
          await encodeTermsUpdate(
            { linkageTerms: partnership.aTerms },
            generateSharedSecret(),
          ),
          party,
        );
        expect(exit).toBe("exit:64");
        expect(stderr.trimEnd().split("\n").slice(1)).toEqual([
          `To fix, apply the terms your last exchange with your partner wrote to ${proposal}:`,
          `  alcove terms apply --config-file=${word(party.config)} --key-file=${word(party.key)} ${word(`@${proposal}`)}`,
          "If those are not the terms you expect, ask your partner to make the " +
            "update again from the configuration and key file they use with you.",
          ...PARTNER_COMMAND_LINES,
        ]);
      });

      test("with no proposal, in a folder over 700 characters long", async () => {
        const party = moveAgencyBInto(
          path.join(...Array<string>(7).fill("d".repeat(100))),
        );
        const { exit, stderr } = await runApply(
          await encodeTermsUpdate(
            { linkageTerms: partnership.aTerms },
            generateSharedSecret(),
          ),
          party,
        );
        expect(exit).toBe("exit:64");
        expect(stderr.trimEnd().split("\n").slice(1)).toEqual([
          "Ask your partner to make the update again from the configuration and " +
            "key file they use with you.",
          ...PARTNER_COMMAND_LINES,
        ]);
      });
    },
  );

  test.each([
    ["an absolute", (proposal: string) => proposal],
    [
      "a relative",
      (proposal: string) => path.relative(process.cwd(), proposal),
    ],
    [
      "a ./-relative",
      (proposal: string) =>
        `.${path.sep}${path.relative(process.cwd(), proposal)}`,
    ],
  ])(
    "a refused proposal named by %s path takes no pointer to itself",
    async (_spelling, spell) => {
      const proposal = termsProposalPath(partnership.b.config);
      fs.writeFileSync(
        proposal,
        `${await encodeTermsUpdate(
          { linkageTerms: partnership.aTerms },
          generateSharedSecret(),
        )}\n`,
      );

      // path.relative across Windows drives returns an absolute path, so the
      // run starts on the proposal's own drive.
      const cwd = process.cwd();
      process.chdir(path.dirname(proposal));
      let ran: Awaited<ReturnType<typeof runApply>>;
      try {
        ran = await runApply(`@${spell(proposal)}`);
      } finally {
        process.chdir(cwd);
      }
      const { exit, stderr } = ran;
      expect(exit).toBe("exit:64");
      expect(stderr).toContain("refused by the partnership check");
      expect(stderr).not.toContain("To fix, apply the terms");
    },
  );

  test("an update made from this party's own configuration is refused", async () => {
    editAgencyA();
    const update = await runUpdate();
    const before = fs.readFileSync(partnership.a.config, "utf8");

    const { exit, stderr } = await runApply(update, partnership.a);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain("names your own identity");
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(fs.readFileSync(partnership.a.config, "utf8")).toBe(before);
  });
});

/** Every file under `dir` and its bytes. */
function filesUnder(dir: string): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  for (const entry of fs.readdirSync(dir, { recursive: true })) {
    const filePath = path.join(dir, String(entry));
    if (fs.statSync(filePath).isFile())
      files.set(filePath, fs.readFileSync(filePath));
  }
  return files;
}

/** Run `alcove terms apply --dry-run` for Agency B; returns what it printed on
 * stdout, its stderr, and the exit code. */
async function runDryRun(
  update: string,
  extra: Record<string, unknown> = {},
): Promise<{ stdout: string; stderr: string; exit: string | undefined }> {
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit: string | undefined;
  try {
    await applyHandler(
      argv("apply", partnership.b, {
        args: [update],
        "dry-run": true,
        ...extra,
      }),
    );
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    stdout: stdio.stdoutWrites.join(""),
    stderr: stdio.stderrWrites.join(""),
    exit,
  };
}

describe("alcove terms apply --dry-run", () => {
  test("prints the change list as one JSON line and leaves every file byte-identical", async () => {
    editAgencyA();
    const update = await runUpdate();
    const before = filesUnder(partnership.dir);

    const { stdout, stderr, exit } = await runDryRun(update);
    expect(exit).toBeUndefined();
    expect(promptConfirmMock).not.toHaveBeenCalled();
    expect(stdout.endsWith("\n")).toBe(true);
    expect(stdout.trimEnd().split("\n")).toHaveLength(1);
    const printed = JSON.parse(stdout) as Record<string, unknown>;
    expect(printed["version"]).toBe(1);
    expect(printed["received"]).toEqual({ added: ["county"], removed: [] });
    expect(
      (printed["otherTerms"] as string[]).some((line) =>
        line.startsWith("linkage keys do not match"),
      ),
    ).toBe(true);
    expect(printed["stated"]).toEqual([]);
    expect(stderr).not.toContain("Changes this update makes");
    expect(filesUnder(partnership.dir)).toEqual(before);
  });

  test("states what the comparison does not show, and the sentences apply's confirmation shows", async () => {
    const { metadata: _metadata, ...withoutMetadata } = readSpec(
      partnership.a.config,
    );
    saveConfig(partnership.a.config, withoutMetadata);
    const update = await runUpdate();

    promptConfirmMock.mockResolvedValue("no");
    const shown = changesShown((await runApply(update)).stderr);
    const { stdout, exit } = await runDryRun(update);
    expect(exit).toBeUndefined();
    const printed = JSON.parse(stdout) as {
      stated: string[];
      summary: Record<string, string[]>;
    };
    expect(printed.stated).toEqual([
      "linkage terms: no change",
      "columns you will receive: change",
      "  before:",
      "    notes",
      "  after: not stated - the next exchange takes whatever columns your partner sends",
    ]);
    expect(Object.values(printed.summary).flat()).toEqual(
      shown.flatMap((line) =>
        line.startsWith("    ") ? [line.trimStart()] : [],
      ),
    );
  });

  test("lists an update that changes nothing it would ask about, and writes nothing", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      linkageTerms: {
        ...partnership.aTerms,
        payload: {
          send: [{ name: "notes", description: "case notes, reworded" }],
        },
      },
    });
    const update = await runUpdate();
    stdinIsNotATerminal();
    const before = filesUnder(partnership.dir);

    const { stdout, exit } = await runDryRun(update);
    expect(exit).toBeUndefined();
    expect(JSON.parse(stdout)).toEqual({
      version: 1,
      otherTerms: [],
      stated: ["linkage terms: no change"],
      summary: {
        added: [],
        removed: [],
        changed: [],
        sent: [],
        received: [
          'The description of the column "notes" changes. Before: none. ' +
            'After: "case notes, reworded".',
        ],
        results: [],
        other: [],
      },
      fieldWarnings: [],
    });
    expect(filesUnder(partnership.dir)).toEqual(before);
  });

  test("prints the same line, byte for byte, for the same update and files, and another once the configuration changes", async () => {
    editAgencyA();
    const update = await runUpdate();

    const first = await runDryRun(update);
    const second = await runDryRun(update);
    expect(first.exit).toBeUndefined();
    expect(second.exit).toBeUndefined();
    expect(Buffer.from(second.stdout)).toEqual(Buffer.from(first.stdout));

    const spec = readSpec(partnership.b.config);
    saveConfig(partnership.b.config, {
      ...spec,
      linkageTerms: {
        ...spec.linkageTerms,
        payload: {
          ...spec.linkageTerms.payload,
          receive: [{ name: "notes" }, { name: "county" }],
        },
      },
    });
    const changed = await runDryRun(update);
    expect(changed.exit).toBeUndefined();
    expect(changed.stdout).not.toBe(first.stdout);
  });

  test("escapes a partner-chosen column name and prints only printable ASCII", async () => {
    saveConfig(partnership.a.config, {
      ...readSpec(partnership.a.config),
      metadata: metadataWith("notes", "<b>café</b>"),
    });
    const update = await runUpdate();

    const { stdout, exit } = await runDryRun(update);
    expect(exit).toBeUndefined();
    expect(stdout).toMatch(/^[\x20-\x7e]*\n$/);
    expect(
      (JSON.parse(stdout) as { received: { added: string[] } }).received.added,
    ).toEqual(["<b>caf\\xe9</b>"]);
  });

  test("is refused with --consent-to-terms, writing nothing", async () => {
    editAgencyA();
    const update = await runUpdate();
    const before = filesUnder(partnership.dir);

    const { stdout, stderr, exit } = await runDryRun(update, {
      "consent-to-terms": true,
    });
    expect(exit).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain("Run it without --consent-to-terms");
    expect(filesUnder(partnership.dir)).toEqual(before);
  });

  const refusals: Array<{
    name: string;
    message: string;
    arrange: () => Promise<string>;
  }> = [
    {
      name: "an update made for another partnership",
      message: "refused by the partnership check",
      arrange: () =>
        encodeTermsUpdate(
          { linkageTerms: partnership.aTerms },
          generateSharedSecret(),
        ),
    },
    {
      name: "an update altered after it was made",
      message: "refused by the MAC check",
      arrange: async () => {
        const encoded = await runUpdate();
        const [, mac] = encoded.split(".") as [string, string];
        const content = updateBody(encoded) as {
          linkageTerms: Record<string, unknown>;
        };
        content.linkageTerms["deduplicate"] = !partnership.aTerms.deduplicate;
        return `${Buffer.from(JSON.stringify(content)).toString("base64url")}.${mac}`;
      },
    },
    {
      name: "text that is not a terms update",
      message: "the terms update could not be read",
      arrange: () => Promise.resolve("not-an-update"),
    },
    {
      name: "a missing key file",
      message: "no key file at",
      arrange: async () => {
        const update = await runUpdate();
        fs.rmSync(partnership.b.key);
        return update;
      },
    },
    {
      name: "an update made from this party's own configuration",
      message: "names your own identity",
      arrange: async () => {
        const update = await runUpdate();
        fs.copyFileSync(partnership.a.config, partnership.b.config);
        return update;
      },
    },
  ];

  test.each(refusals)(
    "refuses $name as apply does, with apply's exit status",
    async ({ message, arrange }) => {
      const update = await arrange();
      const before = filesUnder(partnership.dir);

      const applied = await runApply(update);
      const dryRun = await runDryRun(update);
      expect(applied.exit).toBe("exit:64");
      expect(dryRun.exit).toBe(applied.exit);
      expect(dryRun.stderr).toContain(message);
      expect(dryRun.stdout).toBe("");
      expect(filesUnder(partnership.dir)).toEqual(before);
    },
  );
});

describe("a configuration holding an unrecognized top-level key", () => {
  /** Add `key` to the configuration at `configPath` as written YAML. */
  function addUnrecognizedKey(configPath: string, key: string): void {
    const doc = YAML.parse(fs.readFileSync(configPath, "utf8")) as Record<
      string,
      unknown
    >;
    fs.writeFileSync(configPath, YAML.stringify({ ...doc, [key]: ["notes"] }));
  }

  test.each([
    "disclosed_payload_columns",
    "outbound_payload_consent",
    "expected_payload_columns",
  ])(
    "alcove terms apply refuses one holding %s, naming the key",
    async (key) => {
      editAgencyA();
      const update = await runUpdate();
      addUnrecognizedKey(partnership.b.config, key);
      const before = fs.readFileSync(partnership.b.config, "utf8");

      const { exit, stderr } = await runApply(update);
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(`Unrecognized key: "${key}"`);
      expect(promptConfirmMock).not.toHaveBeenCalled();
      expect(fs.readFileSync(partnership.b.config, "utf8")).toBe(before);
    },
  );
});

describe("a configuration naming a key_store", () => {
  const VAULT_LOCATION =
    "the Vault secret secret/alcove/agency-b at https://vault.example.org:8200";

  /** Move `party`'s key into a fake Vault its configuration names, leaving
   *  no key file. */
  function keepKeyInVault(party: Party, secret: string): FakeVault {
    const tokenFile = path.join(partnership.dir, "sa-token");
    fs.writeFileSync(tokenFile, "eyJfake-service-account-token\n");
    const doc = YAML.parse(fs.readFileSync(party.config, "utf8")) as Record<
      string,
      unknown
    >;
    fs.writeFileSync(
      party.config,
      YAML.stringify({
        ...doc,
        key_store: {
          backend: "vault",
          address: "https://vault.example.org:8200",
          path: "alcove/agency-b",
          auth: {
            method: "kubernetes",
            role: "alcove-agency-b",
            service_account_token: `@${tokenFile}`,
          },
        },
      }),
    );
    fs.rmSync(party.key);
    const vault = fakeVault();
    vault.seed(serializeKeyFile({ sharedSecret: secret }));
    vi.stubGlobal("fetch", vault.fetch);
    return vault;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("alcove terms update authenticates the update under the secret Vault holds", async () => {
    editAgencyA();
    keepKeyInVault(partnership.a, partnership.secret);

    const { printed, stderr } = await runUpdateWithStderr();
    await expect(
      decodeTermsUpdate(printed, partnership.secret),
    ).resolves.toBeDefined();
    expect(stderr).toContain("The Vault secret and the connection block");
    expect(fs.existsSync(partnership.a.key)).toBe(false);
  });

  test("alcove terms apply verifies the update under the secret Vault holds and applies it", async () => {
    editAgencyA();
    const update = await runUpdate();
    const vault = keepKeyInVault(partnership.b, partnership.secret);
    const storedBefore = vault.stored();
    promptConfirmMock.mockResolvedValue("yes");

    const { exit, stderr } = await runApply(update);
    expect(exit).toBeUndefined();
    expect(stderr).toContain("its connection block and the Vault secret were");
    expect(
      readSpec(partnership.b.config).linkageTerms.payload?.receive,
    ).toEqual([{ name: "notes" }, { name: "county" }]);
    expect(vault.stored()).toBe(storedBefore);
    expect(fs.existsSync(partnership.b.key)).toBe(false);
  });

  test("alcove terms apply refuses an update made under another secret, naming the Vault secret", async () => {
    editAgencyA();
    const update = await runUpdate();
    keepKeyInVault(partnership.b, generateSharedSecret());

    const { exit, stderr } = await runApply(update);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      `a shared secret other than the one in ${VAULT_LOCATION}`,
    );
  });

  test("alcove terms apply names the Vault secret where it holds no key", async () => {
    editAgencyA();
    const update = await runUpdate();
    const vault = keepKeyInVault(partnership.b, partnership.secret);
    vault.deleteCurrent();

    const { exit, stderr } = await runApply(update);
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      `${VAULT_LOCATION} holds no key to authenticate a terms update`,
    );
  });
});

test("the term an edited configuration fails on is not named by private key material", () => {
  fs.appendFileSync(
    partnership.a.config,
    YAML.stringify({ [PEM_MAPPING_KEY]: { a_b: 1, aB: 2 } }),
  );
  const term = termsUpdateInvalidTerm(partnership.a.config, {
    linkageTerms: partnership.aTerms,
    expectedPartnerDeduplicate: "unchanged",
  });
  expect(term).toBe("[redacted private key]");
});

const NEXT_EXCHANGE = "Your next 'alcove exchange' with this partner runs on";

test("alcove terms update and apply of working terms say what the next exchange runs on", async () => {
  editAgencyA();
  const { printed, stderr } = await runUpdateWithStderr();
  expect(stderr).toContain("Until they have applied it");
  const first = await runApply(printed, partnership.b, {
    "consent-to-terms": true,
  });
  expect(first.stderr).toContain(`${NEXT_EXCHANGE} the new terms.`);
  const again = await runApply(printed);
  expect(again.stderr).toContain(`${NEXT_EXCHANGE} the same terms.`);
  for (const written of [stderr, first.stderr, again.stderr])
    expect(written).not.toContain("would be refused");
});

describe.each([
  {
    reason: "legal agreement expired on 2000-01-01",
    setting: "linkage_terms.legal_agreement.expiration_date",
    change: {
      legalAgreement: { reference: "DSA-1", expirationDate: "2000-01-01" },
    },
  },
  {
    reason: "neither you nor your partner expects output",
    setting: "linkage_terms.output",
    change: { output: { expectsOutput: false, shareWithPartner: false } },
  },
])(
  "terms every exchange is refused under: $reason",
  ({ reason, setting, change }) => {
    const refused =
      `but every exchange under its terms would be refused: ${reason}. ` +
      `Agree with your partner on a correction to ${setting}: one of you ` +
      "changes it and runs 'alcove terms update', and the other applies " +
      "that with 'alcove terms apply'.";

    beforeEach(() => {
      const spec = readSpec(partnership.a.config);
      saveConfig(partnership.a.config, {
        ...spec,
        linkageTerms: { ...spec.linkageTerms, ...change },
      });
    });

    test("alcove terms update prints the update and warns last, describing no exchange", async () => {
      const { printed, stderr } = await runUpdateWithStderr();

      const update = await decodeTermsUpdate(printed, partnership.secret);
      expect(update.linkageTerms).toMatchObject(change);
      expect(stderr).toContain("were not changed.");
      expect(stderr).not.toContain("Until they have applied it");
      expect(
        stderr
          .trimEnd()
          .endsWith(
            "the terms update was made from the configuration at " +
              `${partnership.a.config}, ${refused}`,
          ),
      ).toBe(true);
    });

    test("alcove terms apply warns once before asking or writing, in every form", async () => {
      const printed = await runUpdate();
      const before = fs.readFileSync(partnership.b.config, "utf8");
      const warning =
        "the terms update can be applied to " +
        `${partnership.b.config}, ${refused}`;
      const warnings = (stderr: string) => stderr.split(warning).length - 1;

      const dry = await runApply(printed, partnership.b, { "dry-run": true });
      expect(dry.exit).toBeUndefined();
      expect(warnings(dry.stderr)).toBe(1);

      promptConfirmMock.mockResolvedValue("no");
      const declined = await runApply(printed);
      expect(warnings(declined.stderr)).toBe(1);
      expect(declined.stderr.indexOf(warning)).toBeLessThan(
        declined.stderr.indexOf("Changes this update makes to"),
      );
      expect(fs.readFileSync(partnership.b.config, "utf8")).toBe(before);

      const quiet = await runApply(printed, partnership.b, {
        "log-level": "error",
      });
      expect(warnings(quiet.stderr)).toBe(1);

      promptConfirmMock.mockResolvedValue("yes");
      const applied = await runApply(printed);
      expect(applied.exit).toBeUndefined();
      expect(readSpec(partnership.b.config).linkageTerms).toMatchObject(change);
      expect(applied.stderr).toContain("applied the terms update to");
      expect(warnings(applied.stderr)).toBe(1);
      expect(applied.stderr).not.toContain(NEXT_EXCHANGE);
    });
  },
);
