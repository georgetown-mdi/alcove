import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import YAML from "yaml";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { serializeKeyFile } from "@alcove/session/keyFile";

import { buildCli } from "../../../src/cliParser";
import {
  defaultKeyFileFor,
  loadKeyFile,
  needsNoKeyFileFlag,
  useDefaultKeyFileFor,
} from "../../../src/keyFile";
import { captureProcessExit } from "../../exitCapture";
import { fakeVault } from "../../fakeVault";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";

const LINKAGE_TERMS = {
  version: "1.0.0",
  identity: "Test Party",
  date: "2025-01-01",
  algorithm: "psi",
  linkage_strategy: "cascade",
  output: { expects_output: true, share_with_partner: false },
  deduplicate: false,
  linkage_fields: [{ name: "ssn", type: "ssn" }],
  linkage_keys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

const WEBRTC_CONNECTION = {
  channel: "webrtc",
  server: { host: "peers.example.org" },
  role: "inviter",
  turn: [{ url: "turns:relay.example.org:443?transport=tcp" }],
  relay_registrar: {
    url: "https://relay.example.org:8443",
    exchange_id: "exchange-1",
  },
};

let root: string;
// The configuration's folder, and the working directory a run starts in.
let folder: string;
let workingDirectory: string;
let configFile: string;
let input: string;
let previousDirectory: string;

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "alcove-key-beside-config-")),
  );
  folder = path.join(root, "exchange");
  workingDirectory = path.join(root, "elsewhere");
  fs.mkdirSync(folder);
  fs.mkdirSync(workingDirectory);
  configFile = path.join(folder, "alcove.yaml");
  input = path.join(root, "input.csv");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,123456789\n",
  );
  previousDirectory = process.cwd();
  process.chdir(workingDirectory);
});

afterEach(() => {
  process.chdir(previousDirectory);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function writeConfig(extra: Record<string, unknown> = {}): void {
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection: WEBRTC_CONNECTION,
      linkage_terms: LINKAGE_TERMS,
      ...extra,
    }),
  );
}

function writeKey(keyFile: string): string {
  const contents = serializeKeyFile({ sharedSecret: generateSharedSecret() });
  fs.writeFileSync(keyFile, contents, { mode: 0o600 });
  return contents;
}

/** Run `alcove ARGS`, returning how it exited ("" for no exit) and stderr
 * and stdout together. */
async function run(
  args: readonly string[],
): Promise<{ exit: string; output: string }> {
  const printed: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...line: unknown[]) => {
    printed.push(line.map(String).join(" "));
  });
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([...args]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    exit,
    output: [...stdio.stderrWrites, ...stdio.stdoutWrites, ...printed].join(
      "\n",
    ),
  };
}

const besideConfiguration = (): string => path.join(folder, ".alcove.key");
const exportedName = (): string => path.join(folder, "alcove.key");
/** The warning where a `.alcove.key` and a different `alcove.key` are there. */
const unusedWarning = (): string =>
  `this run uses the key file ${besideConfiguration()}, not ` +
  `${exportedName()}, which is beside it and differs. If you meant that ` +
  "file, name it with --key-file; if you no longer need it, move it to " +
  "another folder.";
const inWorkingDirectory = (): string =>
  path.join(workingDirectory, ".alcove.key");

/** Each command that reads the key file, the arguments after its name, and
 * what it states where the key file is missing. */
const READERS: ReadonlyArray<{
  command: string;
  args: () => string[];
  missing: (tried: string) => string;
  keyStore?: boolean;
}> = [
  {
    command: "exchange",
    args: () => [input],
    missing: (tried) =>
      `There is no file at ${tried}.\nIf your key file is elsewhere, ` +
      "name it with --key-file",
  },
  {
    command: "terms update",
    args: () => [],
    missing: (tried) => `no key file at ${tried}.`,
  },
  {
    command: "terms apply",
    args: () => ["not-an-update"],
    missing: (tried) => `no key file at ${tried}.`,
  },
  {
    command: "relay enroll",
    args: () => [],
    missing: (tried) =>
      `There is no file at ${tried}.\nIf your key file is elsewhere, ` +
      "name it with --key-file",
  },
  {
    command: "relay check",
    args: () => [],
    missing: (tried) =>
      `There is no file at ${tried}.\nIf your key file is elsewhere, ` +
      "name it with --key-file",
  },
  {
    command: "config move-key",
    args: () => [],
    missing: (tried) =>
      `no key file is at ${tried}, so nothing was moved. If you already ` +
      "moved it, run 'alcove doctor key-store",
    keyStore: true,
  },
];

