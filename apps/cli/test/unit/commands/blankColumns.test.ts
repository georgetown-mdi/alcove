import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import yargs from "yargs";
import {
  decodeInvitation,
  encodeInvitation,
} from "@alcove/exchange-file/invitation";
import { MatchingColumnBlankError, UsageError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { getLogger } from "@alcove/untrusted-text/logger";

// The dial of each command, so a refusal is shown to arrive before it.
vi.mock("../../../src/protocol", async (importActual) => ({
  ...(await importActual<typeof import("../../../src/protocol")>()),
  runProtocol: vi.fn(),
}));
vi.mock("../../../src/onlineBootstrap", async (importActual) => ({
  ...(await importActual<typeof import("../../../src/onlineBootstrap")>()),
  runOnlineBootstrap: vi.fn(),
}));

import { refuseAllowedColumnsNotInInput } from "../../../src/blankColumns";
import { mintedInvitation } from "../../mintedInvitation";
import { buildCli } from "../../../src/cliParser";
import { validateAccept } from "../../../src/commands/accept";
import { prepareDataset } from "../../../src/commands/exchange";
import {
  builder as inviteBuilder,
  validateInvite,
} from "../../../src/commands/invite";
import { saveConfig } from "../../../src/config";
import { allowedBlankNotInInput } from "../../../src/config/unusedSettings";
import { prepareForOnlineExchange } from "../../../src/dataSpec";
import { buildErrorEvent } from "../../../src/eventStream";
import { failureRemedy } from "../../../src/failureRemedy";
import type { BlankColumnsAllowedIn } from "../../../src/failureRemedy";
import { runOnlineBootstrap } from "../../../src/onlineBootstrap";
import {
  addAllowBlankColumnOption,
  allowBlankColumnFlag,
} from "../../../src/optionDefinitions";
import type { CommonBootstrapOptions } from "../../../src/optionDefinitions";
import { runProtocol } from "../../../src/protocol";
import { exitCodeForError } from "../../../src/util/exit";
import { captureFd3 } from "../../eventStreamTestSupport";
import { captureProcessExit, runToExit } from "../../exitCapture";
import {
  FUTURE,
  sampleTerms,
  sampleToken,
} from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import { platformFileUrl } from "../../platformPaths";

const silentLog = getLogger("blank-columns-test");
silentLog.setLevel("silent");

/** A name found nowhere else in an invitation. */
const PHONE = "Home Phone";
const HEADER = `first_name,last_name,date_of_birth,ssn,${PHONE}`;
const BLANK_CSV = `${HEADER}\nAnn,Lee,1980-01-02,123-45-6789,\nBob,Ray,1975-03-04,223-45-6789,\n`;

let dir: string;
let input: string;
let shared: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-blank-columns-"));
  input = path.join(dir, "input.csv");
  fs.writeFileSync(input, BLANK_CSV);
  shared = path.join(dir, "shared");
  fs.mkdirSync(shared);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runOnlineBootstrap).mockReset();
  fs.rmSync(dir, { recursive: true, force: true });
});

const options = (): CommonBootstrapOptions => ({
  configFile: path.join(dir, "alcove.yaml"),
  keyFile: path.join(dir, ".alcove.key"),
  identity: "Agency A",
  record: false,
  eventStream: false,
  logLevel: silentLog.levels.SILENT,
  verbosity: 0,
});

async function errorOf(run: () => unknown): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
}

describe("--allow-blank-column", () => {
  const read = (...argv: string[]) =>
    allowBlankColumnFlag(
      addAllowBlankColumnOption(yargs().exitProcess(false)).parseSync(argv),
    );

  test("collects each column named, once each", () => {
    expect(
      read(
        "--allow-blank-column",
        "ssn",
        `--allow-blank-column=${PHONE}`,
        "--allow-blank-column=ssn",
      ),
    ).toEqual(["ssn", PHONE]);
    expect(read("--allow-blank-column=ssn")).toEqual(["ssn"]);
    expect(read()).toBeUndefined();
  });

  test("keeps a name of digits as the header writes it", () => {
    expect(read("--allow-blank-column=007")).toEqual(["007"]);
  });

  test.each([
    [["--allow-blank-column="]],
    [["--allow-blank-column=ssn", "--allow-blank-column="]],
  ])("refuses an empty name (%j)", (argv) => {
    expect(() => read(...argv)).toThrow(UsageError);
  });

  test("refuses a name the input does not have", () => {
    expect(() => refuseAllowedColumnsNotInInput(["sns"], ["ssn"])).toThrow(
      "--allow-blank-column names a column the input file does not",
    );
    expect(() =>
      refuseAllowedColumnsNotInInput(["ssn"], ["ssn"]),
    ).not.toThrow();
    expect(() => refuseAllowedColumnsNotInInput(undefined, [])).not.toThrow();
  });
});

