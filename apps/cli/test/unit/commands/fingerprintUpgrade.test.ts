import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Arguments } from "yargs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { FINGERPRINT_OUTPUT_VERSION } from "@alcove/cli-contract";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  isDualCertificate,
  ownCertificateFingerprints,
  serializeCertificate,
  serializeSigningIdentity,
  SIGNING_IDENTITY_V2_VERSION,
  SIGNING_IDENTITY_VERSION,
} from "@alcove/core/records/signingIdentity";
import type { MlDsa87Support } from "@alcove/core/records/mlDsa87";
import type { SigningIdentity } from "@alcove/core/records/signingIdentity";
import { loadSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import { handler } from "../../../src/commands/fingerprint";
import { captureProcessExit } from "../../exitCapture";
import {
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";
import { useOlderRealpathSync } from "../../olderRealpath";

// `alcove signing fingerprint` makes v2 identities, dual or ECDSA-only by the signing
// probe, and `--upgrade` replaces a v1 or ECDSA-only identity with a dual
// successor its `succession` vouches for (docs/spec/SIGNED_RECEIPT.md, "Where
// a runtime offers ML-DSA-87" and "Where it is made"). The probe is injected.

const SIGNS: MlDsa87Support = {
  verifies: async () => true,
  signs: async () => true,
};
const CANNOT_SIGN: MlDsa87Support = {
  verifies: async () => true,
  signs: async () => false,
};

const DELETE_COPIES_SENTENCE =
  "Delete every other copy of the replaced identity file, including the " +
  "original a copy was upgraded from and any other name a hard link gave " +
  "the replaced file: its key can still move your partners' pins.";

let dir: string;

snapshotDiagnosticSinkAndLevel();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-fp-upgrade-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Run the handler from `dir`, collecting stdout, stderr and the exit. */
async function run(
  options: Record<string, unknown>,
  mlDsa87: MlDsa87Support = SIGNS,
  writeIdentity?: (path: string, content: string) => void,
): Promise<{ stdout: string; stderr: string; thrown: unknown }> {
  const { stdoutWrites, stderrWrites, restore } = captureStdio();
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutWrites.push(args.map((a) => String(a)).join(" ") + "\n");
    });
  const exitSpy = captureProcessExit();
  const cwd = process.cwd();
  let thrown: unknown;
  try {
    process.chdir(dir);
    await handler(
      { _: [], $0: "alcove", force: false, ...options } as Arguments,
      { mlDsa87, ...(writeIdentity !== undefined && { writeIdentity }) },
    );
  } catch (err) {
    thrown = err;
  } finally {
    process.chdir(cwd);
    exitSpy.mockRestore();
    logSpy.mockRestore();
    restore();
  }
  return {
    stdout: stdoutWrites.join(""),
    stderr: stderrWrites.join(""),
    thrown,
  };
}

function written(idPath: string): {
  version: string;
  mlDsaPrivateKey?: unknown;
  succession?: unknown;
} {
  return JSON.parse(fs.readFileSync(idPath, "utf8")) as {
    version: string;
  };
}

async function saveIdentity(
  name: string,
  identity: SigningIdentity,
): Promise<{ idPath: string; fingerprint: string }> {
  const idPath = path.join(dir, name);
  fs.writeFileSync(idPath, serializeSigningIdentity(identity), { mode: 0o600 });
  return {
    idPath,
    fingerprint: await computeCertificateFingerprint(identity.certificate),
  };
}

const v1Identity = (label = "Party A") =>
  generateSigningIdentity(label, { format: "v1" });
const ecdsaOnlyIdentity = () =>
  generateSigningIdentity("Party A", { format: "v2", mlDsa87: CANNOT_SIGN });

describe("making an identity", () => {
  test.each([
    { probe: SIGNS, dual: true, signsWith: "ECDSA P-256 and ML-DSA-87" },
    { probe: CANNOT_SIGN, dual: false, signsWith: "ECDSA P-256 alone" },
  ])(
    "create and --force write a v2 identity, dual: $dual, and name what it signs with",
    async ({ probe, dual, signsWith }) => {
      const idPath = path.join(dir, "id.json");
      const created = await run(
        { "identity-file": idPath, identity: "Party A" },
        probe,
      );
      expect(created.thrown).toBeUndefined();
      expect(created.stderr).toContain(
        `Created signing identity at ${idPath}. It signs with ${signsWith}.`,
      );
      expect(written(idPath).version).toBe(SIGNING_IDENTITY_V2_VERSION);
      expect(written(idPath).mlDsaPrivateKey !== undefined).toBe(dual);
      const first = await loadSigningIdentity(idPath);
      expect(isDualCertificate(first!.certificate)).toBe(dual);
      expect(created.stdout).toBe(
        `${await computeCertificateFingerprint(first!.certificate)}\n`,
      );

      const forced = await run({ "identity-file": idPath, force: true }, probe);
      expect(forced.thrown).toBeUndefined();
      expect(forced.stderr).toContain(
        `Regenerated signing identity at ${idPath}. It signs with ${signsWith}.`,
      );
      const second = await loadSigningIdentity(idPath);
      expect(written(idPath).version).toBe(SIGNING_IDENTITY_V2_VERSION);
      expect(isDualCertificate(second!.certificate)).toBe(dual);
      expect(second!.certificate.identity).toBe("Party A");
      expect(forced.stdout).not.toBe(created.stdout);
    },
  );

  test("a v1 identity loads and is not rewritten, with or without an export", async () => {
    const { idPath, fingerprint } = await saveIdentity(
      "id.json",
      await v1Identity(),
    );
    const before = fs.readFileSync(idPath);
    const statBefore = fs.statSync(idPath);
    const plain = await run({ "identity-file": idPath });
    const exported = await run({
      "identity-file": idPath,
      "export-certificate": path.join(dir, "cert.json"),
    });
    for (const result of [plain, exported]) {
      expect(result.thrown).toBeUndefined();
      expect(result.stdout).toBe(`${fingerprint}\n`);
      expect(result.stderr).toContain("It signs with ECDSA P-256 alone.");
    }
    expect(fs.readFileSync(idPath).equals(before)).toBe(true);
    expect(fs.statSync(idPath).mtimeMs).toBe(statBefore.mtimeMs);
    expect(written(idPath).version).toBe(SIGNING_IDENTITY_VERSION);
  });
});