function writeReaderConfig(keyStore: boolean | undefined): void {
  if (keyStore !== true) {
    writeConfig();
    return;
  }
  fs.writeFileSync(path.join(folder, "sa-token"), "eyJfake-token\n");
  writeConfig({
    key_store: {
      backend: "vault",
      address: "https://vault.example.org:8200",
      path: "secret/data/alcove/exchange",
      auth: {
        method: "kubernetes",
        role: "alcove",
        service_account_token: "@sa-token",
      },
    },
  });
}

describe.each(READERS)(
  "$command reads the key file beside the configuration",
  ({ command, args, missing, keyStore }) => {
    test("with --config-file and no --key-file, not the working directory's", async () => {
      writeReaderConfig(keyStore);
      const unrelated = writeKey(inWorkingDirectory());
      const { exit, output } = await run([
        ...command.split(" "),
        "--config-file",
        configFile,
        ...args(),
      ]);
      expect(exit).toBe("exit:64");
      expect(output).toContain(missing(besideConfiguration()));
      expect(fs.readFileSync(inWorkingDirectory(), "utf8")).toBe(unrelated);
    });

    test("without --config-file, in the working directory", async () => {
      writeReaderConfig(keyStore);
      process.chdir(folder);
      const { exit, output } = await run([...command.split(" "), ...args()]);
      expect(exit).toBe("exit:64");
      expect(output).toContain(missing(besideConfiguration()));
    });

    test("with a relative --key-file, from the working directory", async () => {
      writeReaderConfig(keyStore);
      const { exit, output } = await run([
        ...command.split(" "),
        "--config-file",
        configFile,
        "--key-file",
        "keys/.alcove.key",
        ...args(),
      ]);
      expect(exit).toBe("exit:64");
      expect(output).toContain(
        missing(path.join(workingDirectory, "keys", ".alcove.key")),
      );
    });
  },
);

// A file that is not a key file, so a command that reads it names it.
const NOT_A_KEY = "not a key file\n";

describe.each([
  ...READERS,
  { command: "check", args: () => [], keyStore: false },
])(
  "$command without --key-file, by what is beside the configuration",
  ({ command, args, keyStore }) => {
    const readKey = (): Promise<{ output: string }> =>
      run([...command.split(" "), "--config-file", configFile, ...args()]);

    test("reads an alcove.key where no .alcove.key is there", async () => {
      writeReaderConfig(keyStore);
      fs.writeFileSync(exportedName(), NOT_A_KEY);
      const { output } = await readKey();
      expect(output).toContain(exportedName());
      expect(output).not.toContain(besideConfiguration());
    });

    test("reads the .alcove.key where both are there", async () => {
      writeReaderConfig(keyStore);
      fs.writeFileSync(besideConfiguration(), NOT_A_KEY);
      writeKey(exportedName());
      const { output } = await readKey();
      expect(output).toContain(besideConfiguration());
      expect(output.replace(unusedWarning(), "")).not.toContain(exportedName());
    });
  },
);

describe("defaultKeyFileFor", () => {
  test("names a file for a configuration in the working directory", () => {
    expect(defaultKeyFileFor("./alcove.yaml")).toBe("./.alcove.key");
    fs.writeFileSync("alcove.key", NOT_A_KEY);
    expect(defaultKeyFileFor("./alcove.yaml")).toBe("./alcove.key");
    fs.writeFileSync(".alcove.key", NOT_A_KEY);
    expect(defaultKeyFileFor("./alcove.yaml")).toBe("./.alcove.key");
  });

  test("tries no other name and no other folder", () => {
    for (const name of ["Alcove.key.json", "alcove.key.bak", "exchange.key"])
      fs.writeFileSync(path.join(folder, name), NOT_A_KEY);
    fs.writeFileSync(path.join(workingDirectory, "alcove.key"), NOT_A_KEY);
    expect(defaultKeyFileFor(configFile)).toBe(besideConfiguration());
  });

  test.skipIf(process.platform === "win32")(
    "takes a .alcove.key that is a link to a missing file as there",
    () => {
      fs.symlinkSync(path.join(folder, "gone"), besideConfiguration());
      fs.writeFileSync(exportedName(), NOT_A_KEY);
      expect(defaultKeyFileFor(configFile)).toBe(besideConfiguration());
    },
  );
});

test("a printed command leaves out --key-file only for the .alcove.key beside its configuration", () => {
  expect(needsNoKeyFileFlag(configFile, besideConfiguration())).toBe(true);
  expect(needsNoKeyFileFlag("./alcove.yaml", "./.alcove.key")).toBe(true);
  writeKey(exportedName());
  expect(needsNoKeyFileFlag(configFile, exportedName())).toBe(false);
  expect(needsNoKeyFileFlag(configFile, inWorkingDirectory())).toBe(false);
});