describe("a run that matches on a blank column", () => {
  // One type for each column the longest case names.
  const TYPES = [
    "ssn",
    "phone_number",
    "email_address",
    "first_name",
    "last_name",
    "date_of_birth",
  ] as const;
  /** Prepare a run matching on a column of each name, with `cells` in it. */
  const prepare = (
    names: string[],
    allowedIn: BlankColumnsAllowedIn,
    cells: string[],
  ) =>
    prepareForOnlineExchange(
      {
        metadata: names.map((name, index) => ({
          name,
          type: TYPES[index],
          role: "linkage",
          isPayload: false,
        })),
        linkageTerms: {
          version: "1.0.0",
          identity: "Agency A",
          date: "2026-01-01",
          algorithm: "psi",
          linkageStrategy: "cascade",
          output: { expectsOutput: true, shareWithPartner: true },
          deduplicate: false,
          linkageFields: names.map((_, index) => ({
            name: TYPES[index],
            type: TYPES[index],
          })),
          linkageKeys: names.map((_, index) => ({
            name: TYPES[index],
            elements: [{ field: TYPES[index] }],
          })),
        },
      },
      "Agency A",
      {
        rawRows: [
          Object.fromEntries(names.map((name, index) => [name, cells[index]])),
        ],
        columns: names,
      },
      allowedIn,
    );
  const refusal = (names: string[], allowedIn: BlankColumnsAllowedIn) =>
    errorOf(() =>
      prepare(
        names,
        allowedIn,
        names.map(() => ""),
      ),
    );

  test("goes ahead where no column is blank", () => {
    expect(() =>
      prepare(["a", "b"], "command-line", ["223-45-6789", "415-555-2671"]),
    ).not.toThrow();
  });

  test("names the column, exits 64, and states where to allow it", async () => {
    const error = await refusal(["ssn"], "command-line");
    expect(error).toBeInstanceOf(MatchingColumnBlankError);
    expect((error as Error).message).toBe(
      'Column "ssn" produces no Social Security number in any row, so it ' +
        "cannot be used for matching, and nothing was sent to your partner.",
    );
    expect(exitCodeForError(error)).toBe(64);
    expect(buildErrorEvent(error, "prepare").category).toBe("exchange");
    expect(failureCauseOf(error)).toEqual({
      kind: "matching-column-blank",
      columns: [{ name: "ssn", type: "ssn" }],
    });
    expect(failureRemedy(error)).toBe(
      "Correct the input file. If this column may be blank, run again with " +
        "this option:\n  --allow-blank-column=ssn",
    );
    expect(failureRemedy(await refusal(["ssn"], "configuration"))).toBe(
      "Correct the input file. If this column may be blank, add it to " +
        "allowed_blank_columns in alcove.yaml.",
    );
  });

  test("an empty column gets no step for the last four digits, however it is run", async () => {
    for (const allowedIn of [
      "command-line",
      "quick-exchange-command-line",
      "accept-command-line",
    ] as const)
      expect(failureRemedy(await refusal(["ssn"], allowedIn))).toBe(
        "Correct the input file. If this column may be blank, run again with " +
          "this option:\n  --allow-blank-column=ssn",
      );
  });

  const MARK_IT =
    "To match without the full number, mark this column as a column that may " +
    "be blank: ";
  const WITH_OPTION = `${MARK_IT}run again with this option:\n  --allow-blank-column=ssn`;

  describe.each(["8924", "***-**-8924"])("a column holding %s", (cell) => {
    const stopped = (allowedIn: BlankColumnsAllowedIn) =>
      errorOf(() => prepare(["ssn"], allowedIn, [cell]));

    test("is said to hold only the last four digits, without its value", async () => {
      const error = await stopped("configuration");
      expect(error).toBeInstanceOf(MatchingColumnBlankError);
      expect((error as Error).message).toBe(
        'Column "ssn" holds only the last four digits of a Social Security ' +
          "number, so the keys that need the full number would find nothing, " +
          "and nothing was sent to your partner.",
      );
      expect(exitCodeForError(error)).toBe(64);
      expect(failureCauseOf(error)).toEqual({
        kind: "matching-column-blank",
        columns: [{ name: "ssn", type: "ssn", lastFourOnly: true }],
      });
      expect(JSON.stringify(buildErrorEvent(error, "prepare"))).not.toContain(
        "8924",
      );
    });

    test.each([
      [
        "command-line",
        "To match on the last four digits alone, name the column ssn4 in the " +
          `file. ${WITH_OPTION}`,
      ],
      [
        "quick-exchange-command-line",
        "If your partner's file also holds only the last four digits, you can " +
          `both name the column ssn4 instead. ${WITH_OPTION}`,
      ],
      ["accept-command-line", WITH_OPTION],
      [
        "configuration",
        `${MARK_IT}add it to allowed_blank_columns in alcove.yaml.`,
      ],
    ] as const)(
      "names the ways on where it is allowed in %s",
      async (allowedIn, steps) => {
        expect(failureRemedy(await stopped(allowedIn))).toBe(
          `Correct the input file. ${steps}`,
        );
      },
    );
  });

  test("a column of last fours beside an empty one", async () => {
    const error = await errorOf(() =>
      prepare(["ssn", "phone"], "command-line", ["8924", ""]),
    );
    expect(failureRemedy(error)).toBe(
      "Correct the input file. To match on the last four digits alone, name " +
        "the column ssn4 in the file. If these columns may be blank, run " +
        "again with these options:\n  --allow-blank-column=ssn " +
        "--allow-blank-column=phone",
    );
  });

  test("gives one option for each of several columns", async () => {
    expect(failureRemedy(await refusal(["a", "b"], "command-line"))).toBe(
      "Correct the input file. If these columns may be blank, run again with " +
        "these options:\n  --allow-blank-column=a --allow-blank-column=b",
    );
    expect(failureRemedy(await refusal(["a", "b"], "configuration"))).toBe(
      "Correct the input file. If these columns may be blank, add them to " +
        "allowed_blank_columns in alcove.yaml.",
    );
  });

  // The words of the printed line as a POSIX shell hands them on, read by the
  // command's own option table.
  const namesReadBack = async (...names: string[]) => {
    const remedy = failureRemedy(await refusal(names, "command-line")) ?? "";
    const line = remedy.split("\n")[1] ?? "";
    const shell = spawnSync("sh", ["-c", `printf '%s\\n' ${line}`], {
      encoding: "utf8",
    });
    expect(shell.status, shell.stderr).toBe(0);
    return allowBlankColumnFlag(
      inviteBuilder(yargs().exitProcess(false)).parseSync(
        shell.stdout.split("\n").slice(0, -1),
      ),
    );
  };
  const AWKWARD_NAMES = ['"phone"', "'phone'", '"', "-phone", "it's", "a b"];

  test.skipIf(process.platform === "win32")(
    "the printed option names exactly the header",
    async () => {
      for (const name of AWKWARD_NAMES)
        expect(await namesReadBack(name), name).toEqual([name]);
      expect(await namesReadBack(...AWKWARD_NAMES)).toEqual(AWKWARD_NAMES);
    },
  );
});

