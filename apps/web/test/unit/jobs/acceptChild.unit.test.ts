import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { acceptArgv, runAcceptChild } from "@jobs/acceptChild";

import { STUB_CLI_PATH, trackScratchDirs } from "../../utils/jobFixtures";

// The console accepts a WebRTC invitation through an offline `alcove accept
// --no-run` child: a fixed template of server paths, with this party's label
// and delimiter each one token, and the invitation read from a file.

const { scratchDir, cleanup } = trackScratchDirs();

afterEach(() => {
  cleanup();
});

const paths = {
  binaryPath: "/app/cli.js",
  configPath: "/data/alcove.yaml",
  keyPath: "/data/.alcove.key",
  invitationPath: "/tmp/alcove-accept-x/invitation",
  inputPath: "/inputs/clients.csv",
};

describe("the alcove accept argv", () => {
  test("consents in advance, writes no run, and reads the invitation from its file", () => {
    expect(acceptArgv({ ...paths, identity: "Accepting Org" })).toEqual([
      "/app/cli.js",
      "accept",
      "--consent-to-terms",
      "--no-run",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      "--identity=Accepting Org",
      "@/tmp/alcove-accept-x/invitation",
      "/inputs/clients.csv",
    ]);
  });

  test("states a delimiter as one token before the positionals", () => {
    expect(
      acceptArgv({ ...paths, identity: "Accepting Org", csvDelimiter: "\t" }),
    ).toEqual([
      "/app/cli.js",
      "accept",
      "--consent-to-terms",
      "--no-run",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      "--identity=Accepting Org",
      "--csv-delimiter=\t",
      "@/tmp/alcove-accept-x/invitation",
      "/inputs/clients.csv",
    ]);
  });

  test.each(["--no-run", "@/etc/passwd", "a b --help"])(
    "keeps a label of %j inside its own token",
    (identity) => {
      const argv = acceptArgv({ ...paths, identity });
      expect(argv).toContain(`--identity=${identity}`);
      expect(argv).toHaveLength(9);
      expect(argv.at(-2)).toBe("@/tmp/alcove-accept-x/invitation");
    },
  );
});

describe("runAcceptChild", () => {
  function childPaths() {
    const dir = scratchDir("accept-child");
    const invitationPath = path.join(dir, "invitation");
    fs.writeFileSync(invitationPath, "QUJD");
    return {
      binaryPath: STUB_CLI_PATH,
      configPath: path.join(dir, "alcove.yaml"),
      keyPath: path.join(dir, ".alcove.key"),
      invitationPath,
      inputPath: path.join(dir, "input.csv"),
      identity: "Accepting Org",
      cwd: dir,
    };
  }

  test("is accepted on exit 0", async () => {
    const args = childPaths();
    expect(
      await runAcceptChild({
        ...args,
        childEnv: { STUB_ACCEPT_KEY: '{"sharedSecret":"x"}' },
      }),
    ).toEqual({ kind: "accepted" });
    expect(fs.existsSync(args.keyPath)).toBe(true);
  });

  test("is refused on a non-zero exit, with what it last wrote on stderr", async () => {
    const result = await runAcceptChild({
      ...childPaths(),
      childEnv: {
        STUB_ACCEPT_EXIT_CODE: "65",
        STUB_ACCEPT_STDERR: "error: the invitation has expired\n",
      },
    });
    expect(result.kind).toBe("refused");
    expect(
      result.kind === "refused" ? String(result.stderrTail) : undefined,
    ).toContain("the invitation has expired");
  });

  test("is refused with no message where it wrote nothing on stderr", async () => {
    expect(
      await runAcceptChild({
        ...childPaths(),
        childEnv: { STUB_ACCEPT_EXIT_CODE: "70" },
      }),
    ).toEqual({ kind: "refused", stderrTail: null });
  });
});