test("a --key-file is used over an alcove.key beside the configuration", async () => {
  writeConfig();
  writeKey(exportedName());
  const { exit, output } = await run([
    "exchange",
    "--config-file",
    configFile,
    "--key-file",
    besideConfiguration(),
    input,
  ]);
  expect(exit).toBe("exit:64");
  expect(output).toContain(`There is no file at ${besideConfiguration()}.`);
});

describe("a command that writes a new key file", () => {
  async function invite(extra: readonly string[]) {
    return run([
      "invite",
      input,
      "--identity",
      "Agency A",
      "--no-record",
      ...extra,
    ]);
  }

  async function accept(extra: readonly string[]) {
    return run([
      "accept",
      await encodeInvitation(sampleToken(FUTURE())),
      input,
      "--identity",
      "Agency B",
      "--consent-to-terms",
      "--no-record",
      ...extra,
    ]);
  }

  test.each([
    ["invite", invite],
    ["accept", accept],
  ])(
    "%s with --config-file and no --key-file writes it beside the configuration",
    async (_name, write) => {
      const { exit } = await write(["--config-file", configFile]);
      expect(exit).toBe("");
      expect(loadKeyFile(besideConfiguration())).toBeDefined();
      expect(fs.existsSync(inWorkingDirectory())).toBe(false);
    },
  );

  test.each([
    ["invite", invite],
    ["accept", accept],
  ])(
    "%s refuses, writing nothing, where an alcove.key is there",
    async (_name, write) => {
      const kept = writeKey(exportedName());
      const { exit, output } = await write(["--config-file", configFile]);
      expect(exit).toBe("exit:64");
      expect(output).toContain(exportedName());
      expect(fs.readFileSync(exportedName(), "utf8")).toBe(kept);
      expect(fs.readdirSync(folder)).toEqual(["alcove.key"]);
    },
  );

  test.each([
    ["invite", invite],
    ["accept", accept],
  ])(
    "%s without --config-file writes it in the working directory",
    async (_name, write) => {
      const { exit } = await write([]);
      expect(exit).toBe("");
      expect(loadKeyFile(inWorkingDirectory())).toBeDefined();
    },
  );
});

describe("a key file only in the working directory", () => {
  const pointer = (): string =>
    `there is no key file beside the configuration file ${configFile}, at ` +
    `${besideConfiguration()}. The working directory holds ` +
    `${inWorkingDirectory()}, which earlier releases used. If you meant ` +
    "that file, name it with --key-file, or move it beside the " +
    "configuration file.";

  test.each(["exchange", "terms update", "relay check"])(
    "%s refuses the missing key file and names the working directory's",
    async (command) => {
      const reader = READERS.find((entry) => entry.command === command)!;
      writeConfig();
      writeKey(inWorkingDirectory());
      const { exit, output } = await run([
        ...command.split(" "),
        "--config-file",
        configFile,
        ...reader.args(),
      ]);
      expect(exit).toBe("exit:64");
      expect(output).toContain(reader.missing(besideConfiguration()));
      expect(output.split(pointer())).toHaveLength(2);
      expect(output.indexOf(pointer())).toBeLessThan(
        output.indexOf(reader.missing(besideConfiguration())),
      );
    },
  );

  test("invite writes the key file beside the configuration without the pointer", async () => {
    writeKey(inWorkingDirectory());
    const { exit, output } = await run([
      "invite",
      input,
      "--identity",
      "Agency A",
      "--no-record",
      "--config-file",
      configFile,
    ]);
    expect(exit).toBe("");
    expect(output).not.toContain("there is no key file beside");
    expect(loadKeyFile(besideConfiguration())).toBeDefined();
  });
});