test("an allowed_blank_columns entry the input lacks is a warning naming it", () => {
  expect(allowedBlankNotInInput(["ssn", "sns"], ["ssn"])).toEqual([
    {
      setting: "allowed_blank_columns",
      message:
        "allowed_blank_columns lists a column the input file does not have, " +
        "and the entry has no effect. Correct the name, or remove the entry. " +
        "Not in the input file: sns.",
    },
  ]);
  expect(allowedBlankNotInInput(["ssn"], ["ssn"])).toEqual([]);
  expect(allowedBlankNotInInput(undefined, ["ssn"])).toEqual([]);
});

describe("the quick exchange", () => {
  const run = async (...extra: string[]) => {
    const exit = captureProcessExit();
    const stdio = captureStdio();
    let code: unknown;
    try {
      await buildCli([
        "--identity",
        "Agency A",
        ...extra,
        platformFileUrl(shared).href,
        input,
        path.join(dir, "out"),
      ]).parseAsync();
    } catch {
      code = exit.mock.calls.at(-1)?.[0];
    }
    return { code, stderr: stdio.stderrWrites.join("") };
  };

  test("stops before it connects, and reaches the exchange once allowed", async () => {
    const stopped = await run();
    expect(stopped.code).toBe(64);
    expect(stopped.stderr).toContain(`Column "${PHONE}" produces no phone`);
    expect(runProtocol).not.toHaveBeenCalled();
    expect(fs.readdirSync(shared)).toEqual([]);

    await run("--allow-blank-column", PHONE);
    expect(runProtocol).toHaveBeenCalledTimes(1);
  });

  test.each(["8924", "***-**-8924"])(
    "stops on an ssn column of %s, and goes ahead with it marked or named ssn4",
    async (cell) => {
      const withSsn = (header: string) =>
        fs.writeFileSync(
          input,
          `first_name,last_name,date_of_birth,${header}\n` +
            `Ann,Lee,1980-01-02,${cell}\nBob,Ray,1975-03-04,\n`,
        );
      withSsn("ssn");
      const stopped = await run();
      expect(stopped.code).toBe(64);
      expect(stopped.stderr).toContain(
        'Column "ssn" holds only the last four digits',
      );
      expect(stopped.stderr).toContain("you can both name the column ssn4");
      expect(stopped.stderr).not.toContain("8924");
      expect(runProtocol).not.toHaveBeenCalled();

      await run("--allow-blank-column=ssn");
      expect(runProtocol).toHaveBeenCalledTimes(1);
      withSsn("ssn4");
      await run();
      expect(runProtocol).toHaveBeenCalledTimes(2);
    },
  );

  test("--save writes the columns into the configuration", async () => {
    vi.mocked(runProtocol).mockImplementation(async (given) => {
      await given.fileSyncRuntime?.onOutputComplete?.({
        bootstrap: { partnerSaveIntent: false },
        result: { kind: "stdout", matchedRows: 1 },
      });
      return {} as never;
    });
    const configFile = path.join(dir, "saved.yaml");
    await run(
      "--save",
      `--config-file=${configFile}`,
      `--key-file=${path.join(dir, "saved.key")}`,
      "--allow-blank-column",
      PHONE,
    );
    expect(YAML.parse(fs.readFileSync(configFile, "utf8"))).toMatchObject({
      allowed_blank_columns: [PHONE],
    });
  });
});