describe("the upgrade notice", () => {
  const NOTICE =
    "This identity has no ML-DSA-87 key. Add one with 'alcove signing fingerprint " +
    "--upgrade' on the same identity file";

  test.each([
    { kind: "v1", make: () => v1Identity() },
    { kind: "ECDSA-only v2", make: ecdsaOnlyIdentity },
  ])(
    "a $kind identity is told how to upgrade where the probe passes, on stderr alone",
    async ({ make }) => {
      const { idPath, fingerprint } = await saveIdentity(
        "id.json",
        await make(),
      );
      const { stdout, stderr, thrown } = await run({ "identity-file": idPath });
      expect(thrown).toBeUndefined();
      expect(stderr).toContain(NOTICE);
      expect(stdout).toBe(`${fingerprint}\n`);
    },
  );

  test("a dual identity is not told to upgrade, as loaded, created, or regenerated", async () => {
    const { idPath, fingerprint } = await saveIdentity(
      "id.json",
      await generateSigningIdentity("Party A", {
        format: "v2",
        mlDsa87: SIGNS,
      }),
    );
    const loaded = await run({ "identity-file": idPath });
    expect(loaded.stdout).toBe(`${fingerprint}\n`);
    const created = await run({
      "identity-file": path.join(dir, "new.json"),
      identity: "Party B",
    });
    const forced = await run({ "identity-file": idPath, force: true });
    for (const result of [loaded, created, forced]) {
      expect(result.thrown).toBeUndefined();
      expect(result.stderr).not.toContain("ML-DSA-87 key");
      expect(result.stdout).toMatch(/^\S+\n$/);
    }
  });

  test("nothing is said about upgrading where the probe fails", async () => {
    const v1 = await saveIdentity("v1.json", await v1Identity());
    const ecdsaOnly = await saveIdentity("v2.json", await ecdsaOnlyIdentity());
    const results = [
      {
        result: await run({ "identity-file": v1.idPath }, CANNOT_SIGN),
        fingerprint: v1.fingerprint,
      },
      {
        result: await run({ "identity-file": ecdsaOnly.idPath }, CANNOT_SIGN),
        fingerprint: ecdsaOnly.fingerprint,
      },
    ];
    for (const { result, fingerprint } of results) {
      expect(result.thrown).toBeUndefined();
      expect(result.stdout).toBe(`${fingerprint}\n`);
    }
    const created = await run(
      { "identity-file": path.join(dir, "new.json"), identity: "Party B" },
      CANNOT_SIGN,
    );
    const forced = await run(
      { "identity-file": v1.idPath, force: true },
      CANNOT_SIGN,
    );
    for (const result of [...results.map((r) => r.result), created, forced]) {
      expect(result.thrown).toBeUndefined();
      expect(result.stderr).toContain("It signs with ECDSA P-256 alone.");
      expect(result.stderr).not.toContain("--upgrade");
      expect(result.stdout).toMatch(/^\S+\n$/);
    }
  });
});

