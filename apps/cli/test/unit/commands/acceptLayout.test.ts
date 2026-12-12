import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { encodeInvitation } from "@alcove/core";
import type { ConnectionEndpoint, InvitationToken } from "@alcove/core";

import { buildCli } from "../../../src/cliParser";
import { parseSensitiveYaml } from "../../../src/sensitiveFile";
import { captureProcessExit } from "../../exitCapture";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import { pathAsDisplayed, platformFileUrl } from "../../platformPaths";

// The configuration an online `alcove accept --no-run` writes, for each kind
// of URL crossed with each kind of invitation: whose folder layout governs,
// and the retain mode the invitation puts the acceptor in, which the offline
// form writes too.

const URL_FOLDER_FOR_BOTH =
  "this acceptance uses the folder your URL names for both";

/** The whole line, for the folders this party reads from and writes to. */
function urlFolderForBoth(readFrom: string, writeTo: string): string {
  return (
    `the invitation names a folder for you to read from, "${readFrom}", ` +
    `and one for you to write to, "${writeTo}"; ${URL_FOLDER_FOR_BOTH}. To ` +
    `use separate folders, name your path to "${readFrom}" in the URL and ` +
    `pass --retain-files --outbound-path=<YOUR PATH TO "${writeTo}">.`
  );
}

const UNADOPTED_PAIR_REFUSED = "one folder for both cannot meet your partner's";

/** The refusal of a pair the URL does not adopt: exit 64, both folders and
 * the arguments named, and nothing written. */
function expectUnadoptedPairRefused(
  exit: string,
  stderr: string,
  readFrom: string,
  writeTo: string,
): void {
  expect(exit).toBe("exit:64");
  expect(stderr).toContain(
    `the invitation names a folder for you to read from, "${readFrom}", ` +
      `and one for you to write to, "${writeTo}"; ${UNADOPTED_PAIR_REFUSED}. ` +
      `Run again naming your path to "${readFrom}" in the URL, with ` +
      `--retain-files --outbound-path=<YOUR PATH TO "${writeTo}">.`,
  );
  expect(stderr).not.toContain(URL_FOLDER_FOR_BOTH);
  expect(fs.existsSync(configFile)).toBe(false);
  expect(fs.existsSync(keyFile)).toBe(false);
}

const RETAIN_OVERRIDE_TAIL =
  "no effect on this acceptance: the invitation keeps its exchange files, " +
  "so retain_files, lockless_rendezvous, and timestamp_in_filename are on.";

const RETAIN_TRIO = {
  retain_files: true,
  lockless_rendezvous: true,
  timestamp_in_filename: true,
};

const SERVER_HOST = "sftp.example.org";
const SERVER_PORT = 2222;

let dir: string;
let share: string;
let configFile: string;
let keyFile: string;
let input: string;
let privateKey: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-accept-layout-"));
  share = path.join(dir, "share");
  fs.mkdirSync(share);
  configFile = path.join(dir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  input = path.join(dir, "input.csv");
  privateKey = path.join(dir, "id_alcove");
  fs.writeFileSync(
    input,
    "first_name,last_name,dob,ssn\nAlice,Smith,1990-01-02,123456789\n",
  );
  fs.writeFileSync(privateKey, "not a real key\n");
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

type UrlKind =
  "file" | "sftp, the invitation's server" | "sftp, another server";

function urlArguments(kind: UrlKind): string[] {
  switch (kind) {
    case "file":
      return [platformFileUrl(share).href];
    case "sftp, the invitation's server":
      return [
        `--server-private-key=@${privateKey}`,
        `sftp://agency-b@${SERVER_HOST}:${SERVER_PORT}/home/b`,
      ];
    case "sftp, another server":
      return [
        `--server-private-key=@${privateKey}`,
        `sftp://agency-b@other.example.org:${SERVER_PORT}/home/b`,
      ];
  }
}

/** The folder fields the URL alone puts on the written connection. */
function urlLayout(kind: UrlKind): Record<string, unknown> {
  return kind === "file" ? { path: share } : { server: { path: "/home/b" } };
}

async function acceptOnline(
  token: InvitationToken,
  url: UrlKind,
  flags: readonly string[] = [],
): Promise<{ exit: string; stderr: string }> {
  return runAccept(token, [...flags, ...urlArguments(url)]);
}

async function runAccept(
  token: InvitationToken,
  leading: readonly string[],
): Promise<{ exit: string; stderr: string }> {
  const invitationPath = path.join(dir, "invitation");
  fs.writeFileSync(invitationPath, await encodeInvitation(token));
  const consoleErrors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    consoleErrors.push(parts.map(String).join(" "));
  });
  const exitSpy = captureProcessExit();
  const stdio = captureStdio();
  let exit = "";
  try {
    await buildCli([
      "accept",
      "--consent-to-terms",
      "--no-run",
      `--config-file=${configFile}`,
      `--key-file=${keyFile}`,
      "--identity=Agency B",
      ...leading,
      `@${invitationPath}`,
      input,
    ]).parseAsync();
  } catch (err) {
    exit = err instanceof Error ? err.message : String(err);
  } finally {
    stdio.restore();
    exitSpy.mockRestore();
  }
  return {
    exit,
    stderr: [...stdio.stderrWrites, ...consoleErrors].join("\n"),
  };
}