test("alcove exchange refuses on its own configuration's setting", async () => {
  const connection = { channel: "filedrop", path: shared } as const;
  const run = (allowedBlankColumns?: string[]) =>
    prepareDataset(
      { ...(allowedBlankColumns !== undefined && { allowedBlankColumns }) },
      undefined,
      input,
      undefined,
      connection,
    );
  const error = await errorOf(run);
  expect(error).toBeInstanceOf(MatchingColumnBlankError);
  expect(failureRemedy(error)).toContain("allowed_blank_columns");
  await expect(run([PHONE])).resolves.toBeDefined();
});

describe("alcove invite", () => {
  const invite = (
    mode: "online" | "offline",
    allowedBlankColumns?: string[],
    given: CommonBootstrapOptions = options(),
    log = silentLog,
  ) =>
    validateInvite({
      resolved:
        mode === "online"
          ? { mode, url: new URL(platformFileUrl(shared)), input }
          : { mode, input },
      options: given,
      acceptTimeout: 900,
      ...(allowedBlankColumns !== undefined && { allowedBlankColumns }),
      log,
    });

  /** The data spec of an invitation that writes a new configuration. */
  function dataSpecOf(ready: Awaited<ReturnType<typeof invite>>) {
    if (!("dataSpec" in ready)) throw new Error("no data spec");
    return ready.dataSpec;
  }

  /** That neither the setting nor its values are in what the partner reads. */
  async function expectNotInInvitation(invitation: string): Promise<void> {
    const decoded = JSON.stringify(await decodeInvitation(invitation));
    expect(decoded.includes("phone_number")).toBe(true);
    expect(decoded.includes(PHONE)).toBe(false);
    expect(/allowed_?blank/i.test(decoded)).toBe(false);
  }

  test("online stops before the invitation is shown or the folder is written", async () => {
    const error = await errorOf(() => invite("online"));
    expect(error).toBeInstanceOf(MatchingColumnBlankError);
    expect(failureRemedy(error)).toContain("--allow-blank-column=");
    expect(fs.readdirSync(shared)).toEqual([]);
  });

  test("online over last fours names the last-four column, which then goes ahead", async () => {
    const withSsn = (header: string) =>
      fs.writeFileSync(
        input,
        `first_name,last_name,date_of_birth,${header}\nAnn,Lee,1980-01-02,8924\n`,
      );
    withSsn("ssn");
    const error = await errorOf(() => invite("online"));
    expect(failureRemedy(error)).toContain("name the column ssn4 in the file");
    withSsn("ssn4");
    await expect(invite("online")).resolves.toBeDefined();
  });

  test("online goes ahead once allowed, saves the setting, and does not send it", async () => {
    const ready = await invite("online", [PHONE]);
    expect(dataSpecOf(ready).allowedBlankColumns).toEqual([PHONE]);
    await expectNotInInvitation((await mintedInvitation(ready)).invitation);
  });

  test("offline does not stop, saves the setting, and does not send it", async () => {
    await expect(invite("offline")).resolves.toBeDefined();
    const ready = await invite("offline", [PHONE]);
    expect(dataSpecOf(ready).allowedBlankColumns).toEqual([PHONE]);
    await expectNotInInvitation((await mintedInvitation(ready)).invitation);
  });

  test("refuses a name the input lacks", async () => {
    await expect(invite("offline", ["phnoe"])).rejects.toThrow(
      "names a column the input file does not have",
    );
  });

  test("over an existing configuration the option is reported as having no effect", async () => {
    const given = options();
    const { linkageTerms } = dataSpecOf(await invite("offline"));
    saveConfig(given.configFile, {
      connection: { channel: "filedrop", path: shared },
      linkageTerms,
    });
    const warn = vi.spyOn(silentLog, "warn");
    await invite("offline", [PHONE], given);
    const lines = warn.mock.calls.map(([line]) => String(line));
    expect(lines).toContainEqual(
      expect.stringContaining("--allow-blank-column has no effect"),
    );
    expect(
      YAML.parse(fs.readFileSync(given.configFile, "utf8")),
    ).not.toHaveProperty("allowed_blank_columns");
  });
});