describe("--upgrade", () => {
  test.each([
    { from: "v1", make: () => v1Identity() },
    { from: "ECDSA-only v2", make: ecdsaOnlyIdentity },
  ])(
    "from a $from identity writes a dual one whose succession passes the load checks",
    async ({ make }) => {
      const predecessor = await make();
      const { idPath, fingerprint: old } = await saveIdentity(
        "id.json",
        predecessor,
      );
      const { stdout, stderr, thrown } = await run({
        "identity-file": idPath,
        upgrade: true,
      });
      expect(thrown).toBeUndefined();

      const upgraded = await loadSigningIdentity(idPath);
      if (upgraded?.version !== SIGNING_IDENTITY_V2_VERSION)
        throw new Error("the upgrade wrote no v2 identity");
      expect(isDualCertificate(upgraded.certificate)).toBe(true);
      expect(upgraded.certificate.identity).toBe("Party A");
      expect(upgraded.succession?.certificate).toEqual(predecessor.certificate);
      const fresh = await computeCertificateFingerprint(upgraded.certificate);
      expect(fresh).not.toBe(old);
      expect(
        await ownCertificateFingerprints(
          JSON.parse(fs.readFileSync(idPath, "utf8")),
        ),
      ).toEqual({ certificate: fresh, predecessor: old });

      expect(stdout).toBe(`${fresh}\n`);
      expect(stderr).toContain(
        `Upgraded the signing identity at ${idPath}. It signs with ECDSA ` +
          "P-256 and ML-DSA-87.",
      );
      expect(stderr).toContain(
        `Replaced fingerprint: ${old}. New fingerprint: ${fresh}. A partner ` +
          "who pinned the replaced fingerprint accepts the new one on its " +
          "next exchange with you",
      );
      expect(stderr).toContain(
        "Leave the statement in the file until every partner has run with " +
          "you since the upgrade or been re-invited. " +
          DELETE_COPIES_SENTENCE,
      );
      expect(stderr).not.toContain("has another name");
      if (process.platform !== "win32")
        expect(fs.statSync(idPath).mode & 0o777).toBe(0o600);
    },
  );

  test.skipIf(process.platform === "win32")(
    "through a symlink writes the upgrade into the file the link names, owner-only, and keeps the link",
    async () => {
      fs.mkdirSync(path.join(dir, "keep"));
      const { idPath: realPath, fingerprint: old } = await saveIdentity(
        path.join("keep", "id.json"),
        await v1Identity(),
      );
      fs.chmodSync(realPath, 0o644);
      const linkPath = path.join(dir, "id.json");
      fs.symlinkSync(realPath, linkPath);

      const { thrown } = await run({
        "identity-file": linkPath,
        upgrade: true,
      });
      expect(thrown).toBeUndefined();

      expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
      expect(fs.readlinkSync(linkPath)).toBe(realPath);
      const upgraded = await loadSigningIdentity(realPath);
      if (upgraded?.version !== SIGNING_IDENTITY_V2_VERSION)
        throw new Error("the upgrade wrote no v2 identity");
      expect(isDualCertificate(upgraded.certificate)).toBe(true);
      expect(
        await computeCertificateFingerprint(upgraded.succession!.certificate),
      ).toBe(old);
      expect(fs.statSync(realPath).mode & 0o777).toBe(0o600);
      expect(fs.readdirSync(path.join(dir, "keep"))).toEqual(["id.json"]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "over a hard-linked identity warns that the other name keeps the replaced key, then replaces the file",
    async () => {
      const predecessor = await v1Identity();
      const { idPath } = await saveIdentity("id.json", predecessor);
      const otherName = path.join(dir, "other-name.json");
      fs.linkSync(idPath, otherName);
      const before = fs.readFileSync(otherName, "utf8");

      const { stderr, thrown } = await run({
        "identity-file": idPath,
        upgrade: true,
      });
      expect(thrown).toBeUndefined();
      expect(stderr).toContain(
        `signing identity file ${idPath} has another name (a hard link). ` +
          `This run writes a new file at ${idPath}, and the other name keeps ` +
          "the previous signing private key.",
      );
      expect(fs.readFileSync(otherName, "utf8")).toBe(before);
      expect(fs.statSync(idPath).nlink).toBe(1);
      expect(
        isDualCertificate((await loadSigningIdentity(idPath))!.certificate),
      ).toBe(true);
    },
  );

  test("--upgrade of a named path under the image's signing folder with nothing mounted refuses and writes nothing", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const previous = process.env["ALCOVE_SIGNING_DIR"];
    process.env["ALCOVE_SIGNING_DIR"] = signingFolder;
    try {
      const { stdout, thrown } = await run({
        "identity-file": path.join(signingFolder, "mine.json"),
        upgrade: true,
      });
      expect((thrown as Error).message).toBe("exit:64");
      expect(stdout).toBe("");
      expect(fs.readdirSync(dir)).toEqual([]);
    } finally {
      if (previous === undefined) delete process.env["ALCOVE_SIGNING_DIR"];
      else process.env["ALCOVE_SIGNING_DIR"] = previous;
    }
  });

  test("an identity that already signs with ML-DSA-87 is left untouched and its fingerprint printed", async () => {
    const { idPath, fingerprint } = await saveIdentity(
      "id.json",
      await generateSigningIdentity("Party A", {
        format: "v2",
        mlDsa87: SIGNS,
      }),
    );
    const before = fs.readFileSync(idPath);
    const statBefore = fs.statSync(idPath);
    const { stdout, stderr, thrown } = await run({
      "identity-file": idPath,
      upgrade: true,
    });
    expect(thrown).toBeUndefined();
    expect(stdout).toBe(`${fingerprint}\n`);
    expect(stderr.trim().split("\n")).toHaveLength(1);
    expect(stderr).toContain(
      `the signing identity at ${idPath} already signs with ECDSA P-256 and ` +
        "ML-DSA-87; nothing was changed.",
    );
    expect(stderr).not.toContain("Replaced fingerprint");
    const statAfter = fs.statSync(idPath);
    expect(fs.readFileSync(idPath).equals(before)).toBe(true);
    expect(statAfter.ino).toBe(statBefore.ino);
    expect(statAfter.mode).toBe(statBefore.mode);
    expect(statAfter.mtimeMs).toBe(statBefore.mtimeMs);
  });

  test("an already-dual identity made by an upgrade names the fingerprint it replaced", async () => {
    const predecessor = await v1Identity();
    const { idPath } = await saveIdentity("id.json", predecessor);
    expect((await run({ "identity-file": idPath, upgrade: true })).thrown).toBe(
      undefined,
    );
    const old = await computeCertificateFingerprint(predecessor.certificate);
    const { stderr, thrown } = await run({
      "identity-file": idPath,
      upgrade: true,
    });
    expect(thrown).toBeUndefined();
    expect(stderr).toContain(
      "nothing was changed. The fingerprint its upgrade replaced is " +
        `${old}.`,
    );
  });

  test("an already-dual identity with no succession names no replaced fingerprint", async () => {
    const { idPath } = await saveIdentity(
      "id.json",
      await generateSigningIdentity("Party A", {
        format: "v2",
        mlDsa87: SIGNS,
      }),
    );
    const { stderr } = await run({ "identity-file": idPath, upgrade: true });
    expect(stderr).toContain("nothing was changed.");
    expect(stderr).not.toContain("replaced is");
  });

  test.each([
    {
      refusal: "with --force",
      options: { force: true },
      says: "--upgrade cannot be combined with --force",
    },
    {
      refusal: "with --identity",
      options: { identity: "Party B" },
      says: "--upgrade cannot be combined with --identity",
    },
    {
      refusal: "where the runtime cannot sign with ML-DSA-87",
      options: {},
      probe: CANNOT_SIGN,
      says:
        "this runtime cannot make an ML-DSA-87 key, so the signing identity " +
        "at {path} was not upgraded and is unchanged. Run the upgrade where " +
        "alcove signs with ML-DSA-87, such as the alcove image (not the " +
        "-fips image).",
    },
  ])(
    "refuses $refusal, exit 64, with the file byte-identical",
    async ({ options, probe, says }) => {
      const { idPath } = await saveIdentity("id.json", await v1Identity());
      const before = fs.readFileSync(idPath);
      const { stdout, stderr, thrown } = await run(
        { "identity-file": idPath, upgrade: true, ...options },
        probe ?? SIGNS,
      );
      expect((thrown as Error).message).toBe("exit:64");
      expect(stdout).toBe("");
      expect(stderr).toContain(says.replace("{path}", idPath));
      expect(fs.readFileSync(idPath).equals(before)).toBe(true);
    },
  );

  test("refuses where no identity file is at the path, and writes none", async () => {
    const idPath = path.join(dir, "id.json");
    const { stdout, stderr, thrown } = await run({
      "identity-file": idPath,
      upgrade: true,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(
      `there is no signing identity at ${idPath} to upgrade; nothing was ` +
        "written.",
    );
    expect(fs.existsSync(idPath)).toBe(false);
  });

  test("refuses a file it cannot parse, leaving it byte-identical", async () => {
    const idPath = path.join(dir, "id.json");
    fs.writeFileSync(idPath, '{"version": "alcove-signing-identity/v1",', {
      mode: 0o600,
    });
    const before = fs.readFileSync(idPath);
    const { stdout, thrown } = await run({
      "identity-file": idPath,
      upgrade: true,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(fs.readFileSync(idPath).equals(before)).toBe(true);
  });

  test("refuses a label the terms cannot state, naming a new identity instead", async () => {
    const { idPath } = await saveIdentity(
      "id.json",
      await v1Identity("Party\u0007A"),
    );
    const before = fs.readFileSync(idPath);
    const { stderr, thrown } = await run({
      "identity-file": idPath,
      upgrade: true,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(stderr).toContain(
      "An upgrade keeps the name the identity is bound to, so the " +
        "identity was not upgraded. Make a new one with 'alcove signing fingerprint " +
        "--force --identity NAME' instead",
    );
    expect(stderr).not.toContain("Supply");
    expect(fs.readFileSync(idPath).equals(before)).toBe(true);
  });

  test("refuses where the file changed on disk since it was read, writing nothing", async () => {
    const { idPath } = await saveIdentity("id.json", await v1Identity());
    const replacement = serializeSigningIdentity(await v1Identity());
    // The probe runs after the file is read and before the upgrade is
    // written, so the file changes in between.
    const changing: MlDsa87Support = {
      verifies: async () => true,
      signs: async () => {
        if (fs.readFileSync(idPath, "utf8") !== replacement)
          fs.writeFileSync(idPath, replacement);
        return true;
      },
    };
    const { stdout, stderr, thrown } = await run(
      { "identity-file": idPath, upgrade: true },
      changing,
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(
      `the signing identity file at ${idPath} changed while the upgrade ran, ` +
        "so the upgrade was not written.",
    );
    expect(fs.readFileSync(idPath, "utf8")).toBe(replacement);
  });

  describe("where writing the upgraded identity fails", () => {
    const failure = (code: string, message: string) =>
      Object.assign(new Error(message), { code });

    test.each([
      {
        cause: "permission error",
        error: failure(
          "EACCES",
          "EACCES: permission denied, open 'id.json.tmp.1'",
        ),
        says: [
          "EACCES: permission denied, open 'id.json.tmp.1'.",
          "The upgrade writes a new file beside the identity file, so ",
        ],
        silent: [] as string[],
      },
      {
        cause: "different error",
        error: failure("EIO", "EIO: i/o error, write"),
        says: ["EIO: i/o error, write."],
        silent: ["must be writable"],
      },
    ])(
      "after a $cause, says the identity is unchanged and gives the cause, exit 69",
      async ({ error, says, silent }) => {
        const { idPath } = await saveIdentity("id.json", await v1Identity());
        const before = fs.readFileSync(idPath);
        const { stdout, stderr, thrown } = await run(
          { "identity-file": idPath, upgrade: true },
          SIGNS,
          () => {
            throw error;
          },
        );
        expect((thrown as Error).message).toBe("exit:69");
        expect(stdout).toBe("");
        expect(stderr).toContain(
          `the signing identity at ${idPath} is unchanged: writing the ` +
            "upgrade failed: ",
        );
        for (const text of says) expect(stderr).toContain(text);
        for (const text of silent) expect(stderr).not.toContain(text);
        expect(stderr).not.toContain("was upgraded");
        expect(fs.readFileSync(idPath).equals(before)).toBe(true);
      },
    );

    test("after a permission error, names the folder of the identity file, and no other", async () => {
      const { idPath } = await saveIdentity("id.json", await v1Identity());
      const { stderr, thrown } = await run(
        { "identity-file": idPath, upgrade: true },
        SIGNS,
        () => {
          throw failure("EROFS", "EROFS: read-only file system");
        },
      );
      expect((thrown as Error).message).toBe("exit:69");
      expect(stderr).toContain(
        "The upgrade writes a new file beside the identity file, so " +
          `${fs.realpathSync(dir)} must be writable.`,
      );
      expect(stderr).not.toContain("a link at that path names");
    });

    test.skipIf(process.platform === "win32")(
      "through a link whose target has a .. after a linked folder, names the folder the system writes into",
      async () => {
        const linked = path.join(dir, "a");
        fs.mkdirSync(path.join(linked, "b"), { recursive: true });
        fs.symlinkSync(path.join(linked, "b"), path.join(dir, "alias"));
        await saveIdentity(path.join("a", "target.json"), await v1Identity());
        const link = path.join(dir, "id.json");
        fs.symlinkSync(`alias${path.sep}..${path.sep}target.json`, link);
        const restoreRealpath = useOlderRealpathSync();
        try {
          const { stderr } = await run(
            { "identity-file": link, upgrade: true },
            SIGNS,
            () => {
              throw failure("EROFS", "EROFS: read-only file system");
            },
          );
          expect(stderr).toContain(
            `so ${fs.realpathSync.native(linked)} must be writable.`,
          );
        } finally {
          restoreRealpath();
        }
      },
    );

    test.skipIf(process.platform === "win32")(
      "after a permission error through a link, names the folder of the file the link names, and no other",
      async () => {
        const home = path.join(dir, "real");
        fs.mkdirSync(home);
        const { idPath: target } = await saveIdentity(
          path.join("real", "id.json"),
          await v1Identity(),
        );
        const link = path.join(dir, "id-link.json");
        fs.symlinkSync(target, link);
        const { stderr, thrown } = await run(
          { "identity-file": link, upgrade: true },
          SIGNS,
          () => {
            throw failure("EACCES", "EACCES: permission denied");
          },
        );
        expect((thrown as Error).message).toBe("exit:69");
        expect(stderr).toContain(
          "The upgrade writes a new file beside the file the link at that " +
            `path names, so ${fs.realpathSync(home)} must be writable.`,
        );
        expect(stderr).not.toContain("beside the identity file");
        expect(stderr).not.toContain(`${fs.realpathSync(dir)} must be`);
      },
    );

    test("after the rename, says the identity was upgraded and names both fingerprints and the cause, exit 69", async () => {
      const { idPath, fingerprint: old } = await saveIdentity(
        "id.json",
        await v1Identity(),
      );
      const { stdout, stderr, thrown } = await run(
        { "identity-file": idPath, upgrade: true, "log-level": "error" },
        SIGNS,
        (target, content) => {
          const temp = `${target}.tmp.test`;
          fs.writeFileSync(temp, content, { mode: 0o600 });
          fs.renameSync(temp, target);
          throw failure("EINVAL", "EINVAL: invalid argument, fsync");
        },
      );
      expect((thrown as Error).message).toBe("exit:69");
      expect(stdout).toBe("");
      const upgraded = await loadSigningIdentity(idPath);
      expect(isDualCertificate(upgraded!.certificate)).toBe(true);
      const fresh = await computeCertificateFingerprint(upgraded!.certificate);
      expect(stderr).toContain(
        `the signing identity at ${idPath} was upgraded, but writing it ` +
          "did not finish: EINVAL: invalid argument, fsync. Replaced " +
          `fingerprint: ${old}. New fingerprint: ${fresh}. Delete every ` +
          "other copy of the replaced identity file",
      );
      expect(stderr).not.toContain("is unchanged");
    });

    test("after the rename, says to run the command again, which writes the skipped export and leaves the identity as upgraded", async () => {
      const { idPath } = await saveIdentity("id.json", await v1Identity());
      const certPath = path.join(dir, "cert.json");
      const options = {
        "identity-file": idPath,
        upgrade: true,
        "export-certificate": certPath,
      };
      const first = await run(options, SIGNS, (target, content) => {
        const temp = `${target}.tmp.test`;
        fs.writeFileSync(temp, content, { mode: 0o600 });
        fs.renameSync(temp, target);
        throw failure("EINVAL", "EINVAL: invalid argument, fsync");
      });
      expect((first.thrown as Error).message).toBe("exit:69");
      expect(first.stderr).toContain(
        "Run the same command again to write the certificate export.",
      );
      expect(fs.existsSync(certPath)).toBe(false);
      const afterFirst = fs.readFileSync(idPath);

      const second = await run(options);
      expect(second.thrown).toBeUndefined();
      expect(fs.readFileSync(idPath).equals(afterFirst)).toBe(true);
      const upgraded = await loadSigningIdentity(idPath);
      expect(fs.readFileSync(certPath, "utf8")).toBe(
        serializeCertificate(upgraded!.certificate),
      );
      expect(second.stdout).toBe(
        `${await computeCertificateFingerprint(upgraded!.certificate)}\n`,
      );
    });

    test("after a file that holds neither the original nor the upgrade, says to check which identity it holds and gives the cause", async () => {
      const { idPath } = await saveIdentity("id.json", await v1Identity());
      const { stdout, stderr, thrown } = await run(
        { "identity-file": idPath, upgrade: true },
        SIGNS,
        (target) => {
          fs.writeFileSync(target, "something else\n");
          throw failure("EIO", "EIO: i/o error, write");
        },
      );
      expect((thrown as Error).message).toBe("exit:69");
      expect(stdout).toBe("");
      expect(stderr).toContain(
        `writing the upgraded signing identity to ${idPath} failed: EIO: ` +
          "i/o error, write. The file holds neither the identity it held " +
          "before nor the upgrade, so check what the file holds " +
          "before running anything that uses it.",
      );
      expect(stderr).not.toContain("is unchanged");
      expect(stderr).not.toContain("was upgraded");
    });

    test("after a file that cannot be read back, says so and claims neither outcome", async () => {
      const { idPath } = await saveIdentity("id.json", await v1Identity());
      const { stderr, thrown } = await run(
        { "identity-file": idPath, upgrade: true },
        SIGNS,
        (target) => {
          fs.rmSync(target);
          throw failure("EIO", "EIO: i/o error, write");
        },
      );
      expect((thrown as Error).message).toBe("exit:69");
      expect(stderr).toContain(
        `writing the upgraded signing identity to ${idPath} failed: EIO: ` +
          "i/o error, write. The file could not be read afterwards",
      );
      expect(stderr).not.toContain("is unchanged");
      expect(stderr).not.toContain("was upgraded");
    });
  });
});

describe("--export-certificate", () => {
  /** An identity upgraded through the command, with both certificates. */
  async function upgradedIdentity(label?: string): Promise<{
    idPath: string;
    predecessor: string;
    current: string;
  }> {
    const v1 = await v1Identity(label);
    const { idPath } = await saveIdentity("id.json", v1);
    expect((await run({ "identity-file": idPath, upgrade: true })).thrown).toBe(
      undefined,
    );
    const upgraded = await loadSigningIdentity(idPath);
    return {
      idPath,
      predecessor: serializeCertificate(v1.certificate),
      current: serializeCertificate(upgraded!.certificate),
    };
  }

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "an export that cannot be written after the upgrade still shows both fingerprints and says only the export failed",
    async () => {
      const v1 = await v1Identity();
      const { idPath, fingerprint: old } = await saveIdentity("id.json", v1);
      const readOnlyDir = path.join(dir, "read-only");
      fs.mkdirSync(readOnlyDir);
      fs.chmodSync(readOnlyDir, 0o500);
      const certPath = path.join(readOnlyDir, "cert.json");
      let result: Awaited<ReturnType<typeof run>>;
      try {
        result = await run({
          "identity-file": idPath,
          upgrade: true,
          "export-certificate": certPath,
        });
      } finally {
        fs.chmodSync(readOnlyDir, 0o700);
      }
      const { stdout, stderr, thrown } = result;
      expect((thrown as Error).message).toBe("exit:64");
      expect(stdout).toBe("");
      const upgraded = await loadSigningIdentity(idPath);
      const fresh = await computeCertificateFingerprint(upgraded!.certificate);
      expect(isDualCertificate(upgraded!.certificate)).toBe(true);
      expect(stderr).toContain(`Upgraded the signing identity at ${idPath}.`);
      expect(stderr).toContain(
        `Replaced fingerprint: ${old}. New fingerprint: ${fresh}.`,
      );
      expect(stderr).toContain(
        `the signing identity at ${idPath} was upgraded (replaced ` +
          `fingerprint ${old}, new fingerprint ${fresh}) and only the ` +
          `certificate export failed: could not write certificate to ${certPath}`,
      );
      expect(
        stderr
          .split("\n")
          .find((line) => line.includes("only the certificate export failed"))
          ?.endsWith(DELETE_COPIES_SENTENCE),
      ).toBe(true);
      expect(fs.existsSync(certPath)).toBe(false);
    },
  );

  test("an export refused after the upgrade names both fingerprints in its error, at the error level", async () => {
    const { idPath, fingerprint: old } = await saveIdentity(
      "id.json",
      await v1Identity(),
    );
    const certPath = path.join(dir, "cert.json");
    // The probe runs after the export is checked and before it is written, so
    // another file takes the path in between.
    const racing: MlDsa87Support = {
      verifies: async () => true,
      signs: async () => {
        fs.writeFileSync(certPath, "an earlier file\n");
        return true;
      },
    };
    const { stdout, stderr, thrown } = await run(
      {
        "identity-file": idPath,
        upgrade: true,
        "export-certificate": certPath,
        "log-level": "error",
      },
      racing,
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    const fresh = await computeCertificateFingerprint(
      (await loadSigningIdentity(idPath))!.certificate,
    );
    expect(stderr).not.toContain("Replaced fingerprint:");
    expect(stderr).toContain(
      `the signing identity at ${idPath} was upgraded (replaced fingerprint ` +
        `${old}, new fingerprint ${fresh}) and `,
    );
    expect(stderr.trimEnd().endsWith(DELETE_COPIES_SENTENCE)).toBe(true);
    expect(fs.readFileSync(certPath, "utf8")).toBe("an earlier file\n");
  });

  test("a file one byte short of a certificate holding U+FFFD is refused without --force, as the predecessor and as the current one", async () => {
    const label = "Party�A";
    const { idPath, predecessor, current } = await upgradedIdentity(label);
    for (const certificate of [predecessor, current]) {
      const whole = Buffer.from(certificate, "utf8");
      const at = whole.indexOf(Buffer.from("�", "utf8"));
      expect(at).toBeGreaterThan(-1);
      const short = Buffer.concat([
        whole.subarray(0, at + 2),
        whole.subarray(at + 3),
      ]);
      expect(short.toString("utf8")).toBe(certificate);
      const certPath = path.join(dir, "cert.json");
      fs.writeFileSync(certPath, short);
      const identityBefore = fs.readFileSync(idPath);
      const { thrown } = await run({
        "identity-file": idPath,
        "export-certificate": certPath,
      });
      expect((thrown as Error).message).toBe("exit:64");
      expect(fs.readFileSync(certPath).equals(short)).toBe(true);
      expect(fs.readFileSync(idPath).equals(identityBefore)).toBe(true);
    }
  });

  test("a file holding the current certificate is left in place", async () => {
    const { idPath, current } = await upgradedIdentity();
    const certPath = path.join(dir, "cert.json");
    fs.writeFileSync(certPath, current);
    const statBefore = fs.statSync(certPath);
    const { stderr, thrown } = await run({
      "identity-file": idPath,
      "export-certificate": certPath,
    });
    expect(thrown).toBeUndefined();
    expect(stderr).not.toContain("replaced the certificate");
    expect(fs.readFileSync(certPath, "utf8")).toBe(current);
    expect(fs.statSync(certPath).mtimeMs).toBe(statBefore.mtimeMs);
  });

  test("a file holding the succession's predecessor is replaced without --force, and the run says so", async () => {
    const { idPath, predecessor, current } = await upgradedIdentity();
    const certPath = path.join(dir, "cert.json");
    fs.writeFileSync(certPath, predecessor);
    const { stderr, thrown } = await run({
      "identity-file": idPath,
      "export-certificate": certPath,
    });
    expect(thrown).toBeUndefined();
    expect(fs.readFileSync(certPath, "utf8")).toBe(current);
    expect(stderr).toContain(
      `replaced the certificate at ${certPath}, which held this identity's ` +
        "certificate from before its upgrade, with its current one.",
    );
  });

  test("any other certificate is refused without --force", async () => {
    const { idPath } = await upgradedIdentity();
    const certPath = path.join(dir, "cert.json");
    const other = serializeCertificate((await v1Identity()).certificate);
    fs.writeFileSync(certPath, other);
    const before = fs.readFileSync(idPath);
    const { thrown } = await run({
      "identity-file": idPath,
      "export-certificate": certPath,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(fs.readFileSync(certPath, "utf8")).toBe(other);
    expect(fs.readFileSync(idPath).equals(before)).toBe(true);
  });

  test("the predecessor is not recognized once the succession is removed", async () => {
    const { idPath, predecessor } = await upgradedIdentity();
    const document = JSON.parse(fs.readFileSync(idPath, "utf8")) as Record<
      string,
      unknown
    >;
    delete document["succession"];
    fs.writeFileSync(idPath, JSON.stringify(document), { mode: 0o600 });
    const certPath = path.join(dir, "cert.json");
    fs.writeFileSync(certPath, predecessor);
    const { thrown } = await run({
      "identity-file": idPath,
      "export-certificate": certPath,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(fs.readFileSync(certPath, "utf8")).toBe(predecessor);
  });

  test("an upgrade replaces an export of the identity it upgrades with the successor's certificate", async () => {
    const v1 = await v1Identity();
    const { idPath } = await saveIdentity("id.json", v1);
    const certPath = path.join(dir, "cert.json");
    fs.writeFileSync(certPath, serializeCertificate(v1.certificate));
    const { stdout, stderr, thrown } = await run({
      "identity-file": idPath,
      upgrade: true,
      "export-certificate": certPath,
    });
    expect(thrown).toBeUndefined();
    const upgraded = await loadSigningIdentity(idPath);
    expect(fs.readFileSync(certPath, "utf8")).toBe(
      serializeCertificate(upgraded!.certificate),
    );
    expect(stdout).toBe(
      `${await computeCertificateFingerprint(upgraded!.certificate)}\n`,
    );
    expect(stderr).toContain(`replaced the certificate at ${certPath}`);
  });

  test("an upgrade writes the successor's certificate to a free path", async () => {
    const { idPath } = await saveIdentity("id.json", await v1Identity());
    const certPath = path.join(dir, "cert.json");
    const { thrown } = await run({
      "identity-file": idPath,
      upgrade: true,
      "export-certificate": certPath,
    });
    expect(thrown).toBeUndefined();
    const upgraded = await loadSigningIdentity(idPath);
    expect(fs.readFileSync(certPath, "utf8")).toBe(
      serializeCertificate(upgraded!.certificate),
    );
  });

  test("an upgrade refuses an export over another file before changing the identity", async () => {
    const { idPath } = await saveIdentity("id.json", await v1Identity());
    const before = fs.readFileSync(idPath);
    const certPath = path.join(dir, "cert.json");
    fs.writeFileSync(certPath, "an earlier file\n");
    const { thrown } = await run({
      "identity-file": idPath,
      upgrade: true,
      "export-certificate": certPath,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(fs.readFileSync(idPath).equals(before)).toBe(true);
    expect(fs.readFileSync(certPath, "utf8")).toBe("an earlier file\n");
  });
});

describe("--json", () => {
  /** The one line `stdout` holds, parsed. */
  function jsonLine(stdout: string): unknown {
    expect(stdout.endsWith("\n")).toBe(true);
    expect(stdout.slice(0, -1)).not.toContain("\n");
    return JSON.parse(stdout);
  }

  test.each([
    { kind: "v1", make: () => v1Identity() },
    { kind: "ECDSA-only v2", make: ecdsaOnlyIdentity },
  ])(
    "a $kind identity is reported upgradable exactly where the probe signs",
    async ({ make }) => {
      const { idPath, fingerprint } = await saveIdentity(
        "id.json",
        await make(),
      );
      const signs = await run({ "identity-file": idPath, json: true });
      const cannot = await run(
        { "identity-file": idPath, json: true },
        CANNOT_SIGN,
      );
      expect(signs.thrown).toBeUndefined();
      expect(cannot.thrown).toBeUndefined();
      expect(jsonLine(signs.stdout)).toEqual({
        version: FINGERPRINT_OUTPUT_VERSION,
        fingerprint,
        boundIdentity: "Party A",
        upgradable: true,
      });
      expect(jsonLine(cannot.stdout)).toEqual({
        version: FINGERPRINT_OUTPUT_VERSION,
        fingerprint,
        boundIdentity: "Party A",
        upgradable: false,
      });
    },
  );

  test("a dual identity is not upgradable, loaded or created", async () => {
    const { idPath, fingerprint } = await saveIdentity(
      "id.json",
      await generateSigningIdentity("Party A", {
        format: "v2",
        mlDsa87: SIGNS,
      }),
    );
    const loaded = await run({ "identity-file": idPath, json: true });
    expect(jsonLine(loaded.stdout)).toEqual({
      version: FINGERPRINT_OUTPUT_VERSION,
      fingerprint,
      boundIdentity: "Party A",
      upgradable: false,
    });
    const newPath = path.join(dir, "new.json");
    const created = await run({
      "identity-file": newPath,
      identity: "Party B",
      json: true,
    });
    expect(created.thrown).toBeUndefined();
    const made = await loadSigningIdentity(newPath);
    expect(jsonLine(created.stdout)).toEqual({
      version: FINGERPRINT_OUTPUT_VERSION,
      fingerprint: await computeCertificateFingerprint(made!.certificate),
      boundIdentity: "Party B",
      upgradable: false,
    });
  });

  test.each([
    { kind: "v1", make: v1Identity },
    {
      kind: "dual v2",
      make: (label: string) =>
        generateSigningIdentity(label, { format: "v2", mlDsa87: SIGNS }),
    },
  ])(
    "the name of a $kind identity is the one it is bound to, in printable ASCII, and reading it leaves the file as it was",
    async ({ make }) => {
      const label = "Ag\u00e9nce \u202e\u009b\u001b[31m\n\ud83d\ude00 A";
      const { idPath, fingerprint } = await saveIdentity(
        "id.json",
        await make(label),
      );
      fs.utimesSync(idPath, 1_000_000_000, 1_000_000_000);
      const bytes = fs.readFileSync(idPath);
      const before = fs.statSync(idPath, { bigint: true });
      const { stdout, thrown } = await run({
        "identity-file": idPath,
        json: true,
      });
      expect(thrown).toBeUndefined();
      expect(stdout).toMatch(/^[\x20-\x7e]+\n$/);
      expect(jsonLine(stdout)).toMatchObject({
        fingerprint,
        boundIdentity: label,
      });
      const after = fs.statSync(idPath, { bigint: true });
      expect(fs.readFileSync(idPath).equals(bytes)).toBe(true);
      expect([after.ino, after.mtimeNs, after.ctimeNs]).toEqual([
        before.ino,
        before.mtimeNs,
        before.ctimeNs,
      ]);
      expect(fs.readdirSync(dir)).toEqual(["id.json"]);
    },
  );

  test("the name is the key's own, not an --identity given for a key already there", async () => {
    const { idPath } = await saveIdentity("id.json", await v1Identity());
    const { stdout } = await run({
      "identity-file": idPath,
      identity: "Party B",
      json: true,
    });
    expect(jsonLine(stdout)).toMatchObject({ boundIdentity: "Party A" });
  });

  test("an upgrade reports the fingerprint it replaced, and a repeat reports none", async () => {
    const predecessor = await v1Identity();
    const { idPath, fingerprint: old } = await saveIdentity(
      "id.json",
      predecessor,
    );
    const first = await run({
      "identity-file": idPath,
      upgrade: true,
      json: true,
    });
    expect(first.thrown).toBeUndefined();
    const upgraded = await loadSigningIdentity(idPath);
    const fresh = await computeCertificateFingerprint(upgraded!.certificate);
    expect(jsonLine(first.stdout)).toEqual({
      version: FINGERPRINT_OUTPUT_VERSION,
      fingerprint: fresh,
      boundIdentity: "Party A",
      upgradable: false,
      replacedFingerprint: old,
    });
    const repeat = await run({
      "identity-file": idPath,
      upgrade: true,
      json: true,
    });
    expect(repeat.thrown).toBeUndefined();
    expect(jsonLine(repeat.stdout)).toEqual({
      version: FINGERPRINT_OUTPUT_VERSION,
      fingerprint: fresh,
      boundIdentity: "Party A",
      upgradable: false,
    });
  });
});