function writtenConnection(): Record<string, unknown> {
  const written = parseSensitiveYaml(
    fs.readFileSync(configFile, "utf8"),
    "test configuration",
  ) as { connection: Record<string, unknown> };
  return written.connection;
}

/** The folder fields and options of the written connection. */
function writtenLayout(): Record<string, unknown> {
  const connection = writtenConnection();
  const pick = (block: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
      ["path", "inbound_path", "outbound_path"]
        .filter((key) => block[key] !== undefined)
        .map((key) => [key, block[key]]),
    );
  const server = connection["server"] as Record<string, unknown> | undefined;
  return {
    ...(server !== undefined ? { server: pick(server) } : pick(connection)),
    ...(connection["options"] !== undefined
      ? { options: connection["options"] }
      : {}),
  };
}

const SINGLE_SFTP: ConnectionEndpoint = {
  channel: "sftp",
  host: SERVER_HOST,
  port: SERVER_PORT,
  path: "/drop",
};

const SPLIT_SFTP: ConnectionEndpoint = {
  channel: "sftp",
  host: SERVER_HOST,
  port: SERVER_PORT,
  inboundPath: "/exchange/inviter-in",
  outboundPath: "/exchange/inviter-out",
};

const URL_KINDS: readonly UrlKind[] = [
  "file",
  "sftp, the invitation's server",
  "sftp, another server",
];

describe("an sftp invitation naming one directory", () => {
  test.each(URL_KINDS)(
    "on a %s URL, the URL's directory, with no retain mode undeclared",
    async (url) => {
      const { exit, stderr } = await acceptOnline(
        sampleToken(FUTURE(), SINGLE_SFTP),
        url,
      );
      expect(exit).toBe("");
      expect(writtenLayout()).toEqual(urlLayout(url));
      expect(stderr).not.toContain(URL_FOLDER_FOR_BOTH);
    },
  );

  test.each(URL_KINDS)(
    "on a %s URL, the URL's directory in the retain mode the inviter declares",
    async (url) => {
      const { exit } = await acceptOnline(
        { ...sampleToken(FUTURE(), SINGLE_SFTP), inviterRetainsFiles: true },
        url,
      );
      expect(exit).toBe("");
      expect(writtenLayout()).toEqual({
        ...urlLayout(url),
        options: RETAIN_TRIO,
      });
    },
  );
});