describe("a .alcove.key and an alcove.key both beside the configuration", () => {
  test.each([
    ["exchange", true],
    ["exchange", false],
    ["terms apply", true],
  ])(
    "%s warns of it once, naming the one used, with --config-file given: %s",
    async (command, named) => {
      const reader = READERS.find((entry) => entry.command === command)!;
      writeConfig();
      fs.writeFileSync(besideConfiguration(), NOT_A_KEY);
      const unused = writeKey(exportedName());
      if (!named) process.chdir(folder);
      const { output } = await run([
        ...command.split(" "),
        ...(named ? ["--config-file", configFile] : []),
        ...reader.args(),
      ]);
      expect(output.split(unusedWarning())).toHaveLength(2);
      const [secret] = /[\w-]{43}/.exec(unused)!;
      expect(secret).toBeTruthy();
      expect(output).not.toContain(secret);
    },
  );

  test("is not warned of where the two hold the same key, nor once the run saves its next one", () => {
    const contents = writeKey(besideConfiguration());
    fs.writeFileSync(exportedName(), contents);
    const stdio = captureStdio();
    try {
      const keyFile = useDefaultKeyFileFor(configFile);
      loadKeyFile(keyFile);
      writeKey(besideConfiguration());
      loadKeyFile(keyFile);
    } finally {
      stdio.restore();
    }
    expect(stdio.stderrWrites.join("")).not.toContain("this run uses");
  });

  const posix = process.platform !== "win32";
  // Root reads a file whatever its mode.
  const modesApply = posix && process.getuid?.() !== 0;

  test.each<[string, () => void]>([
    ...(modesApply
      ? [
          [
            "an unreadable file",
            () => fs.writeFileSync(exportedName(), "x", { mode: 0o000 }),
          ] satisfies [string, () => void],
        ]
      : []),
    ...(posix
      ? [
          [
            "a named pipe",
            () => execFileSync("mkfifo", [exportedName()]),
          ] satisfies [string, () => void],
        ]
      : []),
    ["a folder", () => fs.mkdirSync(exportedName())],
    [
      "a file of one size with it, over a key file's",
      () => {
        fs.writeFileSync(besideConfiguration(), "a".repeat(10_001));
        fs.writeFileSync(exportedName(), "b".repeat(10_001));
      },
    ],
  ])("is not warned of where the alcove.key is %s", (_name, put) => {
    writeKey(besideConfiguration());
    put();
    const stdio = captureStdio();
    try {
      expect(useDefaultKeyFileFor(configFile)).toBe(besideConfiguration());
    } finally {
      stdio.restore();
    }
    expect(stdio.stderrWrites.join("")).not.toContain("this run uses");
  });

  test("is not warned of where --key-file names the .alcove.key", async () => {
    writeConfig();
    fs.writeFileSync(besideConfiguration(), NOT_A_KEY);
    writeKey(exportedName());
    const { output } = await run([
      "terms",
      "apply",
      "--config-file",
      configFile,
      "--key-file",
      besideConfiguration(),
      "not-an-update",
    ]);
    expect(output).not.toContain(exportedName());
  });
});

describe("a key file both beside the configuration and in the working directory", () => {
  test("is warned of once, naming both, and the one beside the configuration is used", async () => {
    const vault = fakeVault();
    vi.stubGlobal("fetch", vault.fetch);
    fs.writeFileSync(path.join(folder, "sa-token"), "eyJfake-token\n");
    writeConfig({
      key_store: {
        backend: "vault",
        address: vault.address,
        path: vault.path,
        auth: {
          method: "kubernetes",
          role: vault.role,
          service_account_token: "@sa-token",
        },
      },
    });
    const beside = writeKey(besideConfiguration());
    const unrelated = writeKey(inWorkingDirectory());
    const { exit, output } = await run([
      "config",
      "move-key",
      "--config-file",
      configFile,
    ]);
    expect(exit).toBe("");
    const warning =
      `this run uses the key file ${besideConfiguration()}, beside the ` +
      `configuration file ${configFile}. Earlier releases used ` +
      `${inWorkingDirectory()}, a different key file in the working ` +
      "directory. If you meant that file, name it with --key-file.";
    expect(output.split(warning)).toHaveLength(2);
    expect(vault.stored()).toBe(beside);
    expect(fs.existsSync(besideConfiguration())).toBe(false);
    expect(fs.readFileSync(inWorkingDirectory(), "utf8")).toBe(unrelated);
  });

  test("is warned of where the one beside the configuration is an alcove.key", async () => {
    writeConfig();
    writeKey(exportedName());
    writeKey(inWorkingDirectory());
    const { output } = await run([
      "terms",
      "apply",
      "--config-file",
      configFile,
      "not-an-update",
    ]);
    expect(output).toContain(
      `this run uses the key file ${exportedName()}, beside the ` +
        `configuration file ${configFile}. Earlier releases used ` +
        `${inWorkingDirectory()}, a different key file`,
    );
  });

  test.each([
    ["different files", false, 1],
    ["one file", true, 0],
  ])(
    "is warned of by a command reading it where the two are %s",
    async (_name, sameFolder, warnings) => {
      writeConfig();
      writeKey(besideConfiguration());
      if (sameFolder) process.chdir(folder);
      else writeKey(inWorkingDirectory());
      const { output } = await run([
        "terms",
        "apply",
        "--config-file",
        configFile,
        "not-an-update",
      ]);
      expect(output.split("Earlier releases used")).toHaveLength(warnings + 1);
    },
  );
});