describe("alcove accept", () => {
  const accept = async (
    mode: "online" | "offline",
    allowedBlankColumns?: string[],
  ) => {
    const invitation = await encodeInvitation(sampleToken(FUTURE()));
    return validateAccept({
      resolved:
        mode === "online"
          ? {
              mode,
              url: new URL(platformFileUrl(shared)),
              invitation,
              input,
            }
          : { mode, invitation, input },
      options: options(),
      consentToTerms: true,
      ...(allowedBlankColumns !== undefined && { allowedBlankColumns }),
      log: silentLog,
    });
  };

  beforeEach(() => {
    // The sample terms match on names, a date of birth and a Social Security
    // number.
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAnn,Lee,1980-01-02,\nBob,Ray,1975-03-04,\n",
    );
  });

  test("online stops before it connects, and goes ahead once allowed", async () => {
    const error = await errorOf(() => accept("online"));
    expect(error).toBeInstanceOf(MatchingColumnBlankError);
    expect(failureRemedy(error)).toContain("--allow-blank-column=ssn");
    expect(fs.readdirSync(shared)).toEqual([]);
    expect(runOnlineBootstrap).not.toHaveBeenCalled();
    const ready = await accept("online", ["ssn"]);
    expect(ready.dataSpec.allowedBlankColumns).toEqual(["ssn"]);
  });

  test("online over last fours does not suggest another column type", async () => {
    fs.writeFileSync(
      input,
      "first_name,last_name,dob,ssn\nAnn,Lee,1980-01-02,***-**-8924\n",
    );
    const error = await errorOf(() => accept("online"));
    expect((error as Error).message).toContain("only the last four digits");
    expect(failureRemedy(error)).toContain("--allow-blank-column=ssn");
    expect(failureRemedy(error)).not.toContain("ssn4");
  });

  test("offline does not stop, and saves the setting", async () => {
    await expect(accept("offline")).resolves.toBeDefined();
    const ready = await accept("offline", ["ssn"]);
    expect(ready.dataSpec.allowedBlankColumns).toEqual(["ssn"]);
  });

  /** Run the command itself over the input, answering its consent question
   * in advance, beside a configuration at `configFile`. */
  const runCommand = async (configFile: string, ...extra: string[]) => {
    const exit = captureProcessExit();
    const stdio = captureStdio();
    const { lines } = await captureFd3(() =>
      runToExit(() =>
        buildCli([
          "accept",
          "--identity=Agency B",
          "--consent-to-terms",
          "--no-record",
          `--config-file=${configFile}`,
          `--key-file=${path.join(dir, "accepted.key")}`,
          ...extra,
          input,
        ]).parseAsync(),
      ),
    );
    const code = exit.mock.calls.at(-1)?.[0];
    const stderr = stdio.stderrWrites.join("");
    stdio.restore();
    exit.mockRestore();
    return { code, stderr, events: lines };
  };
  const NO_EFFECT = "--allow-blank-column has no effect";

  test("the command writes the column into a new configuration, and says it has no effect on a kept one", async () => {
    const invitation = await encodeInvitation(sampleToken(FUTURE()));
    const written = path.join(dir, "new.yaml");
    const fresh = await runCommand(
      written,
      "--allow-blank-column=ssn",
      invitation,
    );
    expect(fresh.code).toBeUndefined();
    expect(YAML.parse(fs.readFileSync(written, "utf8"))).toMatchObject({
      allowed_blank_columns: ["ssn"],
    });
    expect(fresh.stderr).not.toContain(NO_EFFECT);

    fs.rmSync(path.join(dir, "accepted.key"));
    const kept = path.join(dir, "kept.yaml");
    saveConfig(kept, {
      connection: { channel: "filedrop", path: shared },
      linkageTerms: sampleTerms("Agency B"),
    });
    const over = await runCommand(kept, "--allow-blank-column=ssn", invitation);
    expect(over.code).toBeUndefined();
    expect(over.stderr).toContain(NO_EFFECT);
    expect(over.stderr).toContain(kept);
    expect(YAML.parse(fs.readFileSync(kept, "utf8"))).not.toHaveProperty(
      "allowed_blank_columns",
    );
    fs.rmSync(path.join(dir, "accepted.key"));
    const plain = await runCommand(kept, invitation);
    expect(plain.code).toBeUndefined();
    expect(plain.stderr).not.toContain(NO_EFFECT);
  });

  test("the command reports the blank column on the event stream", async () => {
    const { code, events } = await runCommand(
      path.join(dir, "new.yaml"),
      "--event-stream",
      platformFileUrl(shared).href,
      await encodeInvitation(sampleToken(FUTURE())),
    );
    expect(code).toBe(64);
    expect(events.at(-1)).toMatchObject({
      type: "error",
      cause: {
        kind: "matching-column-blank",
        columns: [{ name: "ssn", type: "ssn" }],
      },
    });
    expect(runOnlineBootstrap).not.toHaveBeenCalled();
  });

  test("online over a kept configuration, the step names that file's setting", async () => {
    saveConfig(options().configFile, {
      connection: { channel: "filedrop", path: shared },
      linkageTerms: sampleTerms("Agency A"),
    });
    const error = await errorOf(() => accept("online"));
    expect(failureRemedy(error)).toContain(
      "add it to allowed_blank_columns in alcove.yaml",
    );
  });

  test("refuses a name the input lacks", async () => {
    await expect(accept("offline", ["sns"])).rejects.toThrow(
      "names a column the input file does not have",
    );
  });
});