describe("an sftp invitation naming separate directories", () => {
  const token = (): InvitationToken => ({
    ...sampleToken(FUTURE(), SPLIT_SFTP),
    inviterRetainsFiles: true,
  });

  test("on an sftp URL naming its server, the mirrored pair", async () => {
    const { exit, stderr } = await acceptOnline(
      token(),
      "sftp, the invitation's server",
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({
      server: {
        inbound_path: "/exchange/inviter-out",
        outbound_path: "/exchange/inviter-in",
      },
      options: RETAIN_TRIO,
    });
    expect(stderr).not.toContain(URL_FOLDER_FOR_BOTH);
  });

  test.each(["file", "sftp, another server"] as const)(
    "on a %s URL, refused naming both directories, and nothing written",
    async (url) => {
      const { exit, stderr } = await acceptOnline(token(), url);
      expectUnadoptedPairRefused(
        exit,
        stderr,
        "/exchange/inviter-out",
        "/exchange/inviter-in",
      );
    },
  );

  test("on an sftp URL naming its server in another case, the mirrored pair and the relay", async () => {
    const relayUrl = "wss://relay.example.org/sftp";
    const { exit, stderr } = await acceptOnline(
      {
        ...token(),
        connectionEndpoint: {
          ...SPLIT_SFTP,
          host: "SFTP.Example.org",
          relayUrl,
        },
      },
      "sftp, the invitation's server",
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({
      server: {
        inbound_path: "/exchange/inviter-out",
        outbound_path: "/exchange/inviter-in",
      },
      options: RETAIN_TRIO,
    });
    expect(writtenConnection()["sftp_relay"]).toBe(relayUrl);
    expect(stderr).not.toContain(URL_FOLDER_FOR_BOTH);
  });

  test("names the invitation's folders escaped", async () => {
    const { exit, stderr } = await acceptOnline(
      {
        ...token(),
        connectionEndpoint: {
          ...SPLIT_SFTP,
          inboundPath: "/in\u001b[2J",
          outboundPath: "/out",
        },
      },
      "file",
    );
    expect(exit).toBe("exit:64");
    expect(stderr).not.toContain("\u001b");
    expect(stderr).toContain('write to, "/in\\x1b[2J"');
  });

  test("on a URL on the same host but another port, refused", async () => {
    const { exit, stderr } = await acceptOnline(
      { ...token(), connectionEndpoint: { ...SPLIT_SFTP, port: 22 } },
      "sftp, the invitation's server",
    );
    expectUnadoptedPairRefused(
      exit,
      stderr,
      "/exchange/inviter-out",
      "/exchange/inviter-in",
    );
  });

  test.each(URL_KINDS)(
    "on a %s URL, --outbound-path names this party's own pair",
    async (url) => {
      const outbound =
        url === "file" ? path.join(dir, "outbound") : "/home/b-out";
      if (url === "file") fs.mkdirSync(outbound);
      const { exit } = await acceptOnline(token(), url, [
        "--retain-files",
        `--outbound-path=${outbound}`,
      ]);
      expect(exit).toBe("");
      const layout = writtenLayout();
      const folders =
        url === "file" ? layout : (layout["server"] as Record<string, unknown>);
      expect(folders["inbound_path"]).toBe(url === "file" ? share : "/home/b");
      expect(folders["outbound_path"]).toBe(outbound);
    },
  );
});

describe("--keep-url-folder", () => {
  const token = (): InvitationToken => ({
    ...sampleToken(FUTURE(), SPLIT_SFTP),
    inviterRetainsFiles: true,
  });

  test("on an sftp URL naming the invitation's server, the URL's directory for both and one line saying so", async () => {
    const { exit, stderr } = await acceptOnline(
      token(),
      "sftp, the invitation's server",
      ["--keep-url-folder"],
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({
      server: { path: "/home/b" },
      options: RETAIN_TRIO,
    });
    expect(stderr.split(URL_FOLDER_FOR_BOTH)).toHaveLength(2);
    expect(stderr).toContain(
      urlFolderForBoth("/exchange/inviter-out", "/exchange/inviter-in"),
    );
  });

  test("on a file URL holding the invitation's pair, the URL's folder for both", async () => {
    const fromInviter = path.join(share, "from-inviter");
    const toInviter = path.join(share, "to-inviter");
    fs.mkdirSync(fromInviter);
    fs.mkdirSync(toInviter);
    const { exit, stderr } = await acceptOnline(
      {
        ...sampleToken(FUTURE(), {
          channel: "filedrop",
          inboundPath: fromInviter,
          outboundPath: toInviter,
        }),
        inviterRetainsFiles: true,
      },
      "file",
      ["--keep-url-folder"],
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({ path: share, options: RETAIN_TRIO });
    expect(stderr.split(URL_FOLDER_FOR_BOTH)).toHaveLength(2);
  });

  test.each(URL_KINDS)(
    "on a %s URL and an invitation naming one directory, the URL's directory and no line",
    async (url) => {
      const { exit, stderr } = await acceptOnline(
        sampleToken(FUTURE(), SINGLE_SFTP),
        url,
        ["--keep-url-folder"],
      );
      expect(exit).toBe("");
      expect(writtenLayout()).toEqual(urlLayout(url));
      expect(stderr).not.toContain(URL_FOLDER_FOR_BOTH);
    },
  );

  test("with --outbound-path is refused and writes nothing", async () => {
    const { exit, stderr } = await acceptOnline(
      token(),
      "sftp, the invitation's server",
      ["--keep-url-folder", "--retain-files", "--outbound-path=/home/b-out"],
    );
    expect(exit).toBe("exit:64");
    expect(stderr).toContain(
      "--keep-url-folder and --outbound-path cannot be used together",
    );
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(keyFile)).toBe(false);
  });

  test("offline is reported ignored", async () => {
    const { exit, stderr } = await runAccept(
      sampleToken(FUTURE(), SINGLE_SFTP),
      ["--keep-url-folder"],
    );
    expect(exit).toBe("");
    expect(stderr).toMatch(
      /\[INFO\][^\n]*--keep-url-folder has no effect on this acceptance/,
    );
  });
});

describe("an invitation naming no connection", () => {
  test.each(URL_KINDS)(
    "on a %s URL, the URL's directory, in retain mode only where declared",
    async (url) => {
      const silent = await acceptOnline(sampleToken(FUTURE()), url);
      expect(silent.exit).toBe("");
      expect(writtenLayout()).toEqual(urlLayout(url));
      fs.rmSync(configFile);
      fs.rmSync(keyFile);

      const declaring = await acceptOnline(
        { ...sampleToken(FUTURE()), inviterRetainsFiles: true },
        url,
      );
      expect(declaring.exit).toBe("");
      expect(writtenLayout()).toEqual({
        ...urlLayout(url),
        options: RETAIN_TRIO,
      });
      expect(declaring.stderr).not.toContain(URL_FOLDER_FOR_BOTH);
    },
  );
});

describe("a shared-folder invitation naming separate folders", () => {
  const splitToken = (inboundPath: string, outboundPath: string) => ({
    ...sampleToken(FUTURE(), {
      channel: "filedrop",
      inboundPath,
      outboundPath,
    }),
    inviterRetainsFiles: true,
  });

  test("by folder name, as alcove invite names them: refused", async () => {
    const { exit, stderr } = await acceptOnline(
      splitToken("to-agency-a", "to-agency-b"),
      "file",
    );
    expectUnadoptedPairRefused(exit, stderr, "to-agency-b", "to-agency-a");
  });

  test.skipIf(process.platform === "win32" || !isMainThread)(
    "by network or drive paths, run from inside the URL's folder: refused",
    async () => {
      const previousCwd = process.cwd();
      process.chdir(share);
      try {
        const { exit, stderr } = await acceptOnline(
          splitToken("\\\\host\\share\\in", "C:\\share\\out"),
          "file",
        );
        expect(exit).toBe("exit:64");
        expect(stderr).toContain(UNADOPTED_PAIR_REFUSED);
        expect(fs.existsSync(configFile)).toBe(false);
      } finally {
        process.chdir(previousCwd);
      }
    },
  );

  test("by paths inside the URL's folder: the mirrored pair", async () => {
    const fromInviter = path.join(share, "from-inviter");
    const toInviter = path.join(share, "to-inviter");
    fs.mkdirSync(fromInviter);
    fs.mkdirSync(toInviter);
    const { exit, stderr } = await acceptOnline(
      splitToken(fromInviter, toInviter),
      "file",
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({
      inbound_path: toInviter,
      outbound_path: fromInviter,
      options: RETAIN_TRIO,
    });
    expect(stderr).not.toContain(URL_FOLDER_FOR_BOTH);
  });

  test.each([
    ["both outside it", () => [`${dir}${path.sep}in`, `${dir}${path.sep}out`]],
    ["one outside it", () => [`${share}${path.sep}in`, `${dir}${path.sep}out`]],
    [
      "one leaving it by ..",
      () => [`${share}${path.sep}in`, `${share}${path.sep}..${path.sep}out`],
    ],
  ] as const)("by paths %s: refused", async (_label, folders) => {
    const [inbound, outbound] = folders();
    const { exit, stderr } = await acceptOnline(
      splitToken(inbound, outbound),
      "file",
    );
    expectUnadoptedPairRefused(
      exit,
      stderr,
      pathAsDisplayed(outbound),
      pathAsDisplayed(inbound),
    );
  });

  test("on an sftp URL: refused", async () => {
    const { exit, stderr } = await acceptOnline(
      splitToken("to-agency-a", "to-agency-b"),
      "sftp, the invitation's server",
    );
    expectUnadoptedPairRefused(exit, stderr, "to-agency-b", "to-agency-a");
  });

  test("by folder name, with --keep-url-folder: the URL's folder for both and one line saying so", async () => {
    const { exit, stderr } = await acceptOnline(
      splitToken("to-agency-a", "to-agency-b"),
      "file",
      ["--keep-url-folder"],
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({ path: share, options: RETAIN_TRIO });
    expect(stderr).toContain(urlFolderForBoth("to-agency-b", "to-agency-a"));
  });
});

describe("--outbound-path against an invitation naming one folder", () => {
  const SINGLE_FILEDROP: ConnectionEndpoint = {
    channel: "filedrop",
    path: "agency-exchange",
  };

  test.each([
    ["an sftp invitation", "sftp, another server", SINGLE_SFTP, '"/drop"'],
    [
      "an sftp invitation naming no directory",
      "sftp, the invitation's server",
      { channel: "sftp", host: SERVER_HOST, port: SERVER_PORT },
      "that folder",
    ],
    [
      "a shared-folder invitation",
      "file",
      SINGLE_FILEDROP,
      '"agency-exchange"',
    ],
  ] as const)(
    "of %s without retain mode, on a %s URL: refused, and nothing written",
    async (_label, url, endpoint, named) => {
      const outbound =
        url === "file" ? path.join(dir, "outbound") : "/home/b-out";
      if (url === "file") fs.mkdirSync(outbound);
      const { exit, stderr } = await acceptOnline(
        sampleToken(FUTURE(), endpoint),
        url,
        ["--retain-files", `--outbound-path=${outbound}`],
      );
      expect(exit).toBe("exit:64");
      expect(stderr).toContain(
        "--outbound-path needs retain mode on both sides, and this " +
          "invitation names one folder",
      );
      expect(stderr).toContain(`naming your path to ${named} in the URL`);
      expect(fs.existsSync(configFile)).toBe(false);
      expect(fs.existsSync(keyFile)).toBe(false);
    },
  );

  test("of an invitation declaring retain mode: this party's own pair", async () => {
    const outbound = path.join(dir, "outbound");
    fs.mkdirSync(outbound);
    const { exit } = await acceptOnline(
      { ...sampleToken(FUTURE(), SINGLE_FILEDROP), inviterRetainsFiles: true },
      "file",
      ["--retain-files", `--outbound-path=${outbound}`],
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({
      inbound_path: share,
      outbound_path: outbound,
      options: RETAIN_TRIO,
    });
  });

  test("of an invitation naming no connection: this party's own pair", async () => {
    const outbound = path.join(dir, "outbound");
    fs.mkdirSync(outbound);
    const { exit } = await acceptOnline(sampleToken(FUTURE()), "file", [
      "--retain-files",
      `--outbound-path=${outbound}`,
    ]);
    expect(exit).toBe("");
    expect(writtenLayout()).toMatchObject({
      inbound_path: share,
      outbound_path: outbound,
    });
  });
});

describe("an offline acceptance", () => {
  test.each([
    ["an sftp invitation naming one directory", SINGLE_SFTP, []],
    [
      "a shared-folder invitation naming one folder",
      { channel: "filedrop", path: "agency-exchange" },
      [],
    ],
    [
      "a shared-folder invitation, with --folder-path",
      { channel: "filedrop", path: "agency-exchange" },
      ["--folder-path=SHARE"],
    ],
    ["an invitation naming no connection", undefined, []],
  ] as const)(
    "of %s writes the retain mode the inviter declares, and only then",
    async (_label, endpoint, flags) => {
      const leading = flags.map((flag) => flag.replace("SHARE", share));
      const silent = await runAccept(sampleToken(FUTURE(), endpoint), leading);
      expect(silent.exit).toBe("");
      expect(writtenLayout()["options"]).toBeUndefined();
      fs.rmSync(configFile);
      fs.rmSync(keyFile);

      const declaring = await runAccept(
        { ...sampleToken(FUTURE(), endpoint), inviterRetainsFiles: true },
        leading,
      );
      expect(declaring.exit).toBe("");
      expect(writtenLayout()["options"]).toEqual(RETAIN_TRIO);
    },
  );
});

describe("a --no- retain-mode flag the invitation's retain mode turns back on", () => {
  const declaring = (): InvitationToken => ({
    ...sampleToken(FUTURE(), SINGLE_SFTP),
    inviterRetainsFiles: true,
  });
  const forms = [
    [
      "online",
      (flags: readonly string[]) => urlArguments("file").concat(flags),
    ],
    ["offline", (flags: readonly string[]) => [...flags]],
  ] as const;

  test.each(forms)("%s: one line names each flag", async (_form, leading) => {
    const { exit, stderr } = await runAccept(
      declaring(),
      leading([
        "--no-retain-files",
        "--no-lockless-rendezvous",
        "--no-timestamp-in-filename",
      ]),
    );
    expect(exit).toBe("");
    expect(writtenLayout()["options"]).toEqual(RETAIN_TRIO);
    const line =
      "--no-lockless-rendezvous, --no-timestamp-in-filename, and " +
      `--no-retain-files have ${RETAIN_OVERRIDE_TAIL}`;
    expect(stderr.split(line)).toHaveLength(2);
  });

  test.each(forms)("%s: one flag", async (_form, leading) => {
    const { exit, stderr } = await runAccept(
      declaring(),
      leading(["--no-retain-files"]),
    );
    expect(exit).toBe("");
    expect(stderr).toMatch(
      /\[WARN\][^\n]*--no-retain-files has no effect on this acceptance/,
    );
  });

  test.each(forms)(
    "%s: no line where no flag was passed",
    async (_form, leading) => {
      const { exit, stderr } = await runAccept(declaring(), leading([]));
      expect(exit).toBe("");
      expect(writtenLayout()["options"]).toEqual(RETAIN_TRIO);
      expect(stderr).not.toContain(RETAIN_OVERRIDE_TAIL);
    },
  );

  test.each(forms)(
    "%s: no line where the invitation keeps nothing",
    async (_form, leading) => {
      const { exit, stderr } = await runAccept(
        sampleToken(FUTURE(), SINGLE_SFTP),
        leading(["--no-retain-files"]),
      );
      expect(exit).toBe("");
      expect(stderr).not.toContain(RETAIN_OVERRIDE_TAIL);
    },
  );
});

describe("--retain-files on an offline acceptance", () => {
  const OPENING = "--retain-files has no effect on this acceptance: ";
  const KEEPS_FILES =
    "the invitation keeps its exchange files, so retain_files, " +
    "lockless_rendezvous, and timestamp_in_filename are on.";
  const DOES_NOT_KEEP =
    "the invitation does not keep its exchange files, and both parties " +
    "must run the same retain mode, so the configuration is written " +
    "without it. Ask your partner for an invitation that keeps its " +
    "exchange files.";
  const LEGACY_REMEDY = "Set it under connection.options";

  test("an invitation that keeps its files: the flag is already on", async () => {
    const { exit, stderr } = await runAccept(
      { ...sampleToken(FUTURE(), SINGLE_SFTP), inviterRetainsFiles: true },
      ["--retain-files"],
    );
    expect(exit).toBe("");
    expect(stderr).toContain(`${OPENING}${KEEPS_FILES}`);
    expect(stderr).not.toContain(LEGACY_REMEDY);
    expect(writtenLayout()["options"]).toEqual(RETAIN_TRIO);
  });

  test("a split pair keeps its files whatever the token's flag", async () => {
    const { exit, stderr } = await runAccept(
      { ...sampleToken(FUTURE(), SPLIT_SFTP), inviterRetainsFiles: true },
      ["--retain-files"],
    );
    expect(exit).toBe("");
    expect(stderr).toContain(`${OPENING}${KEEPS_FILES}`);
  });

  test("an invitation that keeps nothing: the configuration is written without retain mode", async () => {
    const { exit, stderr } = await runAccept(
      sampleToken(FUTURE(), SINGLE_SFTP),
      ["--retain-files"],
    );
    expect(exit).toBe("");
    expect(stderr).toContain(`${OPENING}${DOES_NOT_KEEP}`);
    expect(stderr).not.toContain(LEGACY_REMEDY);
    expect(writtenLayout()["options"]).toBeUndefined();
  });

  test("a webrtc invitation has no exchange files to keep", async () => {
    const { exit, stderr } = await runAccept(
      sampleToken(FUTURE(), {
        channel: "webrtc",
        host: "peers.example.org",
        path: "/psi",
      }),
      ["--retain-files"],
    );
    expect(exit).toBe("");
    expect(stderr).toContain(
      `${OPENING}a webrtc exchange has no exchange files to keep.`,
    );
  });

  test("no line where the flag was not passed, or was negated", async () => {
    for (const flags of [[], ["--no-retain-files"]]) {
      const { exit, stderr } = await runAccept(
        sampleToken(FUTURE(), SINGLE_SFTP),
        flags,
      );
      expect(exit).toBe("");
      expect(stderr).not.toContain(OPENING);
      fs.rmSync(configFile);
      fs.rmSync(keyFile);
    }
  });
});
