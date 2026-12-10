import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { encodeInvitation } from "@alcove/core";
import type { ConnectionEndpoint, InvitationToken } from "@alcove/core";

import { buildCli } from "../../../src/cliParser";
import { parseSensitiveYaml } from "../../../src/sensitiveFile";
import { captureProcessExit } from "../../exitCapture";
import { FUTURE, sampleToken } from "../../invitationDisplayTestSupport";
import { captureStdio } from "../../loggingTestSupport";
import { platformFileUrl } from "../../platformPaths";

// The configuration an online `alcove accept --no-run` writes, for each kind
// of URL crossed with each kind of invitation: whose folder layout governs,
// and the retain mode the invitation puts the acceptor in, which the offline
// form writes too.

const URL_FOLDER_FOR_BOTH =
  "the invitation names separate folders for reading and writing; this " +
  "acceptance uses the folder your URL names for both. To use separate " +
  "folders, name the one you read from in the URL and pass --retain-files " +
  "--outbound-path=<THE FOLDER YOU WRITE TO>.";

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

/** The folder fields and options of the written connection. */
function writtenLayout(): Record<string, unknown> {
  const written = parseSensitiveYaml(
    fs.readFileSync(configFile, "utf8"),
    "test configuration",
  ) as { connection: Record<string, unknown> };
  const connection = written.connection;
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
    "on a %s URL, the URL's directory for both, in retain mode, and one line saying so",
    async (url) => {
      const { exit, stderr } = await acceptOnline(token(), url);
      expect(exit).toBe("");
      expect(writtenLayout()).toEqual({
        ...urlLayout(url),
        options: RETAIN_TRIO,
      });
      expect(stderr.split(URL_FOLDER_FOR_BOTH)).toHaveLength(2);
      expect(stderr).not.toContain("/exchange/inviter-");
    },
  );

  test("on a URL on the same host but another port, the URL's directory", async () => {
    const { exit } = await acceptOnline(
      { ...token(), connectionEndpoint: { ...SPLIT_SFTP, port: 22 } },
      "sftp, the invitation's server",
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({
      server: { path: "/home/b" },
      options: RETAIN_TRIO,
    });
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

  test("by folder name, as alcove invite names them: the URL's folder for both", async () => {
    const { exit, stderr } = await acceptOnline(
      splitToken("to-agency-a", "to-agency-b"),
      "file",
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({ path: share, options: RETAIN_TRIO });
    expect(stderr).toContain(URL_FOLDER_FOR_BOTH);
  });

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
  ] as const)(
    "by paths %s: the URL's folder for both",
    async (_label, folders) => {
      const [inbound, outbound] = folders();
      const { exit, stderr } = await acceptOnline(
        splitToken(inbound, outbound),
        "file",
      );
      expect(exit).toBe("");
      expect(writtenLayout()).toEqual({ path: share, options: RETAIN_TRIO });
      expect(stderr).toContain(URL_FOLDER_FOR_BOTH);
    },
  );

  test("on an sftp URL: the URL's directory for both", async () => {
    const { exit, stderr } = await acceptOnline(
      splitToken("to-agency-a", "to-agency-b"),
      "sftp, the invitation's server",
    );
    expect(exit).toBe("");
    expect(writtenLayout()).toEqual({
      server: { path: "/home/b" },
      options: RETAIN_TRIO,
    });
    expect(stderr).toContain(URL_FOLDER_FOR_BOTH);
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
