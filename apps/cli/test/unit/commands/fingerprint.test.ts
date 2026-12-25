import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Arguments } from "yargs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_TEXT_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { UsageError } from "@alcove/errors/errors";
import {
  SIGNING_IDENTITY_V2_VERSION,
  SIGNING_IDENTITY_VERSION,
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeCertificate,
} from "@alcove/core/records/signingIdentity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { DISPLAY_TRUNCATION_MARKER } from "@alcove/untrusted-text/sanitizeForDisplay";
import { loadSigningIdentity } from "@alcove/party-files/signingIdentityFile";
import { locateOwnSigningIdentity } from "@alcove/party-files/signingIdentityLocation";
import * as idFile from "@alcove/party-files/signingIdentityFile";
import { FileExistsError } from "@alcove/party-files/fileUtils";
import { handler, readConfigHints } from "../../../src/commands/fingerprint";
import {
  IDENTITY_EXAMPLE,
  IDENTITY_STILL_EXAMPLE,
  IDENTITY_STILL_PLACEHOLDER,
} from "../../../src/partyIdentity";
import { resolveSigningIdentity } from "../../../src/signingKey";
import {
  argv,
  captureStdio,
  snapshotDiagnosticSinkAndLevel,
} from "../../loggingTestSupport";
import { captureProcessExit } from "../../exitCapture";
import { platformAbsolutePath } from "../../platformPaths";
import {
  expectNoSigningFolder,
  withConfigHome,
  withSigningEnvironment,
} from "../../signingEnvironment";

let dir: string;
const noopLog = { warn: () => {}, info: () => {} };

snapshotDiagnosticSinkAndLevel();

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "alcove-fp-test-")),
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// --- resolveSigningIdentity (lazy create / load / regenerate) ----------------

test("creates the identity on first use and persists it", async () => {
  const idPath = path.join(dir, "id.json");
  const { identity, action } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A, Agency A",
    force: false,
    log: noopLog,
  });
  expect(action).toBe("Created");
  expect(identity.certificate.identity).toBe("Party A, Agency A");
  expect(fs.existsSync(idPath)).toBe(true);
});

test("loads the existing identity on a second run (same fingerprint)", async () => {
  const idPath = path.join(dir, "id.json");
  const first = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: false,
    log: noopLog,
  });
  const second = await resolveSigningIdentity({
    identityPath: idPath,
    force: false,
    log: noopLog,
  });
  expect(second.action).toBe("Loaded");
  expect(await computeCertificateFingerprint(second.identity.certificate)).toBe(
    await computeCertificateFingerprint(first.identity.certificate),
  );
});

test("ignores --identity when an identity already exists, and warns", async () => {
  const idPath = path.join(dir, "id.json");
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: false,
    log: noopLog,
  });
  const warn = vi.fn();
  const info = vi.fn();
  const { identity, action } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Someone Else",
    force: false,
    log: { warn, info },
  });
  expect(action).toBe("Loaded");
  expect(identity.certificate.identity).toBe("Party A");
  expect(warn).toHaveBeenCalledOnce();
});

test("the ignored --identity warning names an unstatable label by class", async () => {
  // A bound label the terms cannot state may hold a private key, so this
  // warning names the class it is refused under and quotes none of it -- the
  // discipline the binding check in this command keeps.
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(
    idPath,
    await generateSigningIdentity(`Records Unit ${FAKE_KEY_IN_A_LABEL}`),
  );
  const warn = vi.fn();
  const info = vi.fn();
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Someone Else",
    force: false,
    log: { warn, info },
  });
  expect(warn).toHaveBeenCalledOnce();
  const message = warn.mock.calls[0]?.[0] as string;
  expect(message).toContain("--identity is ignored");
  expect(message).toContain("the linkage terms cannot state");
  expect(message).toContain("private key material");
  expect(message).toContain("Use --force to regenerate");
  expect(message).not.toContain("Records");
  expect(message).not.toContain("MIIBytes");
  expect(message).not.toContain("BEGIN OPENSSH PRIVATE KEY");
  expect(message).not.toContain("[redacted private key]");
});

test("the ignored --identity warning escapes a statable label it names", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(
    idPath,
    await generateSigningIdentity("Santé Publique"),
  );
  const warn = vi.fn();
  const info = vi.fn();
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Someone Else",
    force: false,
    log: { warn, info },
  });
  const message = warn.mock.calls[0]?.[0] as string;
  expect(message).toContain('"Sant\\xe9 Publique"');
  // Escaped once: a second pass would double the backslash the first wrote.
  expect(message).not.toContain("\\\\xe9");
  expect(/[^\t\x20-\x7e]/.test(message)).toBe(false);
});

test("--force regenerates a new key with a new fingerprint", async () => {
  const idPath = path.join(dir, "id.json");
  const first = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: false,
    log: noopLog,
  });
  const regenerated = await resolveSigningIdentity({
    identityPath: idPath,
    force: true,
    log: noopLog,
  });
  expect(regenerated.action).toBe("Regenerated");
  // same bound identity (re-key), different fingerprint
  expect(regenerated.identity.certificate.identity).toBe("Party A");
  expect(
    await computeCertificateFingerprint(regenerated.identity.certificate),
  ).not.toBe(await computeCertificateFingerprint(first.identity.certificate));
  // the new identity is the one now persisted
  const onDisk = await loadSigningIdentity(idPath);
  expect(onDisk).toEqual({
    ...regenerated.identity,
    version: SIGNING_IDENTITY_V2_VERSION,
  });
});

test.skipIf(process.platform === "win32")(
  "--force through a symlink writes the new identity into the file the link names, owner-only, and keeps the link",
  async () => {
    const realDir = path.join(dir, "keep");
    fs.mkdirSync(realDir);
    const realPath = path.join(realDir, "id.json");
    idFile.saveSigningIdentity(
      realPath,
      await generateSigningIdentity("Party A"),
    );
    fs.chmodSync(realPath, 0o644);
    const linkPath = path.join(dir, "id.json");
    fs.symlinkSync(realPath, linkPath);
    const warn = vi.fn();
    const { identity, action } = await resolveSigningIdentity({
      identityPath: linkPath,
      force: true,
      log: { warn, info: () => {} },
    });
    expect(action).toBe("Regenerated");
    expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(fs.readlinkSync(linkPath)).toBe(realPath);
    expect(
      await computeCertificateFingerprint(
        (await loadSigningIdentity(realPath))!.certificate,
      ),
    ).toBe(await computeCertificateFingerprint(identity.certificate));
    expect(fs.statSync(realPath).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(realDir)).toEqual(["id.json"]);
    expect(warn).not.toHaveBeenCalled();
  },
);

// An identity path the write cannot replace is refused before a key is
// generated, so no private key reaches a temp file beside or above it.
function entriesBelow(root: string): string[] {
  return fs.readdirSync(root, { recursive: true }).map(String).sort();
}

async function resolveRefused(
  identityPath: string,
  force: boolean,
): Promise<{ error: unknown; tempFilesOpened: string[] }> {
  const opened = vi.spyOn(fs, "openSync");
  try {
    const error = await resolveSigningIdentity({
      identityPath,
      identityArg: "Party A",
      force,
      log: noopLog,
    }).catch((err: unknown) => err);
    const tempFilesOpened = opened.mock.calls
      .map(([target]) => String(target))
      .filter((target) => target.includes(".tmp."));
    return { error, tempFilesOpened };
  } finally {
    opened.mockRestore();
  }
}

test.skipIf(process.platform === "win32").each([false, true])(
  "refuses a symbolic link that names no file before generating a key (force: %s)",
  async (force) => {
    const linkPath = path.join(dir, "id.json");
    fs.symlinkSync(path.join(dir, "missing.json"), linkPath);
    const before = entriesBelow(dir);
    const { error, tempFilesOpened } = await resolveRefused(linkPath, force);
    expect(error).toBeInstanceOf(UsageError);
    expect((error as Error).message).toBe(
      `signing identity file ${linkPath} is a symbolic link that names no ` +
        "file. Remove the link, point it at the identity file, or name the " +
        "identity file itself; no key was written.",
    );
    expect(tempFilesOpened).toEqual([]);
    expect(entriesBelow(dir)).toEqual(before);
    expect(fs.readlinkSync(linkPath)).toBe(path.join(dir, "missing.json"));
  },
);

test.skipIf(process.platform === "win32")(
  "refuses a symbolic link that cannot be followed before generating a key",
  async () => {
    const linkPath = path.join(dir, "id.json");
    fs.symlinkSync(linkPath, linkPath);
    const { error, tempFilesOpened } = await resolveRefused(linkPath, true);
    expect(error).toBeInstanceOf(UsageError);
    expect((error as Error).message).toBe(
      `signing identity file ${linkPath} is a symbolic link that cannot be ` +
        "followed (ELOOP). Remove the link, point it at the identity file, or " +
        "name the identity file itself; no key was written.",
    );
    expect(tempFilesOpened).toEqual([]);
    expect(fs.readdirSync(dir)).toEqual(["id.json"]);
  },
);

test.skipIf(process.platform === "win32").each([false, true])(
  "refuses a symbolic link to a folder before generating a key (force: %s)",
  async (force) => {
    const folder = path.join(dir, "keep", "folder");
    fs.mkdirSync(folder, { recursive: true });
    const linkPath = path.join(dir, "id.json");
    fs.symlinkSync(folder, linkPath);
    const before = entriesBelow(dir);
    const { error, tempFilesOpened } = await resolveRefused(linkPath, force);
    expect(error).toBeInstanceOf(UsageError);
    if (force)
      expect((error as Error).message).toBe(
        `signing identity file ${linkPath} exists but is not a regular file ` +
          `(directory, through a link to ${fs.realpathSync(folder)}). Remove ` +
          "or rename it, or name another identity file; no key was written.",
      );
    expect(tempFilesOpened).toEqual([]);
    expect(entriesBelow(dir)).toEqual(before);
    expect(fs.readlinkSync(linkPath)).toBe(folder);
  },
);

test.each([false, true])(
  "refuses a folder at the identity path before generating a key (force: %s)",
  async (force) => {
    const idPath = path.join(dir, "id.json");
    fs.mkdirSync(idPath);
    const before = entriesBelow(dir);
    const { error, tempFilesOpened } = await resolveRefused(idPath, force);
    expect(error).toBeInstanceOf(Error);
    if (force) {
      expect(error).toBeInstanceOf(UsageError);
      expect((error as Error).message).toBe(
        `signing identity file ${idPath} exists but is not a regular file ` +
          "(directory). Remove or rename it, or name another identity file; " +
          "no key was written.",
      );
    }
    expect(tempFilesOpened).toEqual([]);
    expect(entriesBelow(dir)).toEqual(before);
    expect(fs.statSync(idPath).isDirectory()).toBe(true);
  },
);

test.skipIf(process.platform === "win32")(
  "--force over a hard-linked identity warns that the other name keeps the previous key",
  async () => {
    const idPath = path.join(dir, "id.json");
    idFile.saveSigningIdentity(
      idPath,
      await generateSigningIdentity("Party A"),
    );
    const otherName = path.join(dir, "other.json");
    fs.linkSync(idPath, otherName);
    const before = fs.readFileSync(otherName, "utf8");
    const warn = vi.fn();
    await resolveSigningIdentity({
      identityPath: idPath,
      force: true,
      log: { warn, info: () => {} },
    });
    expect(warn).toHaveBeenCalledWith(
      `signing identity file ${idPath} has another name (a hard link). This ` +
        `run writes a new file at ${idPath}, and the other name keeps the ` +
        `previous signing private key. Use ${idPath} wherever the file is ` +
        "needed, or remove the other name.",
    );
    expect(fs.readFileSync(otherName, "utf8")).toBe(before);
    expect(fs.statSync(idPath).nlink).toBe(1);
  },
);

test("--force with --identity rebinds to a new identity string", async () => {
  const idPath = path.join(dir, "id.json");
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: false,
    log: noopLog,
  });
  const { identity, action } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A, renamed",
    force: true,
    log: noopLog,
  });
  expect(action).toBe("Regenerated");
  expect(identity.certificate.identity).toBe("Party A, renamed");
});

test("errors when no identity is available to create one", async () => {
  const idPath = path.join(dir, "id.json");
  await expect(
    resolveSigningIdentity({
      identityPath: idPath,
      force: false,
      log: noopLog,
    }),
  ).rejects.toThrow(UsageError);
  expect(fs.existsSync(idPath)).toBe(false);
});

test("a corrupt identity file is an error without --force", async () => {
  const idPath = path.join(dir, "id.json");
  fs.writeFileSync(idPath, "{ not valid json");
  await expect(
    resolveSigningIdentity({
      identityPath: idPath,
      identityArg: "Recovered",
      force: false,
      log: noopLog,
    }),
  ).rejects.toThrow(UsageError);
});

test("--force regenerates over a corrupt identity file", async () => {
  const idPath = path.join(dir, "id.json");
  fs.writeFileSync(idPath, "{ not valid json");
  const warn = vi.fn();
  const info = vi.fn();
  const { identity, action } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Recovered",
    force: true,
    log: { warn, info },
  });
  expect(action).toBe("Regenerated");
  expect(identity.certificate.identity).toBe("Recovered");
  expect(info).not.toHaveBeenCalled();
  expect(warn.mock.calls).toEqual([
    [
      `Replacing the signing identity at ${idPath}: it is not a signing ` +
        "identity this version can read. --force makes a new key, and " +
        "partners who saved the old fingerprint must trust the new one.",
    ],
  ]);
  // the file is now a valid, loadable identity
  await expect(loadSigningIdentity(idPath)).resolves.toEqual({
    ...identity,
    version: SIGNING_IDENTITY_V2_VERSION,
  });
});

test("--force over an identity this version cannot move warns once, without the load's replacement command", async () => {
  const idPath = path.join(dir, "id.json");
  const mixed = await generateSigningIdentity("Party A", { format: "v2" });
  fs.writeFileSync(
    idPath,
    JSON.stringify({ ...mixed, version: SIGNING_IDENTITY_VERSION }),
    { mode: 0o600 },
  );
  const warn = vi.fn();
  const info = vi.fn();
  const { newKeyWarned } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Recovered",
    force: true,
    log: { warn, info },
  });
  expect(newKeyWarned).toBe(true);
  expect(info).not.toHaveBeenCalled();
  expect(warn.mock.calls).toEqual([
    [
      `Replacing the signing identity at ${idPath}: it is in an older ` +
        "format this version cannot use. --force makes a new key, and " +
        "partners who saved the old fingerprint must trust the new one.",
    ],
  ]);
});

test("on a lost create race, adopts the winner's identity instead of failing", async () => {
  const idPath = path.join(dir, "id.json");
  // A "winner" process has already written a valid identity to disk.
  idFile.saveSigningIdentity(
    idPath,
    await generateSigningIdentity("Winner Party"),
  );
  const realLoad = idFile.loadSigningIdentity;
  let calls = 0;
  const spy = vi
    .spyOn(idFile, "loadSigningIdentity")
    .mockImplementation(async (p: string) => {
      calls += 1;
      // First call is resolve's existence check: report absent so it attempts
      // an exclusive create and then loses the race to the file on disk. The
      // recovery re-load (second call) uses the real implementation.
      return calls === 1 ? undefined : realLoad(p);
    });
  try {
    const warn = vi.fn();
    const info = vi.fn();
    const { identity, action } = await resolveSigningIdentity({
      identityPath: idPath,
      identityArg: "Loser Party",
      force: false,
      log: { warn, info },
    });
    expect(action).toBe("Loaded");
    expect(identity.certificate.identity).toBe("Winner Party");
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledOnce();
    expect(info.mock.calls[0]?.[0]).toBe(
      "another process created the signing identity concurrently; using the " +
        "existing file rather than overwriting it.",
    );
    // proves the race path ran: existence check + recovery re-load
    expect(calls).toBeGreaterThanOrEqual(2);
  } finally {
    spy.mockRestore();
  }
});

test("on a lost create race, no divergence warning fires for the discarded local intent", async () => {
  const idPath = path.join(dir, "id.json");
  // The winner's on-disk identity matches the config; only this invocation's
  // discarded intent diverges. The identity in effect is the winner's, so there
  // is nothing to warn about -- the discarded intent binds nothing.
  idFile.saveSigningIdentity(
    idPath,
    await generateSigningIdentity("Config Party"),
  );
  const realLoad = idFile.loadSigningIdentity;
  let calls = 0;
  const spy = vi
    .spyOn(idFile, "loadSigningIdentity")
    .mockImplementation(async (p: string) => {
      calls += 1;
      return calls === 1 ? undefined : realLoad(p);
    });
  try {
    const warn = vi.fn();
    const info = vi.fn();
    const { identity, action } = await resolveSigningIdentity({
      identityPath: idPath,
      identityArg: "Loser Party",
      configIdentity: "Config Party",
      force: false,
      log: { warn, info },
    });
    expect(action).toBe("Loaded");
    expect(identity.certificate.identity).toBe("Config Party");
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledOnce();
    expect(info.mock.calls[0][0]).not.toContain("linkage_terms.identity");
  } finally {
    spy.mockRestore();
  }
});

test("retries the exclusive create after the winner vanishes, then creates", async () => {
  const idPath = path.join(dir, "id.json");
  const realSave = idFile.saveSigningIdentity;
  let saveCalls = 0;
  const saveSpy = vi
    .spyOn(idFile, "saveSigningIdentity")
    .mockImplementation((p, id, opts) => {
      saveCalls += 1;
      // First attempt loses the race; on the second the path is free again.
      if (saveCalls === 1) throw new FileExistsError(p);
      realSave(p, id, opts);
    });
  // The existence check and the post-failure recovery read both report the file
  // absent (the winner vanished), so the loop retries rather than adopting.
  const loadSpy = vi
    .spyOn(idFile, "loadSigningIdentity")
    .mockResolvedValue(undefined);
  try {
    const { identity, action } = await resolveSigningIdentity({
      identityPath: idPath,
      identityArg: "Party A",
      force: false,
      log: noopLog,
    });
    expect(action).toBe("Created");
    expect(identity.certificate.identity).toBe("Party A");
    expect(saveCalls).toBe(2); // proves the create was retried, not abandoned
  } finally {
    saveSpy.mockRestore();
    loadSpy.mockRestore();
  }
});

test("fails with a usage error (not a stale exists error) when a create race flaps", async () => {
  const idPath = path.join(dir, "id.json");
  // Every exclusive create loses the race and every recovery read finds the file
  // gone -- a pathological create/delete flap. The bounded retry must give up
  // with a UsageError, never re-throw the (non-UsageError) FileExistsError for a
  // file that no longer exists.
  const saveSpy = vi
    .spyOn(idFile, "saveSigningIdentity")
    .mockImplementation((p) => {
      throw new FileExistsError(p);
    });
  const loadSpy = vi
    .spyOn(idFile, "loadSigningIdentity")
    .mockResolvedValue(undefined);
  try {
    await expect(
      resolveSigningIdentity({
        identityPath: idPath,
        identityArg: "Party A",
        force: false,
        log: noopLog,
      }),
    ).rejects.toThrow(UsageError);
  } finally {
    saveSpy.mockRestore();
    loadSpy.mockRestore();
  }
});

test("falls back to the config identity when --identity is absent", async () => {
  const idPath = path.join(dir, "id.json");
  const warn = vi.fn();
  const info = vi.fn();
  const { identity, action } = await resolveSigningIdentity({
    identityPath: idPath,
    configIdentity: "Configured Party",
    force: false,
    log: { warn, info },
  });
  expect(action).toBe("Created");
  expect(identity.certificate.identity).toBe("Configured Party");
  // nothing to diverge from: the bound identity IS the config's
  expect(warn).not.toHaveBeenCalled();
});

// --- the label bound into the certificate ------------------------------------

/** A control character by code point, so the fixtures below stay printable
 * ASCII in the source while holding the byte under test. */
const control = (code: number): string => String.fromCharCode(code);

test.each([
  ["a NUL", `Party${control(0x00)}A`],
  ["a line feed", "Party\nA"],
  ["a terminal escape", `Party ${control(0x1b)}[31mA`],
  ["a DEL", `Party${control(0x7f)}A`],
  ["a C1 byte", `Party${control(0x9b)}A`],
])(
  "refuses to bind an identity holding %s, and writes no file",
  async (_label, identityArg) => {
    // The label is bound into a long-lived certificate the partner pins and
    // DISPLAYS long after this run, and it reaches this command without passing
    // through the linkage-terms schema that refuses these characters on every
    // other route into the same field.
    const idPath = path.join(dir, "id.json");
    await expect(
      resolveSigningIdentity({
        identityPath: idPath,
        identityArg,
        force: false,
        log: noopLog,
      }),
    ).rejects.toThrow(UsageError);
    expect(fs.existsSync(idPath)).toBe(false);
  },
);

test("the refusal names the shape rule and never echoes the label back", async () => {
  const idPath = path.join(dir, "id.json");
  let caught: unknown;
  try {
    await resolveSigningIdentity({
      identityPath: idPath,
      identityArg: `Party${control(0x07)}Secret-Looking-Value`,
      force: false,
      log: noopLog,
    });
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(UsageError);
  const message = (caught as Error).message;
  expect(message).toContain("must not contain control characters");
  expect(message).toContain("--identity");
  expect(message).toContain("linkage_terms.identity");
  expect(message).not.toContain("Secret-Looking-Value");
});

/** The nine Unicode bidirectional embedding, override and isolate characters
 * (UAX #9), written by code point so the fixtures below stay readable. */
const TEXT_DIRECTION_CODE_POINTS = [
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
];

test.each(
  TEXT_DIRECTION_CODE_POINTS.map((code) => [
    `U+${code.toString(16).toUpperCase()}`,
    String.fromCodePoint(code),
  ]),
)(
  "refuses to bind an identity holding %s, and writes no file",
  async (_label, character) => {
    // A layout scope opened in the label outlives it and reorders the copy the
    // certificate's identity is displayed beside, wherever a partner reads the
    // fingerprint they pinned. The terms document refuses this class in the
    // same field, and this command binds the value without parsing terms.
    const idPath = path.join(dir, "id.json");
    await expect(
      resolveSigningIdentity({
        identityPath: idPath,
        identityArg: `Party${character}A`,
        force: false,
        log: noopLog,
      }),
    ).rejects.toThrow(UsageError);
    expect(fs.existsSync(idPath)).toBe(false);
  },
);

test("the direction refusal names its own rule and echoes no label byte", async () => {
  const idPath = path.join(dir, "id.json");
  let caught: unknown;
  try {
    await resolveSigningIdentity({
      identityPath: idPath,
      identityArg: `Party${String.fromCodePoint(0x202e)}Secret-Looking-Value`,
      force: false,
      log: noopLog,
    });
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(UsageError);
  const message = (caught as Error).message;
  // Its own sentence, not the control class's: an operator told to remove a
  // control character would not find one in this label.
  expect(message).toContain("must not contain a text-direction character");
  expect(message).not.toContain("must not contain control characters");
  expect(message).toContain("--identity");
  expect(message).toContain("linkage_terms.identity");
  expect(message).not.toContain("Secret-Looking-Value");
  expect(message).not.toContain(String.fromCodePoint(0x202e));
});

/** An obviously fake key block on one line, since the label refuses a line feed
 * before the key rule is reached. */
const FAKE_KEY_IN_A_LABEL =
  "-----BEGIN OPENSSH PRIVATE KEY----- MIIBytes -----END OPENSSH PRIVATE KEY-----";

test.each([
  ["a whole key block", `Party A ${FAKE_KEY_IN_A_LABEL}`],
  ["a key block with no END marker", "Party A -----BEGIN RSA PRIVATE KEY-----"],
])(
  "refuses to bind an identity holding %s, and writes no file",
  async (_label, identityArg) => {
    // The terms document refuses a key-bearing identity where it is decoded, so
    // a certificate bound to one here could never be named by the terms the
    // exchange agrees under: its holder would meet a divergence with no config
    // edit that reconciles it.
    const idPath = path.join(dir, "id.json");
    await expect(
      resolveSigningIdentity({
        identityPath: idPath,
        identityArg,
        force: false,
        log: noopLog,
      }),
    ).rejects.toThrow(UsageError);
    expect(fs.existsSync(idPath)).toBe(false);
  },
);

test("the key refusal names its own rule and echoes no part of the key", async () => {
  const idPath = path.join(dir, "id.json");
  let caught: unknown;
  try {
    await resolveSigningIdentity({
      identityPath: idPath,
      identityArg: `Party A ${FAKE_KEY_IN_A_LABEL}`,
      force: false,
      log: noopLog,
    });
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(UsageError);
  const message = (caught as Error).message;
  expect(message).toContain("must not contain private key material");
  expect(message).not.toContain("must not contain control characters");
  expect(message).toContain("--identity");
  expect(message).toContain("linkage_terms.identity");
  // Refused rather than redacted: neither the material nor the marker that
  // stands in for it is written back to the operator.
  expect(message).not.toContain("MIIBytes");
  expect(message).not.toContain("BEGIN OPENSSH PRIVATE KEY");
  expect(message).not.toContain("[redacted private key]");
});

test("a key-bearing label from the config is refused too", async () => {
  const idPath = path.join(dir, "id.json");
  await expect(
    resolveSigningIdentity({
      identityPath: idPath,
      configIdentity: `Party A ${FAKE_KEY_IN_A_LABEL}`,
      force: false,
      log: noopLog,
    }),
  ).rejects.toThrow(UsageError);
  expect(fs.existsSync(idPath)).toBe(false);
});

test("binds an identity that mentions a private key without holding one", () =>
  expect(
    resolveSigningIdentity({
      identityPath: path.join(dir, "mentions-a-key.json"),
      identityArg: "Party A, private key holder, keys@party-a.gov",
      force: false,
      log: noopLog,
    }),
  ).resolves.toMatchObject({ action: "Created" }));

test("a text-direction label from the config is refused too", async () => {
  // linkage_terms.identity is the other route into the same binding, so it
  // takes the same rule.
  const idPath = path.join(dir, "id.json");
  await expect(
    resolveSigningIdentity({
      identityPath: idPath,
      configIdentity: `Party${String.fromCodePoint(0x2066)}A`,
      force: false,
      log: noopLog,
    }),
  ).rejects.toThrow(UsageError);
  expect(fs.existsSync(idPath)).toBe(false);
});

test.each([
  ["U+200E", "\u200e"],
  ["U+200F", "\u200f"],
  ["U+061C", "\u061c"],
])("binds an identity holding the direction mark %s", async (label, mark) => {
  // The implicit marks open no scope reaching past the characters around them,
  // so they are admitted here exactly as the terms document admits them; a
  // party writing its name in a right-to-left script may need one.
  const idPath = path.join(dir, `${label}.json`);
  const bound = `Party${mark}A`;
  const { identity, action } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: bound,
    force: false,
    log: noopLog,
  });
  expect(action).toBe("Created");
  expect(identity.certificate.identity).toBe(bound);
});

test("refuses a label longer than the bound the linkage terms hold", async () => {
  const idPath = path.join(dir, "id.json");
  await expect(
    resolveSigningIdentity({
      identityPath: idPath,
      identityArg: "A".repeat(MAX_TEXT_LENGTH + 1),
      force: false,
      log: noopLog,
    }),
  ).rejects.toThrow(UsageError);
  expect(fs.existsSync(idPath)).toBe(false);
  // The bound itself is admissible, so what was added is the terms document's
  // ceiling rather than a stricter rule smuggled in beside it.
  const { action } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "A".repeat(MAX_TEXT_LENGTH),
    force: false,
    log: noopLog,
  });
  expect(action).toBe("Created");
});

test("a control-character label from the config is refused too", async () => {
  // linkage_terms.identity is the other route into the same binding, so it takes
  // the same rule: a config value the terms schema would refuse cannot enter a
  // certificate through this command either.
  const idPath = path.join(dir, "id.json");
  await expect(
    resolveSigningIdentity({
      identityPath: idPath,
      configIdentity: `Party${control(0x01)}A`,
      force: false,
      log: noopLog,
    }),
  ).rejects.toThrow(UsageError);
  expect(fs.existsSync(idPath)).toBe(false);
});

test("a --force re-key passing a bad label forward is refused", async () => {
  // A re-key binds the EXISTING label into a new certificate, so the check is
  // about what that certificate would hold rather than about how the value
  // arrived; the remedy is a clean --identity, and the old file survives until
  // one is given.
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(
    idPath,
    await generateSigningIdentity(`Party${control(0x00)}A`),
  );
  const before = fs.readFileSync(idPath, "utf8");
  await expect(
    resolveSigningIdentity({ identityPath: idPath, force: true, log: noopLog }),
  ).rejects.toThrow(UsageError);
  expect(fs.readFileSync(idPath, "utf8")).toBe(before);
  const { action, identity } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: true,
    log: noopLog,
  });
  expect(action).toBe("Regenerated");
  expect(identity.certificate.identity).toBe("Party A");
});

// --- creation-time divergence from linkage_terms.identity --------------------

test("warns when the bound identity diverges from the config identity", async () => {
  const idPath = path.join(dir, "id.json");
  const warn = vi.fn();
  const info = vi.fn();
  const { identity, action } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    configIdentity: "Party A, Agency A, a@agency-a.gov",
    force: false,
    log: { warn, info },
  });
  // warned, but still created and bound to the requested identity
  expect(action).toBe("Created");
  expect(identity.certificate.identity).toBe("Party A");
  expect(warn).toHaveBeenCalledOnce();
  const message = warn.mock.calls[0]?.[0] as string;
  // both values are named, along with the downstream consequence
  expect(message).toContain('"Party A"');
  expect(message).toContain('"Party A, Agency A, a@agency-a.gov"');
  expect(message).toContain("linkage_terms.identity");
  expect(message).toContain("reject");
  // `alcove identity fingerprint` sends nothing, so it reports and prints the
  // fingerprint. What it must not leave unsaid is that the exchange command
  // disposes of the same divergence differently: it refuses the run.
  expect(message).toContain("refused before it runs");
});

test("a non-ASCII label is escaped where the warning is logged", async () => {
  // This log sink is where these values get their one escape pass
  // (CONTRIBUTING.md, Operator-facing escaping), via the shared party-identity
  // helper, which rewrites everything outside printable ASCII. The bound label
  // is one the terms admit: a label holding a control or text-direction
  // character takes the re-key branch below, which quotes no label at all, so
  // this branch is where the bound value still reaches the sink.
  const idPath = path.join(dir, "id.json");
  const warn = vi.fn();
  const info = vi.fn();
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Sant\u00e9 Publique",
    configIdentity: `Agency\nA`,
    force: false,
    log: { warn, info },
  });
  const message = warn.mock.calls[0]?.[0] as string;
  expect(message).toContain("Sant\\xe9 Publique");
  // Escaped once: a second pass would double the backslash the first wrote.
  expect(message).not.toContain("\\\\xe9");
  expect(message).toContain("Agency\\x0aA");
  expect(/[^\t\x20-\x7e]/.test(message)).toBe(false);
});

test("a bound label the terms cannot state warns with the re-key exit", async () => {
  // A new binding holding any of these is refused outright by the binding check
  // above, but the certificate schema admits one already bound, so a loaded file
  // is how such a label reaches this sink. Its holder cannot author
  // linkage_terms.identity to match it -- the terms refuse every one of these
  // rules -- so the warning names the exit that exists, a re-key, and quotes no
  // part of the label.
  const esc = String.fromCharCode(0x1b);
  for (const [index, label] of [
    `Records ${esc}[31mUnit`,
    "Records \u202eUnit",
    `Records Unit ${FAKE_KEY_IN_A_LABEL}`,
    `Records Unit ${"o".repeat(MAX_TEXT_LENGTH)}`,
  ].entries()) {
    const idPath = path.join(dir, `id-${index}.json`);
    const warn = vi.fn();
    const info = vi.fn();
    idFile.saveSigningIdentity(idPath, await generateSigningIdentity(label));
    await resolveSigningIdentity({
      identityPath: idPath,
      configIdentity: "Agency A",
      force: false,
      log: { warn, info },
    });
    expect(warn).toHaveBeenCalledOnce();
    const message = warn.mock.calls[0]?.[0] as string;
    expect(message).toContain("the linkage terms cannot state");
    expect(message).toContain("alcove identity fingerprint --force --identity");
    expect(message).toContain("pin the new fingerprint");
    // The config edit the terms make impossible is not among the remedies.
    expect(message).not.toContain("Set linkage_terms.identity to the name");
    // No byte of the label reaches the operator, raw or escaped; the config
    // value it diverges from is still named, since that is the one to act on.
    expect(message).not.toContain("Records");
    expect(message).not.toContain("\\x1b");
    expect(message).not.toContain("\\u202e");
    expect(message).not.toContain("MIIBytes");
    expect(message).not.toContain("BEGIN OPENSSH PRIVATE KEY");
    expect(message).not.toContain("[redacted private key]");
    expect(message).toContain('"Agency A"');
    expect(/[^\t\x20-\x7e]/.test(message)).toBe(false);
  }
});

test("is silent when the bound identity matches the config identity", async () => {
  const idPath = path.join(dir, "id.json");
  const warn = vi.fn();
  const info = vi.fn();
  const { identity } = await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    configIdentity: "Party A",
    force: false,
    log: { warn, info },
  });
  expect(identity.certificate.identity).toBe("Party A");
  expect(warn).not.toHaveBeenCalled();
});

test("is silent when the config has no linkage_terms.identity", async () => {
  const idPath = path.join(dir, "id.json");
  const warn = vi.fn();
  const info = vi.fn();
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: false,
    log: { warn, info },
  });
  expect(warn).not.toHaveBeenCalled();
});

test("an empty config identity is treated as absent, not as a divergence", async () => {
  const idPath = path.join(dir, "id.json");
  const warn = vi.fn();
  const info = vi.fn();
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    configIdentity: "",
    force: false,
    log: { warn, info },
  });
  expect(warn).not.toHaveBeenCalled();
});

test("a --force re-key that keeps a divergent bound identity warns", async () => {
  const idPath = path.join(dir, "id.json");
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: false,
    log: noopLog,
  });
  // No --identity, so the re-key passes the existing binding forward; it is
  // still the identity the new certificate is bound to.
  const warn = vi.fn();
  const info = vi.fn();
  const { action } = await resolveSigningIdentity({
    identityPath: idPath,
    configIdentity: "Party A, Agency A",
    force: true,
    log: { warn, info },
  });
  expect(action).toBe("Regenerated");
  expect(warn).toHaveBeenCalledOnce();
  expect(warn.mock.calls[0]?.[0]).toContain("linkage_terms.identity");
});

test("loading an existing divergent identity warns on every run", async () => {
  const idPath = path.join(dir, "id.json");
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: false,
    log: noopLog,
  });
  // A config edited after the binding was made leaves the divergence standing,
  // and nothing else re-reports it: the load path is the only place a routine
  // run sees it.
  const warn = vi.fn();
  const info = vi.fn();
  const { action } = await resolveSigningIdentity({
    identityPath: idPath,
    configIdentity: "Party A, Agency A",
    force: false,
    log: { warn, info },
  });
  expect(action).toBe("Loaded");
  expect(warn).toHaveBeenCalledOnce();
  const message = warn.mock.calls[0]?.[0] as string;
  expect(message).toContain('"Party A"');
  expect(message).toContain('"Party A, Agency A"');
  expect(message).toContain("linkage_terms.identity");
  expect(message).toContain("reject");

  // Nagging by design: the second run repeats it rather than remembering that
  // the first one warned.
  const warnAgain = vi.fn();
  await resolveSigningIdentity({
    identityPath: idPath,
    configIdentity: "Party A, Agency A",
    force: false,
    log: { warn: warnAgain, info: vi.fn() },
  });
  expect(warnAgain).toHaveBeenCalledOnce();
});

test("loading a matching identity stays silent", async () => {
  const idPath = path.join(dir, "id.json");
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: false,
    log: noopLog,
  });
  const warn = vi.fn();
  const info = vi.fn();
  const { action } = await resolveSigningIdentity({
    identityPath: idPath,
    configIdentity: "Party A",
    force: false,
    log: { warn, info },
  });
  expect(action).toBe("Loaded");
  expect(warn).not.toHaveBeenCalled();
});

test("loading with no config identity stays silent", async () => {
  const idPath = path.join(dir, "id.json");
  await resolveSigningIdentity({
    identityPath: idPath,
    identityArg: "Party A",
    force: false,
    log: noopLog,
  });
  const warn = vi.fn();
  const info = vi.fn();
  const { action } = await resolveSigningIdentity({
    identityPath: idPath,
    force: false,
    log: { warn, info },
  });
  expect(action).toBe("Loaded");
  expect(warn).not.toHaveBeenCalled();
});

test("an adopted concurrent identity that diverges warns", async () => {
  const idPath = path.join(dir, "id.json");
  // The winner's on-disk binding is what this run ends up using, so it is the
  // value the config is compared against -- not this invocation's discarded
  // --identity intent, which matches the config here and binds nothing.
  idFile.saveSigningIdentity(
    idPath,
    await generateSigningIdentity("Winner Party"),
  );
  const realLoad = idFile.loadSigningIdentity;
  let calls = 0;
  const spy = vi
    .spyOn(idFile, "loadSigningIdentity")
    .mockImplementation(async (p: string) => {
      calls += 1;
      return calls === 1 ? undefined : realLoad(p);
    });
  try {
    const warn = vi.fn();
    const info = vi.fn();
    const { identity, action } = await resolveSigningIdentity({
      identityPath: idPath,
      identityArg: "Config Party",
      configIdentity: "Config Party",
      force: false,
      log: { warn, info },
    });
    expect(action).toBe("Loaded");
    expect(identity.certificate.identity).toBe("Winner Party");
    expect(info.mock.calls.map((c) => c[0] as string)).toEqual([
      expect.stringContaining("another process created"),
    ]);
    const messages = warn.mock.calls.map((c) => c[0] as string);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("linkage_terms.identity");
    expect(messages[0]).toContain('"Winner Party"');
  } finally {
    spy.mockRestore();
  }
});

test("handler puts the divergence warning on stderr, leaving stdout the bare value", async () => {
  const idPath = path.join(dir, "id.json");
  const cfg = path.join(dir, "alcove.yaml");
  fs.writeFileSync(cfg, "linkage_terms:\n  identity: Party From Config\n");
  const { stdoutWrites, stderrWrites, restore } = captureStdio();
  // console.log is vitest-intercepted, so it never reaches the stdout spy;
  // collect it into the same buffer to see everything a run puts on stdout.
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutWrites.push(args.map((a) => String(a)).join(" ") + "\n");
    });
  try {
    await handler(
      argv({
        identity: "Party A",
        "identity-file": idPath,
        "config-file": cfg,
        force: false,
      }),
    );
  } finally {
    logSpy.mockRestore();
    restore();
  }
  const stored = await loadSigningIdentity(idPath);
  if (stored === undefined) throw new Error("the identity was not persisted");
  const fingerprint = await computeCertificateFingerprint(stored.certificate);
  // stdout holds the value and nothing else, so `FP=$(alcove identity fingerprint)`
  // captures a clean fingerprint even when the warning fires.
  expect(stdoutWrites.join("")).toBe(`${fingerprint}\n`);
  expect(stderrWrites.join("")).toContain("linkage_terms.identity");
  expect(stderrWrites.join("")).toContain("Party From Config");
});

test("handler warns on a divergent load and still prints the bare value", async () => {
  const idPath = path.join(dir, "id.json");
  const cfg = path.join(dir, "alcove.yaml");
  // The identity was bound before the config named a different party -- the
  // routine re-run that used to print the fingerprint and nothing else.
  const stored = await generateSigningIdentity("Party A");
  idFile.saveSigningIdentity(idPath, stored);
  fs.writeFileSync(cfg, "linkage_terms:\n  identity: Party From Config\n");
  const { stdoutWrites, stderrWrites, restore } = captureStdio();
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...args: unknown[]) => {
      stdoutWrites.push(args.map((a) => String(a)).join(" ") + "\n");
    });
  try {
    await handler(
      argv({
        "identity-file": idPath,
        "config-file": cfg,
        force: false,
      }),
    );
  } finally {
    logSpy.mockRestore();
    restore();
  }
  const fingerprint = await computeCertificateFingerprint(stored.certificate);
  expect(stdoutWrites.join("")).toBe(`${fingerprint}\n`);
  const stderr = stderrWrites.join("");
  expect(stderr).toContain("Loaded signing identity");
  expect(stderr).toContain("linkage_terms.identity");
  expect(stderr).toContain("Party From Config");
  expect(stderr).toContain("Party A");
  // The identity file is untouched by a load that warns.
  await expect(loadSigningIdentity(idPath)).resolves.toEqual({
    ...stored,
    version: SIGNING_IDENTITY_V2_VERSION,
  });
});

// --- handler: no identity path named -----------------------------------------

/** Run the handler with `process.exit` stubbed to throw, collecting everything
 * that reached stdout (including console.log, which vitest intercepts) and
 * stderr. Runs from `dir`, which holds no `alcove.yaml` unless a test writes
 * one. */
async function runFingerprint(options: Record<string, unknown>): Promise<{
  stdout: string;
  stderr: string;
  thrown: unknown;
}> {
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
    await handler({
      _: [],
      $0: "alcove",
      force: false,
      ...options,
    } as unknown as Arguments);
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

test("with no path named, the handler creates the identity in an owner-only signing folder and prints only its fingerprint", async () => {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
  try {
    const folder = path.join(configHome, "alcove");
    const idPath = path.join(folder, "alcove-signing-identity.json");
    const { stdout, stderr, thrown } = await withConfigHome(configHome, () =>
      runFingerprint({ identity: "Party A" }),
    );
    expect(thrown).toBeUndefined();
    const stored = await loadSigningIdentity(idPath);
    if (stored === undefined) throw new Error("the identity was not persisted");
    expect(stdout).toBe(
      `${await computeCertificateFingerprint(stored.certificate)}\n`,
    );
    if (process.platform !== "win32")
      expect(fs.statSync(folder).mode & 0o777).toBe(0o700);
    expect(stderr).toContain(
      `Created signing identity at ${idPath}, in your signing folder.`,
    );
    expect(stderr).toContain("It is optional");
    expect(fs.readdirSync(dir)).toEqual([]);
  } finally {
    fs.rmSync(configHome, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32").each([0o000, 0o022])(
  "under umask %o the signing folder is created 0700 and the identity 0600",
  async (umask) => {
    const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
    const previous = process.umask(umask);
    try {
      const folder = path.join(configHome, "alcove");
      const { thrown } = await withConfigHome(configHome, () =>
        runFingerprint({ identity: "Party A" }),
      );
      expect(thrown).toBeUndefined();
      expect(fs.statSync(folder).mode & 0o777).toBe(0o700);
      expect(
        fs.statSync(path.join(folder, "alcove-signing-identity.json")).mode &
          0o777,
      ).toBe(0o600);
    } finally {
      process.umask(previous);
      fs.rmSync(configHome, { recursive: true, force: true });
    }
  },
);

test("a linkage_terms.identity holding an unpaired surrogate is a usage error before anything is created", async () => {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
  try {
    fs.writeFileSync(
      path.join(dir, "alcove.yaml"),
      'linkage_terms:\n  identity: "Party \\uD800 A"\n',
    );
    const { thrown, stderr } = await withConfigHome(configHome, () =>
      runFingerprint({}),
    );
    expect(String(thrown)).toContain("exit:64");
    expect(stderr).toContain(
      "the name to bind to the signing key cannot be used: " +
        "a linkage terms text value must not contain an unpaired UTF-16 " +
        "surrogate. Supply one that has none, through --identity or " +
        "linkage_terms.identity.",
    );
    expectNoSigningFolder(configHome);
    expect(fs.readdirSync(dir)).toEqual(["alcove.yaml"]);
  } finally {
    fs.rmSync(configHome, { recursive: true, force: true });
  }
});

test.each([
  ["the placeholder", "REPLACE_WITH_YOUR_IDENTITY"],
  ["blank", "   "],
])(
  "a name that is %s makes no identity, from the configuration or --identity",
  async (_, name) => {
    const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
    const text = `linkage_terms:\n  identity: "${name}"\n`;
    try {
      fs.writeFileSync(path.join(dir, "alcove.yaml"), text);
      const unavailable = "no identity available to create a signing identity";
      for (const [options, refusal] of [
        [{}, unavailable],
        [
          { identity: name },
          name.trim() === "" ? unavailable : IDENTITY_STILL_PLACEHOLDER,
        ],
      ] as const) {
        const { stderr, thrown } = await withConfigHome(configHome, () =>
          runFingerprint(options),
        );
        expect(String(thrown)).toContain("exit:64");
        expect(stderr).toContain(refusal);
      }
      expectNoSigningFolder(configHome);
      expect(fs.readdirSync(dir)).toEqual(["alcove.yaml"]);
      expect(fs.readFileSync(path.join(dir, "alcove.yaml"), "utf8")).toBe(text);
    } finally {
      fs.rmSync(configHome, { recursive: true, force: true });
    }
  },
);

test.each([
  ["the placeholder", "REPLACE_WITH_YOUR_IDENTITY", IDENTITY_STILL_PLACEHOLDER],
  ["the example", IDENTITY_EXAMPLE, IDENTITY_STILL_EXAMPLE],
])(
  "--identity that is %s exits 64 and changes no file, with or without --force",
  async (_, identity, refusal) => {
    fs.writeFileSync(
      path.join(dir, "alcove.yaml"),
      "linkage_terms:\n  identity: Party C\n",
    );
    const idPath = path.join(dir, "id.json");
    for (const force of [false, true]) {
      const { stdout, stderr, thrown } = await runFingerprint({
        identity,
        "identity-file": idPath,
        force,
      });
      expect((thrown as Error).message).toBe("exit:64");
      expect(stdout).toBe("");
      expect(stderr).toContain(refusal);
    }
    expect(fs.readdirSync(dir)).toEqual(["alcove.yaml"]);
  },
);

test("a blank --identity counts as absent", async () => {
  fs.writeFileSync(
    path.join(dir, "alcove.yaml"),
    "linkage_terms:\n  identity: Party C\n",
  );
  const idPath = path.join(dir, "id.json");
  const options = { identity: "   ", "identity-file": idPath };
  const made = await runFingerprint(options);
  expect(made.thrown).toBeUndefined();
  expect((await loadSigningIdentity(idPath))?.certificate.identity).toBe(
    "Party C",
  );
  const loaded = await runFingerprint(options);
  expect(loaded.thrown).toBeUndefined();
  expect(loaded.stderr).not.toContain("--identity is ignored");
});

test("a padded, decomposed --identity is bound as typed", async () => {
  const idPath = path.join(dir, "id.json");
  const typed = "  Rene\u0301 Party  ";
  const { thrown } = await runFingerprint({
    identity: typed,
    "identity-file": idPath,
  });
  expect(thrown).toBeUndefined();
  expect((await loadSigningIdentity(idPath))?.certificate.identity).toBe(typed);
});

describe.each([
  ["the placeholder", "REPLACE_WITH_YOUR_IDENTITY"],
  ["blank", "   "],
])("--force over a key bound to a name that is %s", (_, bound) => {
  async function writeBound(): Promise<string> {
    const idPath = path.join(dir, "id.json");
    idFile.saveSigningIdentity(idPath, await generateSigningIdentity(bound));
    return idPath;
  }

  test("binds the configuration's name", async () => {
    const idPath = await writeBound();
    fs.writeFileSync(
      path.join(dir, "alcove.yaml"),
      "linkage_terms:\n  identity: Party C\n",
    );
    const { thrown } = await runFingerprint({
      "identity-file": idPath,
      force: true,
    });
    expect(thrown).toBeUndefined();
    expect((await loadSigningIdentity(idPath))?.certificate.identity).toBe(
      "Party C",
    );
  });

  test("with no other name, is refused with the file unchanged", async () => {
    const idPath = await writeBound();
    const before = fs.readFileSync(idPath);
    const { stdout, stderr, thrown } = await runFingerprint({
      "identity-file": idPath,
      force: true,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(
      "no identity available to create a signing identity",
    );
    expect(fs.readFileSync(idPath).equals(before)).toBe(true);
  });
});

test.each([false, true])(
  "a program that did not start while a key is written is thrown as it is (force: %s)",
  async (force) => {
    const idPath = path.join(dir, "id.json");
    if (force)
      idFile.saveSigningIdentity(
        idPath,
        await generateSigningIdentity("Party A"),
      );
    const failure = Object.assign(new Error("spawnSync whoami ENOENT"), {
      code: "ENOENT",
      errno: -2,
      syscall: "spawnSync whoami",
    });
    const openSync = fs.openSync;
    const opened = vi
      .spyOn(fs, "openSync")
      .mockImplementation((...args: Parameters<typeof fs.openSync>) => {
        if (String(args[0]).includes(".tmp.")) throw failure;
        return openSync(...args);
      });
    try {
      await expect(
        resolveSigningIdentity({
          identityPath: idPath,
          identityArg: "Party A",
          force,
          log: noopLog,
        }),
      ).rejects.toBe(failure);
    } finally {
      opened.mockRestore();
    }
  },
);

test("an identity already there is loaded under a placeholder name, unchanged and with no warning about it", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const before = fs.readFileSync(idPath);
  const warn = vi.fn();
  const { action } = await resolveSigningIdentity({
    identityPath: idPath,
    configIdentity: "REPLACE_WITH_YOUR_IDENTITY",
    force: false,
    log: { warn, info: () => {} },
  });
  expect(action).toBe("Loaded");
  expect(warn).not.toHaveBeenCalled();
  expect(fs.readFileSync(idPath).equals(before)).toBe(true);
});

test
  .skipIf(process.platform === "win32" || process.getuid?.() === 0)
  .each([false, true])(
  "an identity folder that cannot be written names the path and the reason, exit 69 (force: %s)",
  async (force) => {
    const folder = path.join(dir, "read-only");
    fs.mkdirSync(folder, { mode: 0o700 });
    const idPath = path.join(folder, "id.json");
    if (force)
      idFile.saveSigningIdentity(
        idPath,
        await generateSigningIdentity("Party A"),
      );
    const entries = fs.readdirSync(folder);
    const before = force ? fs.readFileSync(idPath, "utf8") : undefined;
    fs.chmodSync(folder, 0o500);
    try {
      const { stdout, stderr, thrown } = await runFingerprint({
        identity: "Party A",
        "identity-file": idPath,
        force,
      });
      expect(String(thrown)).toContain("exit:69");
      expect(stdout).toBe("");
      expect(stderr).toContain(
        `the signing key could not be written to ${idPath}: permission ` +
          "denied (EACCES). Check that you can write to that folder.",
      );
      expect(fs.readdirSync(folder)).toEqual(entries);
      if (before !== undefined)
        expect(fs.readFileSync(idPath, "utf8")).toBe(before);
    } finally {
      fs.chmodSync(folder, 0o700);
    }
  },
);

test("a second run with no path named loads the same identity rather than making another", async () => {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
  try {
    const run = () =>
      withConfigHome(configHome, () => runFingerprint({ identity: "Party A" }));
    const first = await run();
    const second = await run();
    expect(second.thrown).toBeUndefined();
    expect(second.stdout).toBe(first.stdout);
    expect(second.stderr).toContain("Loaded signing identity");
    expect(second.stderr).not.toContain("It is optional");
  } finally {
    fs.rmSync(configHome, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")(
  "a symbolic link in the signing folder that names no file is refused as a named one is, with nothing written",
  async () => {
    const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
    try {
      const folder = path.join(configHome, "alcove");
      fs.mkdirSync(folder, { mode: 0o700 });
      const linkPath = path.join(folder, "alcove-signing-identity.json");
      fs.symlinkSync(path.join(folder, "missing.json"), linkPath);
      const { stdout, stderr, thrown } = await withConfigHome(configHome, () =>
        runFingerprint({ identity: "Party A" }),
      );
      expect((thrown as Error).message).toBe("exit:64");
      expect(stdout).toBe("");
      expect(stderr).toContain(
        `signing identity file ${linkPath} is a symbolic link that names no file.`,
      );
      expect(fs.readdirSync(folder)).toEqual(["alcove-signing-identity.json"]);
    } finally {
      fs.rmSync(configHome, { recursive: true, force: true });
    }
  },
);

test("in the image with nothing mounted and no configuration, the handler refuses with nothing written", async () => {
  // `FP=$(alcove identity fingerprint)` must capture an EMPTY value and a nonzero
  // status, never a fingerprint whose key is lost when the container ends.
  const signingFolder = path.join(dir, "run-signing");
  const { stdout, stderr, thrown } = await withSigningEnvironment(
    { ALCOVE_SIGNING_DIR: signingFolder },
    () => runFingerprint({ identity: "Party A" }),
  );
  expect((thrown as Error).message).toBe("exit:64");
  expect(stdout).toBe("");
  expect(stderr).toContain(
    `nothing is mounted at ${signingFolder} and no configuration was found`,
  );
  expect(stderr).toContain("nothing was written");
  expect(stderr).not.toContain(DISPLAY_TRUNCATION_MARKER);
  expect(fs.existsSync(signingFolder)).toBe(false);
  expect(fs.readdirSync(dir)).toEqual([]);
});

test("in the image with nothing mounted, the handler keeps the identity beside the configuration and says once that a folder of its own is optional", async () => {
  const signingFolder = path.join(dir, "run-signing");
  fs.writeFileSync(
    path.join(dir, "alcove.yaml"),
    "linkage_terms:\n  identity: Party A\n",
  );
  const { stdout, stderr, thrown } = await withSigningEnvironment(
    { ALCOVE_SIGNING_DIR: signingFolder },
    () => runFingerprint({}),
  );
  expect(thrown).toBeUndefined();
  const idPath = path.join(dir, ".alcove-signing-identity.json");
  const stored = await loadSigningIdentity(idPath);
  if (stored === undefined) throw new Error("the identity was not persisted");
  expect(stdout).toBe(
    `${await computeCertificateFingerprint(stored.certificate)}\n`,
  );
  expect(stderr).toContain(
    `Your signing identity is beside your configuration because nothing is ` +
      `mounted at ${signingFolder}. A folder of its own is ` +
      `optional. To give it one, mount a folder at ${signingFolder} and move ` +
      "the file into it, renamed to alcove-signing-identity.json.",
  );
  expect(stderr.split("A folder of its own is optional")).toHaveLength(2);
  expect(stderr).not.toContain("Nothing is mounted");
  expect(stderr).not.toContain("mv ");
  expect(stderr).toContain(", beside your configuration.");
  expect(fs.existsSync(signingFolder)).toBe(false);

  const again = await withSigningEnvironment(
    { ALCOVE_SIGNING_DIR: signingFolder },
    () => runFingerprint({}),
  );
  expect(again.thrown).toBeUndefined();
  expect(again.stderr).not.toContain("A folder of its own is optional");
  expect(again.stderr).not.toContain("Nothing is mounted");
});

const KEY_FOLDER_LINE = "The key is in ";

/** Write `alcove.yaml` in `dir` naming `sharedFolder` as its file-drop folder. */
function writeFileDropConfig(sharedFolder: string): void {
  fs.writeFileSync(
    path.join(dir, "alcove.yaml"),
    "linkage_terms:\n  identity: Party A\n" +
      `connection:\n  channel: filedrop\n  path: ${JSON.stringify(sharedFolder)}\n`,
  );
}

test("in the image with nothing mounted, the handler writes no identity beside a configuration inside the shared folder, naming both remedies", async () => {
  const signingFolder = path.join(dir, "run-signing");
  const shared = fs.realpathSync(dir);
  writeFileDropConfig(shared);
  const { stdout, stderr, thrown } = await withSigningEnvironment(
    { ALCOVE_SIGNING_DIR: signingFolder },
    () => runFingerprint({}),
  );
  expect((thrown as Error).message).toBe("exit:64");
  expect(stdout).toBe("");
  expect(stderr).toContain(
    "your signing identity would be written beside your configuration, in " +
      `${shared}. That folder is, or is inside, the shared folder, where ` +
      "your partner can read its private key and sign as you; nothing was " +
      "written.",
  );
  expect(stderr).toContain(
    `Mount a folder at ${signingFolder} to keep it in, or name a path ` +
      "outside the shared folder with signing.identity_file or " +
      "--identity-file.",
  );
  expect(stderr).not.toContain("Nothing is mounted");
  expect(fs.readdirSync(dir)).toEqual(["alcove.yaml"]);
});

test.skipIf(process.platform === "win32")(
  "a link to no file beside a configuration inside the shared folder is refused as no file is",
  async () => {
    const shared = fs.realpathSync(dir);
    writeFileDropConfig(shared);
    const target = path.join(shared, "absent.json");
    fs.symlinkSync(target, path.join(shared, ".alcove-signing-identity.json"));
    const { stdout, stderr, thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: path.join(dir, "run-signing") },
      () => runFingerprint({}),
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(
      `beside your configuration, in ${shared}. That folder is, or is ` +
        "inside, the shared folder, ",
    );
    expect(fs.existsSync(target)).toBe(false);
  },
);

test("in the image with nothing mounted, --force does not regenerate an identity beside a configuration inside the shared folder", async () => {
  const signingFolder = path.join(dir, "run-signing");
  const shared = fs.realpathSync(dir);
  writeFileDropConfig(shared);
  const beside = path.join(shared, ".alcove-signing-identity.json");
  await writeIdentityOfVersion(beside, SIGNING_IDENTITY_V2_VERSION);
  const before = fs.readFileSync(beside);
  const { stdout, stderr, thrown } = await withSigningEnvironment(
    { ALCOVE_SIGNING_DIR: signingFolder },
    () => runFingerprint({ force: true }),
  );
  expect((thrown as Error).message).toBe("exit:64");
  expect(stdout).toBe("");
  expect(stderr).toContain("nothing was written.");
  expect(fs.readFileSync(beside).equals(before)).toBe(true);
});

test("in the image with nothing mounted, --identity-file inside the shared folder is still written there", async () => {
  const signingFolder = path.join(dir, "run-signing");
  const shared = fs.realpathSync(dir);
  writeFileDropConfig(shared);
  const idPath = path.join(shared, "named.json");
  const { stdout, thrown } = await withSigningEnvironment(
    { ALCOVE_SIGNING_DIR: signingFolder },
    () => runFingerprint({ "identity-file": idPath }),
  );
  expect(thrown).toBeUndefined();
  const stored = await loadSigningIdentity(idPath);
  if (stored === undefined) throw new Error("the identity was not persisted");
  expect(stdout).toBe(
    `${await computeCertificateFingerprint(stored.certificate)}\n`,
  );
});

test("in the image with nothing mounted, a configuration outside its shared folder still keeps the identity beside it", async () => {
  const signingFolder = path.join(dir, "run-signing");
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-fp-shared-"));
  try {
    writeFileDropConfig(shared);
    const run = () =>
      withSigningEnvironment({ ALCOVE_SIGNING_DIR: signingFolder }, () =>
        runFingerprint({}),
      );
    const { stdout, stderr, thrown } = await run();
    expect(thrown).toBeUndefined();
    expect(stdout).not.toContain(KEY_FOLDER_LINE);
    expect(stderr.split(KEY_FOLDER_LINE)).toHaveLength(2);
    expect(stderr).toContain(
      `${KEY_FOLDER_LINE}${path.resolve(dir)}. If that is the folder you ` +
        "share with your partner, your partner can read the key and sign as " +
        "you.",
    );
    expect((await run()).stderr).not.toContain(KEY_FOLDER_LINE);
    expect(
      await loadSigningIdentity(
        path.join(dir, ".alcove-signing-identity.json"),
      ),
    ).toBeDefined();
    expect(fs.readdirSync(shared)).toEqual([]);
  } finally {
    fs.rmSync(shared, { recursive: true, force: true });
  }
});

test.each([
  { key: "beside an SFTP configuration", channel: "sftp" },
  { key: "in the signing folder", channel: "filedrop", mounted: true },
  { key: "at --identity-file", channel: "filedrop", named: true },
])(
  "a key made $key draws no line naming its folder",
  async ({ channel, mounted = false, named = false }) => {
    writeFileDropConfig("/mnt/share/drop");
    const configFile = path.join(dir, "alcove.yaml");
    fs.writeFileSync(
      configFile,
      fs.readFileSync(configFile, "utf8").replace("filedrop", channel),
    );
    const signingFolder = path.join(dir, "run-signing");
    if (mounted) fs.mkdirSync(signingFolder);
    const { stderr, thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () =>
        runFingerprint(
          named ? { "identity-file": path.join(dir, "named.json") } : {},
        ),
    );
    expect(thrown).toBeUndefined();
    expect(stderr).toContain("Created signing identity at");
    expect(stderr).not.toContain(KEY_FOLDER_LINE);
  },
);

describe("a named identity path under the image's signing folder with nothing mounted", () => {
  const refusal = (named: string, folder: string): string =>
    `your signing identity would be written at ${named}, under ${folder} ` +
    "where nothing is mounted, so it would be kept inside the container and " +
    "lost when the container is removed; nothing was written. Mount a " +
    `folder at ${folder}, or name a path in a folder that is mounted with ` +
    "signing.identity_file or --identity-file.";

  test("--identity-file is refused before a key is made, naming both remedies", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const named = path.join(signingFolder, "mine.json");
    const { stdout, stderr, thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () => runFingerprint({ "identity-file": named }),
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(refusal(named, signingFolder));
    expect(stderr).not.toContain("Created signing identity");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test("a path with a doubled separator under the folder is refused", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const { thrown, stderr } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () =>
        runFingerprint({
          "identity-file": `${dir}${path.sep}${path.sep}run-signing${path.sep}mine.json`,
        }),
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stderr).toContain("where nothing is mounted");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test("a path that climbs out of the folder with .. is not refused", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const { thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () =>
        runFingerprint({
          identity: "Party A",
          "identity-file": `${signingFolder}${path.sep}..${path.sep}named.json`,
        }),
    );
    expect(thrown).toBeUndefined();
    expect(fs.existsSync(path.join(dir, "named.json"))).toBe(true);
    expect(fs.existsSync(signingFolder)).toBe(false);
  });

  test("a path that leaves the folder and comes back with .. is refused", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const named = `${dir}${path.sep}elsewhere${path.sep}..${path.sep}run-signing${path.sep}mine.json`;
    const { thrown, stderr } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () => runFingerprint({ "identity-file": named }),
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stderr).toContain(
      `your signing identity would be written at ${named}, which resolves to ${path.join(signingFolder, "mine.json")}, under ${signingFolder} where nothing is mounted`,
    );
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test("the folder itself is refused", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const { stdout, stderr, thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () => runFingerprint({ "identity-file": signingFolder }),
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(refusal(signingFolder, signingFolder));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test("a path through a .. below the folder is refused and the folder is not made", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const { thrown, stderr } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () =>
        runFingerprint({
          "identity-file": `${signingFolder}${path.sep}sub${path.sep}..${path.sep}mine.json`,
        }),
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stderr).toContain("where nothing is mounted");
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test.skipIf(process.platform === "win32")(
    "a path through a link to the folder's parent is refused, naming where it resolves",
    async () => {
      const signingFolder = path.join(dir, "run-signing");
      const alias = path.join(dir, "alias");
      fs.symlinkSync(dir, alias);
      const named = path.join(alias, "run-signing", "mine.json");
      const { thrown, stderr } = await withSigningEnvironment(
        { ALCOVE_SIGNING_DIR: signingFolder },
        () => runFingerprint({ "identity-file": named }),
      );
      expect((thrown as Error).message).toBe("exit:64");
      expect(stderr).toContain(
        `your signing identity would be written at ${named}, which resolves to ${path.join(signingFolder, "mine.json")}, under ${signingFolder} where nothing is mounted`,
      );
      expect(fs.readdirSync(dir)).toEqual(["alias"]);
    },
  );

  test.skipIf(process.platform === "win32")(
    "a path whose .. follows a link is read through the link",
    async () => {
      const signingFolder = path.join(dir, "run-signing");
      const deeper = path.join(dir, "a", "b");
      fs.mkdirSync(deeper, { recursive: true });
      const alias = path.join(dir, "alias");
      fs.symlinkSync(deeper, alias);
      const { thrown } = await withSigningEnvironment(
        { ALCOVE_SIGNING_DIR: signingFolder },
        () =>
          runFingerprint({
            identity: "Party A",
            "identity-file": `${alias}${path.sep}..${path.sep}named.json`,
          }),
      );
      expect(thrown).toBeUndefined();
      expect(
        await loadSigningIdentity(path.join(dir, "a", "named.json")),
      ).toBeDefined();
      expect(fs.existsSync(path.join(dir, "named.json"))).toBe(false);
      expect(fs.existsSync(signingFolder)).toBe(false);
    },
  );

  test("an identity named with a .. through a missing folder is found by a reading command", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const named = `${dir}${path.sep}missing${path.sep}..${path.sep}x.json`;
    const { thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () => runFingerprint({ identity: "Party A", "identity-file": named }),
    );
    expect(thrown).toBeUndefined();
    const location = locateOwnSigningIdentity({ flag: named });
    expect(location).toMatchObject({
      kind: "located",
      path: path.join(dir, "x.json"),
      namedAs: named,
    });
    expect(
      await loadSigningIdentity((location as { path: string }).path),
    ).toBeDefined();
    expect(fs.existsSync(path.join(dir, "missing"))).toBe(false);
  });

  test("signing.identity_file in the configuration is refused the same way", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const named = path.join(signingFolder, "mine.json");
    fs.writeFileSync(
      path.join(dir, "alcove.yaml"),
      `linkage_terms:\n  identity: Party A\nsigning:\n  identity_file: ${JSON.stringify(named)}\n`,
    );
    const { stdout, stderr, thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () => runFingerprint({}),
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(refusal(named, signingFolder));
    expect(fs.readdirSync(dir)).toEqual(["alcove.yaml"]);
  });

  test("--force is refused the same way, writing nothing", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const named = path.join(signingFolder, "mine.json");
    const { stdout, stderr, thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () => runFingerprint({ "identity-file": named, force: true }),
    );
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(refusal(named, signingFolder));
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test("a mounted folder is written into", async () => {
    const signingFolder = fs.mkdtempSync(path.join(dir, "run-signing-"));
    const named = path.join(signingFolder, "mine.json");
    const { thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () => runFingerprint({ identity: "Party A", "identity-file": named }),
    );
    expect(thrown).toBeUndefined();
    expect(await loadSigningIdentity(named)).toBeDefined();
  });

  test("a named path outside the folder is written", async () => {
    const signingFolder = path.join(dir, "run-signing");
    const named = path.join(dir, "elsewhere.json");
    const { thrown } = await withSigningEnvironment(
      { ALCOVE_SIGNING_DIR: signingFolder },
      () => runFingerprint({ identity: "Party A", "identity-file": named }),
    );
    expect(thrown).toBeUndefined();
    expect(await loadSigningIdentity(named)).toBeDefined();
    expect(fs.existsSync(signingFolder)).toBe(false);
  });

  test("outside the image the same path is written", async () => {
    const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
    try {
      const named = path.join(dir, "run-signing", "mine.json");
      const { thrown } = await withConfigHome(configHome, () =>
        runFingerprint({ identity: "Party A", "identity-file": named }),
      );
      expect(thrown).toBeUndefined();
      expect(await loadSigningIdentity(named)).toBeDefined();
    } finally {
      fs.rmSync(configHome, { recursive: true, force: true });
    }
  });
});

test("in the image with a folder mounted, the handler creates the identity there and leaves the folder's mode alone", async () => {
  const signingFolder = fs.mkdtempSync(path.join(dir, "run-signing-"));
  fs.chmodSync(signingFolder, 0o750);
  const { stdout, stderr, thrown } = await withSigningEnvironment(
    { ALCOVE_SIGNING_DIR: signingFolder },
    () => runFingerprint({ identity: "Party A" }),
  );
  expect(thrown).toBeUndefined();
  const idPath = path.join(signingFolder, "alcove-signing-identity.json");
  const stored = await loadSigningIdentity(idPath);
  if (stored === undefined) throw new Error("the identity was not persisted");
  expect(stdout).toBe(
    `${await computeCertificateFingerprint(stored.certificate)}\n`,
  );
  expect(stderr).not.toContain("Nothing is mounted");
  if (process.platform !== "win32")
    expect(fs.statSync(signingFolder).mode & 0o777).toBe(0o750);
});

test("an identity named by --identity-file that does not exist is created there, never in the signing folder", async () => {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
  try {
    const idPath = path.join(dir, "named.json");
    const { thrown, stderr } = await withConfigHome(configHome, () =>
      runFingerprint({ identity: "Party A", "identity-file": idPath }),
    );
    expect(thrown).toBeUndefined();
    expect(fs.existsSync(idPath)).toBe(true);
    expect(fs.existsSync(path.join(configHome, "alcove"))).toBe(false);
    expect(stderr).toContain(`Created signing identity at ${idPath}.`);
  } finally {
    fs.rmSync(configHome, { recursive: true, force: true });
  }
});

test("a different identity beside the configuration from the one in the signing folder is warned of, and the signing folder's is used", async () => {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
  try {
    const folder = path.join(configHome, "alcove");
    fs.mkdirSync(folder, { mode: 0o700 });
    const inFolder = path.join(folder, "alcove-signing-identity.json");
    const beside = path.join(
      fs.realpathSync(dir),
      ".alcove-signing-identity.json",
    );
    await writeIdentityOfVersion(inFolder, SIGNING_IDENTITY_V2_VERSION);
    await writeIdentityOfVersion(beside, SIGNING_IDENTITY_V2_VERSION);
    fs.writeFileSync(path.join(dir, "alcove.yaml"), "signing:\n  mode: none\n");
    const { stdout, stderr, thrown } = await withConfigHome(configHome, () =>
      runFingerprint({}),
    );
    expect(thrown).toBeUndefined();
    const stored = await loadSigningIdentity(inFolder);
    if (stored === undefined) throw new Error("the identity was not read");
    expect(stdout).toBe(
      `${await computeCertificateFingerprint(stored.certificate)}\n`,
    );
    expect(stderr).toContain(
      `this run uses the signing identity in your signing folder, ${inFolder}, ` +
        `and a different one is beside your configuration, at ${beside}.`,
    );
  } finally {
    fs.rmSync(configHome, { recursive: true, force: true });
  }
});

test("an identity beside the configuration while the signing folder is on a host and holds none is warned of, naming both", async () => {
  const configHome = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-xdg-"));
  try {
    const folder = path.join(configHome, "alcove");
    fs.mkdirSync(folder, { mode: 0o700 });
    const beside = path.join(
      fs.realpathSync(dir),
      ".alcove-signing-identity.json",
    );
    await writeIdentityOfVersion(beside, SIGNING_IDENTITY_V2_VERSION);
    fs.writeFileSync(path.join(dir, "alcove.yaml"), "signing:\n  mode: none\n");
    const { thrown, stderr } = await withConfigHome(configHome, () =>
      runFingerprint({}),
    );
    expect(thrown).toBeUndefined();
    expect(stderr).toContain(
      `Your signing identity is beside your configuration, at ${beside}, not ` +
        `in your signing folder, ${folder}. Move it into your signing folder, ` +
        "renamed to alcove-signing-identity.json, or name it with " +
        "signing.identity_file to keep it where it is.",
    );
    expect(stderr).not.toContain("Nothing is mounted");
  } finally {
    fs.rmSync(configHome, { recursive: true, force: true });
  }
});

test("in the image with the signing folder mounted and empty, an identity beside the configuration is warned of, naming the file to move", async () => {
  const signingFolder = fs.mkdtempSync(path.join(dir, "run-signing-"));
  const beside = path.join(
    fs.realpathSync(dir),
    ".alcove-signing-identity.json",
  );
  await writeIdentityOfVersion(beside, SIGNING_IDENTITY_V2_VERSION);
  fs.writeFileSync(path.join(dir, "alcove.yaml"), "signing:\n  mode: none\n");
  const { thrown, stderr } = await withSigningEnvironment(
    { ALCOVE_SIGNING_DIR: signingFolder },
    () => runFingerprint({}),
  );
  expect(thrown).toBeUndefined();
  expect(stderr).toContain(
    `Your signing identity is beside your configuration, at ${beside}, not in ` +
      `the signing folder mounted at ${signingFolder}. Move the file into that ` +
      "folder, renamed to alcove-signing-identity.json.",
  );
  expect(stderr).not.toContain("Nothing is mounted");
});

/** Write an identity file whose format version is `version`, otherwise current. */
async function writeIdentityOfVersion(
  idPath: string,
  version: string,
): Promise<void> {
  const id = await generateSigningIdentity("Party A");
  fs.writeFileSync(idPath, JSON.stringify({ ...id, version }), {
    mode: 0o600,
  });
}

const IDENTITY_FAMILY = SIGNING_IDENTITY_V2_VERSION.slice(
  0,
  SIGNING_IDENTITY_V2_VERSION.lastIndexOf("/") + 1,
);
const OLDEST_READ_NUMBER = Number(
  SIGNING_IDENTITY_VERSION.slice(IDENTITY_FAMILY.length + 1),
);
const READ_NUMBER = Number(
  SIGNING_IDENTITY_V2_VERSION.slice(IDENTITY_FAMILY.length + 1),
);
const OLDER_IDENTITY_VERSION = `${IDENTITY_FAMILY}v${OLDEST_READ_NUMBER - 1}`;
const NEWER_IDENTITY_VERSION = `${IDENTITY_FAMILY}v${READ_NUMBER + 1}`;
const READ_VERSIONS_TEXT = `${SIGNING_IDENTITY_VERSION} and ${SIGNING_IDENTITY_V2_VERSION}`;

/** The format version an identity file states on disk. */
function writtenVersion(idPath: string): unknown {
  return (JSON.parse(fs.readFileSync(idPath, "utf8")) as { version: unknown })
    .version;
}

test.each([
  {
    age: "older",
    foundVersion: OLDER_IDENTITY_VERSION,
    remedy:
      "Replace it with the command below, with NAME the identity your " +
      "agreed terms name " +
      "(linkage_terms.identity). The replacement is a new identity: a " +
      "new key with a new fingerprint, which every partner who pinned the old " +
      "one refuses until they trust the new one on their side, from their " +
      "refusal of it.",
  },
  {
    age: "newer",
    foundVersion: NEWER_IDENTITY_VERSION,
    remedy: "Run the newer version of Alcove that wrote it.",
  },
])(
  "an identity file whose format version is $age is refused by name, exit 64",
  async ({ age, foundVersion, remedy }) => {
    const idPath = path.join(dir, "other-version.json");
    await writeIdentityOfVersion(idPath, foundVersion);
    const before = fs.readFileSync(idPath, "utf8");
    const { stdout, stderr, thrown } = await runFingerprint({
      "identity-file": idPath,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(
      `signing identity at ${idPath} was written by ` +
        `${age === "newer" ? "a" : "an"} ${age} version of Alcove: its ` +
        `format is ${foundVersion}, and this version reads ` +
        `${READ_VERSIONS_TEXT}. ${remedy}\n`,
    );
    expect(stderr).not.toContain("invalid_value");
    expect(fs.readFileSync(idPath, "utf8")).toBe(before);
  },
);

test.skipIf(process.platform === "win32")(
  "the remedy an older-version refusal prints regenerates the identity as printed",
  async () => {
    const idPath = path.join(dir, "other version.json");
    await writeIdentityOfVersion(idPath, OLDER_IDENTITY_VERSION);
    const refused = await runFingerprint({ "identity-file": idPath });
    const printed = refused.stderr
      .split("\n")
      .find((line) => line.startsWith("  alcove identity fingerprint "));
    if (printed === undefined) throw new Error("the refusal prints no command");
    const words = execFileSync(
      "sh",
      [
        "-c",
        `printf '%s\\n' ${printed.replace("  alcove identity fingerprint ", "").replace("NAME", "PartyA")}`,
      ],
      { encoding: "utf8" },
    )
      .trimEnd()
      .split("\n");
    const options: Record<string, unknown> = {};
    for (let i = 0; i < words.length; i++) {
      const word = words[i] ?? "";
      const equals = word.indexOf("=");
      const flag = (equals < 0 ? word : word.slice(0, equals)).replace(
        /^--/,
        "",
      );
      const next = words[i + 1];
      if (flag === "force") options["force"] = true;
      else if (equals >= 0) options[flag] = word.slice(equals + 1);
      else {
        options[flag] = next;
        i++;
      }
    }
    expect(options["identity-file"]).toBe(idPath);
    const { stdout, thrown } = await runFingerprint(options);
    expect(thrown).toBeUndefined();
    const stored = await loadSigningIdentity(idPath);
    if (stored === undefined) throw new Error("the identity was not persisted");
    expect(writtenVersion(idPath)).toBe(SIGNING_IDENTITY_V2_VERSION);
    expect(stored.certificate.identity).toBe("PartyA");
    expect(stdout).toBe(
      `${await computeCertificateFingerprint(stored.certificate)}\n`,
    );
  },
);

/** The warning a `--force` run gives before it replaces a file it cannot load. */
function replacingWarning(idPath: string, why: string): string {
  return (
    `Replacing the signing identity at ${idPath}: ${why}. --force makes a ` +
    "new key, and partners who saved the old fingerprint must trust the new " +
    "one."
  );
}

/** How often `part` appears in `text`. */
function occurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

test.each([
  { article: "an", age: "older", foundVersion: OLDER_IDENTITY_VERSION },
  { article: "a", age: "newer", foundVersion: NEWER_IDENTITY_VERSION },
])(
  "--force replaces an identity file whose format version is $age and warns once",
  async ({ article, age, foundVersion }) => {
    const idPath = path.join(dir, "other-version.json");
    await writeIdentityOfVersion(idPath, foundVersion);
    const { stdout, stderr, thrown } = await runFingerprint({
      "identity-file": idPath,
      identity: "Party B",
      force: true,
      "log-level": "warn",
    });
    expect(thrown).toBeUndefined();
    expect(
      occurrences(
        stderr,
        replacingWarning(
          idPath,
          `${article} ${age} version of Alcove wrote it`,
        ),
      ),
    ).toBe(1);
    expect(stderr).not.toContain("This is a new identity");
    expect(stderr).not.toContain("Run ");
    const stored = await loadSigningIdentity(idPath);
    if (stored === undefined) throw new Error("the identity was not persisted");
    expect(stored.certificate.identity).toBe("Party B");
    expect(writtenVersion(idPath)).toBe(SIGNING_IDENTITY_V2_VERSION);
    expect(stdout).toBe(
      `${await computeCertificateFingerprint(stored.certificate)}\n`,
    );
  },
);

describe("--force over an identity file this version cannot load", () => {
  /** An identity file of format `version` bound to `label`, or to none. */
  async function writeUnloadable(
    idPath: string,
    version: string,
    label: string | undefined,
  ): Promise<void> {
    const id = await generateSigningIdentity("Party A");
    fs.writeFileSync(
      idPath,
      JSON.stringify({
        ...id,
        version,
        certificate: { ...id.certificate, identity: label },
      }),
      { mode: 0o600 },
    );
  }

  test.each([
    { age: "older", foundVersion: OLDER_IDENTITY_VERSION },
    { age: "newer", foundVersion: NEWER_IDENTITY_VERSION },
    { age: "malformed", foundVersion: "not-a-version" },
  ])(
    "keeps the name its certificate is bound to, given no other ($age)",
    async ({ foundVersion }) => {
      const idPath = path.join(dir, "unloadable.json");
      await writeUnloadable(idPath, foundVersion, "Party A, Agency A");
      const { stdout, stderr, thrown } = await runFingerprint({
        "identity-file": idPath,
        force: true,
      });
      expect(thrown).toBeUndefined();
      expect(stderr).toContain("Replacing the signing identity at ");
      const stored = await loadSigningIdentity(idPath);
      if (stored === undefined)
        throw new Error("the identity was not persisted");
      expect(stored.certificate.identity).toBe("Party A, Agency A");
      expect(stdout).toBe(
        `${await computeCertificateFingerprint(stored.certificate)}\n`,
      );
    },
  );

  test("keeps the file's name over linkage_terms.identity, and warns that the two differ", async () => {
    const idPath = path.join(dir, "unloadable.json");
    await writeUnloadable(idPath, NEWER_IDENTITY_VERSION, "Party A");
    const warn = vi.fn();
    const { identity } = await resolveSigningIdentity({
      identityPath: idPath,
      configIdentity: "Party C",
      force: true,
      log: { warn, info: () => {} },
    });
    expect(identity.certificate.identity).toBe("Party A");
    expect(String(warn.mock.calls[1]?.[0])).toContain(
      'which differs from linkage_terms.identity "Party C"',
    );
  });

  test.each([undefined, "REPLACE_WITH_YOUR_IDENTITY", "   "])(
    "binds linkage_terms.identity where the file states no name (%j)",
    async (label) => {
      const idPath = path.join(dir, "unloadable.json");
      await writeUnloadable(idPath, NEWER_IDENTITY_VERSION, label);
      const { identity } = await resolveSigningIdentity({
        identityPath: idPath,
        configIdentity: "Party C",
        force: true,
        log: noopLog,
      });
      expect(identity.certificate.identity).toBe("Party C");
    },
  );

  test.each([
    {
      name: "a newer-format file stating no name",
      version: NEWER_IDENTITY_VERSION,
      label: undefined,
      why: "a newer version of Alcove wrote it",
    },
    {
      name: "an older-format file stating no name",
      version: OLDER_IDENTITY_VERSION,
      label: undefined,
      why: "an older version of Alcove wrote it",
    },
    {
      name: "a newer-format file whose name linkage terms cannot state",
      version: NEWER_IDENTITY_VERSION,
      label: "Party\u0007A",
      why: "a newer version of Alcove wrote it",
    },
  ])(
    "refuses $name with no other name, before saying or writing anything",
    async ({ version, label, why }) => {
      const idPath = path.join(dir, "unloadable.json");
      await writeUnloadable(idPath, version, label);
      const before = fs.readFileSync(idPath);
      const warn = vi.fn();
      const info = vi.fn();
      const refusal =
        `Cannot replace the signing identity at ${idPath}: ${why}, and it ` +
        "states no name this command can use. Nothing was changed. Run again with --force " +
        '--identity "Name, Organization, contact".';
      await expect(
        resolveSigningIdentity({
          identityPath: idPath,
          force: true,
          log: { warn, info },
        }),
      ).rejects.toThrow(new UsageError(refusal));
      expect(warn).not.toHaveBeenCalled();
      expect(info).not.toHaveBeenCalled();
      const { stdout, stderr, thrown } = await runFingerprint({
        "identity-file": idPath,
        force: true,
      });
      expect((thrown as Error).message).toBe("exit:64");
      expect(stdout).toBe("");
      expect(occurrences(stderr, refusal)).toBe(1);
      expect(stderr).not.toContain("Replacing");
      expect(fs.readFileSync(idPath).equals(before)).toBe(true);
    },
  );

  test("without --force, the file is refused as before, with no word of replacing it", async () => {
    const idPath = path.join(dir, "unloadable.json");
    await writeUnloadable(idPath, NEWER_IDENTITY_VERSION, undefined);
    const { stderr, thrown } = await runFingerprint({
      "identity-file": idPath,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(stderr).toContain(
      `signing identity at ${idPath} was written by a newer version of ` +
        `Alcove: its format is ${NEWER_IDENTITY_VERSION}, and this version ` +
        `reads ${READ_VERSIONS_TEXT}. Run the newer version of Alcove that ` +
        "wrote it.\n",
    );
    expect(stderr).not.toContain("Cannot replace");
    expect(stderr).not.toContain("Replacing");
  });
});

test("--identity-file creates the identity exactly where it was named", async () => {
  const idPath = path.join(dir, "named", "alcove-signing-identity.json");
  const { stdout, thrown } = await runFingerprint({
    identity: "Party A",
    "identity-file": idPath,
  });
  expect(thrown).toBeUndefined();
  const stored = await loadSigningIdentity(idPath);
  if (stored === undefined) throw new Error("the identity was not persisted");
  expect(stdout).toBe(
    `${await computeCertificateFingerprint(stored.certificate)}\n`,
  );
});

test("signing.identity_file in the config is honoured, and re-runs are stable", async () => {
  // The mounted-credentials shape: the path lives in the config, the home
  // directory is somewhere else and ephemeral, and a second run reports the
  // fingerprint the first one minted rather than a new one.
  const idPath = path.join(dir, "secrets", "alcove-signing-identity.json");
  const cfg = path.join(dir, "config.yaml");
  fs.writeFileSync(
    cfg,
    ["signing:", `  identity_file: ${idPath}`, "  mode: certificate"].join(
      "\n",
    ),
  );
  const ephemeralHome = (run: number): string =>
    path.join(os.tmpdir(), `alcove-ephemeral-${path.basename(dir)}-${run}`);
  const previousHome = process.env["HOME"];
  try {
    // A different, never-created home on each run, as a container restart
    // gives: what makes the two fingerprints agree is the configured path.
    process.env["HOME"] = ephemeralHome(1);
    const first = await runFingerprint({
      identity: "Party A",
      "config-file": cfg,
    });
    process.env["HOME"] = ephemeralHome(2);
    const second = await runFingerprint({ "config-file": cfg });
    expect(first.thrown).toBeUndefined();
    expect(second.thrown).toBeUndefined();
    expect(second.stdout).toBe(first.stdout);
    expect(first.stdout.trim()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  } finally {
    if (previousHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = previousHome;
  }
});

test.skipIf(process.platform === "win32")(
  "a Windows signing.identity_file exits 64 and creates no identity",
  async () => {
    const cfg = path.join(dir, "config.yaml");
    fs.writeFileSync(
      cfg,
      "signing:\n  identity_file: 'C:\\secrets\\id.json'\n  mode: certificate\n",
    );
    const { stdout, stderr, thrown } = await runFingerprint({
      identity: "Party A",
      "config-file": cfg,
    });
    expect((thrown as Error).message).toBe("exit:64");
    expect(stdout).toBe("");
    expect(stderr).toContain(
      `signing.identity_file in ${cfg} is written C:\\secrets\\id.json, which reads as a Windows drive path`,
    );
    expect(fs.readdirSync(dir)).toEqual(["config.yaml"]);
  },
);

test("--identity-file wins over signing.identity_file in the config", async () => {
  const configPath = path.join(dir, "from-config.json");
  const flagPath = path.join(dir, "from-flag.json");
  const cfg = path.join(dir, "config.yaml");
  fs.writeFileSync(cfg, `signing:\n  identity_file: ${configPath}\n`);
  const { thrown } = await runFingerprint({
    identity: "Party A",
    "identity-file": flagPath,
    "config-file": cfg,
  });
  expect(thrown).toBeUndefined();
  expect(fs.existsSync(flagPath)).toBe(true);
  expect(fs.existsSync(configPath)).toBe(false);
});

test("a ~-relative identity path the operator named is expanded, not refused", async () => {
  // Alcove never CHOOSES the home directory; an operator who names one is
  // honoured exactly as they wrote it.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-home-"));
  const previousHome = process.env["HOME"];
  const previousProfile = process.env["USERPROFILE"];
  try {
    process.env["HOME"] = home;
    process.env["USERPROFILE"] = home;
    const { thrown } = await runFingerprint({
      identity: "Party A",
      "identity-file": "~/my-signing-identity.json",
    });
    expect(thrown).toBeUndefined();
    expect(fs.existsSync(path.join(home, "my-signing-identity.json"))).toBe(
      true,
    );
  } finally {
    if (previousHome === undefined) delete process.env["HOME"];
    else process.env["HOME"] = previousHome;
    if (previousProfile === undefined) delete process.env["USERPROFILE"];
    else process.env["USERPROFILE"] = previousProfile;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// --- handler: --export-certificate guard -------------------------------------

test("handler refuses to export the certificate over the identity file itself", async () => {
  const idPath = path.join(dir, "id.json");
  // Seed a real identity file (it holds the private key).
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const before = fs.readFileSync(idPath, "utf8");

  const exitSpy = captureProcessExit();
  const cwd = process.cwd();
  try {
    process.chdir(dir); // hermetic: no ambient alcove.yaml is consulted
    await expect(
      handler({
        _: [],
        $0: "alcove",
        "identity-file": idPath,
        "export-certificate": idPath, // the destructive fat-finger
        "log-level": "silent",
        force: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64"); // UsageError -> exit 64, not a silent clobber
  } finally {
    process.chdir(cwd);
    exitSpy.mockRestore();
  }
  // The identity file is byte-for-byte intact: the private key was not destroyed.
  expect(fs.readFileSync(idPath, "utf8")).toBe(before);
  const reloaded = await loadSigningIdentity(idPath);
  expect(reloaded).toBeDefined();
  expect(reloaded?.privateKey).toBeDefined();
});

async function exportCertificate(
  identityPath: string,
  exportPath: string,
  force = false,
): Promise<void> {
  const exitSpy = captureProcessExit();
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    await handler({
      _: [],
      $0: "alcove",
      "identity-file": identityPath,
      "export-certificate": exportPath,
      "log-level": "silent",
      force,
    } as unknown as Arguments);
  } finally {
    process.chdir(cwd);
    exitSpy.mockRestore();
  }
}

function filesystemIgnoresCase(): boolean {
  const probe = path.join(dir, "case-probe");
  fs.writeFileSync(probe, "");
  try {
    return fs.existsSync(path.join(dir, "CASE-PROBE"));
  } finally {
    fs.rmSync(probe);
  }
}

test("handler refuses to export over the identity file named in another case", async (context) => {
  if (!filesystemIgnoresCase()) context.skip();
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const before = fs.readFileSync(idPath, "utf8");
  await expect(
    exportCertificate(idPath, path.join(dir, "ID.json")),
  ).rejects.toThrow("exit:64");
  expect(fs.readFileSync(idPath, "utf8")).toBe(before);
});

test.skipIf(process.platform === "win32")(
  "handler refuses to export over the identity file through a symlinked parent",
  async () => {
    const real = path.join(dir, "real");
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(dir, "link"));
    const idPath = path.join(real, "id.json");
    idFile.saveSigningIdentity(
      idPath,
      await generateSigningIdentity("Party A"),
    );
    const before = fs.readFileSync(idPath, "utf8");
    await expect(
      exportCertificate(idPath, path.join(dir, "link", "id.json")),
    ).rejects.toThrow("exit:64");
    expect(fs.readFileSync(idPath, "utf8")).toBe(before);
  },
);

test.skipIf(process.platform === "win32")(
  "handler refuses to export onto a symlink to the identity file without --force",
  async () => {
    const idPath = path.join(dir, "id.json");
    idFile.saveSigningIdentity(
      idPath,
      await generateSigningIdentity("Party A"),
    );
    const before = fs.readFileSync(idPath, "utf8");
    const linkPath = path.join(dir, "cert.pem");
    fs.symlinkSync(idPath, linkPath);
    await expect(exportCertificate(idPath, linkPath)).rejects.toThrow(
      "exit:64",
    );
    expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(idPath, "utf8")).toBe(before);
  },
);

test.skipIf(process.platform === "win32")(
  "handler exports onto a symlink to the identity file with --force, replacing only the link",
  async () => {
    const idPath = path.join(dir, "id.json");
    idFile.saveSigningIdentity(
      idPath,
      await generateSigningIdentity("Party A"),
    );
    const linkPath = path.join(dir, "cert.pem");
    fs.symlinkSync(idPath, linkPath);
    await exportCertificate(idPath, linkPath, true);
    expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(false);
    expect((await loadSigningIdentity(idPath))?.privateKey).toBeDefined();
  },
);

test("handler refuses to export over a different existing file without --force", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, "shared secret stand-in\n");
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(exportCertificate(idPath, keyPath)).rejects.toThrow("exit:64");
  } finally {
    logged.mockRestore();
  }
  expect(fs.readFileSync(keyPath, "utf8")).toBe("shared secret stand-in\n");
});

test("handler refuses an existing export path before creating a new identity", async () => {
  const idPath = path.join(dir, "id.json");
  const certPath = path.join(dir, "cert.json");
  fs.writeFileSync(certPath, "an earlier file\n");
  await expect(exportCertificate(idPath, certPath)).rejects.toThrow("exit:64");
  expect(fs.existsSync(idPath)).toBe(false);
  expect(fs.readFileSync(certPath, "utf8")).toBe("an earlier file\n");
});

test("handler leaves an export already holding this certificate in place", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const certPath = path.join(dir, "cert.json");
  await exportCertificate(idPath, certPath);
  const first = fs.readFileSync(certPath, "utf8");
  await exportCertificate(idPath, certPath);
  expect(fs.readFileSync(certPath, "utf8")).toBe(first);
});

test("handler leaves an export that appears with this certificate during the write", async () => {
  const idPath = path.join(dir, "id.json");
  const identity = await generateSigningIdentity("Party A");
  idFile.saveSigningIdentity(idPath, identity);
  const certPath = path.join(dir, "cert.json");
  const certificate = serializeCertificate(identity.certificate);
  const realLink = fs.linkSync;
  const link = vi.spyOn(fs, "linkSync").mockImplementation((from, to) => {
    fs.writeFileSync(certPath, certificate);
    return realLink(from, to);
  });
  try {
    await exportCertificate(idPath, certPath);
  } finally {
    link.mockRestore();
  }
  expect(fs.readFileSync(certPath, "utf8")).toBe(certificate);
});

test("handler leaves a different export that appears during the write and leaves no temp file", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const certPath = path.join(dir, "cert.json");
  const planted = "planted during the write\n";
  const realLink = fs.linkSync;
  const link = vi.spyOn(fs, "linkSync").mockImplementation((from, to) => {
    fs.writeFileSync(certPath, planted);
    return realLink(from, to);
  });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(exportCertificate(idPath, certPath)).rejects.toThrow(
      "exit:64",
    );
  } finally {
    link.mockRestore();
    logged.mockRestore();
  }
  expect(fs.readFileSync(certPath, "utf8")).toBe(planted);
  expect(fs.readdirSync(dir).sort()).toEqual(["cert.json", "id.json"]);
});

// The link step reports EPERM rather than EEXIST, as CreateHardLink does on
// some Windows filesystems, after `planted` has appeared at `certPath`.
function linkReportsEpermAfterPlanting(certPath: string, planted: string) {
  return vi.spyOn(fs, "linkSync").mockImplementation(() => {
    fs.writeFileSync(certPath, planted);
    throw Object.assign(new Error("EPERM: operation not permitted, link"), {
      code: "EPERM",
    });
  });
}

test("handler leaves an export that appears with this certificate when the link reports EPERM", async () => {
  const idPath = path.join(dir, "id.json");
  const identity = await generateSigningIdentity("Party A");
  idFile.saveSigningIdentity(idPath, identity);
  const certPath = path.join(dir, "cert.json");
  const certificate = serializeCertificate(identity.certificate);
  const link = linkReportsEpermAfterPlanting(certPath, certificate);
  try {
    await exportCertificate(idPath, certPath);
  } finally {
    link.mockRestore();
  }
  expect(fs.readFileSync(certPath, "utf8")).toBe(certificate);
  expect(fs.readdirSync(dir).sort()).toEqual(["cert.json", "id.json"]);
});

test("handler refuses a different export that appears when the link reports EPERM", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const certPath = path.join(dir, "cert.json");
  const planted = "planted during the write\n";
  const link = linkReportsEpermAfterPlanting(certPath, planted);
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(exportCertificate(idPath, certPath)).rejects.toThrow(
      "exit:64",
    );
  } finally {
    link.mockRestore();
    logged.mockRestore();
  }
  expect(fs.readFileSync(certPath, "utf8")).toBe(planted);
  expect(fs.readdirSync(dir).sort()).toEqual(["cert.json", "id.json"]);
});

test.skipIf(process.platform === "win32")(
  "handler leaves no export behind when the directory flush fails",
  async () => {
    const idPath = path.join(dir, "id.json");
    idFile.saveSigningIdentity(
      idPath,
      await generateSigningIdentity("Party A"),
    );
    const certPath = path.join(dir, "cert.json");
    const realFsync = fs.fsyncSync;
    const fsync = vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
      if (fs.fstatSync(fd).isDirectory())
        throw Object.assign(new Error("EIO: i/o error, fsync"), {
          code: "EIO",
        });
      return realFsync(fd);
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(exportCertificate(idPath, certPath)).rejects.toThrow(
        "exit:64",
      );
    } finally {
      fsync.mockRestore();
      logged.mockRestore();
    }
    expect(fs.readdirSync(dir)).toEqual(["id.json"]);
    await exportCertificate(idPath, certPath);
    expect(fs.existsSync(certPath)).toBe(true);
  },
);

test("handler replaces a different existing export with --force", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const certPath = path.join(dir, "cert.json");
  fs.writeFileSync(certPath, "an earlier file\n");
  await exportCertificate(idPath, certPath, true);
  const reloaded = await loadSigningIdentity(idPath);
  expect(fs.readFileSync(certPath, "utf8")).toBe(
    serializeCertificate(reloaded!.certificate),
  );
});

test("handler refuses an export over the identity file with --force before regenerating it", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const before = fs.readFileSync(idPath);
  await expect(exportCertificate(idPath, idPath, true)).rejects.toThrow(
    "exit:64",
  );
  expect(fs.readFileSync(idPath).equals(before)).toBe(true);
});

test("handler refuses a different existing export with the identity file unchanged", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  const before = fs.readFileSync(idPath);
  const certPath = path.join(dir, "cert.json");
  fs.writeFileSync(certPath, "an earlier file\n");
  await expect(exportCertificate(idPath, certPath)).rejects.toThrow("exit:64");
  expect(fs.readFileSync(idPath).equals(before)).toBe(true);
  expect(fs.readFileSync(certPath, "utf8")).toBe("an earlier file\n");
});

test.skipIf(process.platform === "win32")(
  "handler refuses to export over the file a symlinked identity path resolves to",
  async () => {
    const realPath = path.join(dir, "real-id.json");
    idFile.saveSigningIdentity(
      realPath,
      await generateSigningIdentity("Party A"),
    );
    const before = fs.readFileSync(realPath, "utf8");
    const linkPath = path.join(dir, "id.json");
    fs.symlinkSync(realPath, linkPath);
    await expect(exportCertificate(linkPath, realPath)).rejects.toThrow(
      "exit:64",
    );
    expect(fs.readFileSync(realPath, "utf8")).toBe(before);
    expect((await loadSigningIdentity(realPath))?.privateKey).toBeDefined();
  },
);

// --- handler: repeated single-value flag -------------------------------------

test("handler rejects a repeated single-value flag with a usage error (exit 64)", async () => {
  // A repeated --identity (a string flag) is read through singleValue inside the
  // command's try block, so the UsageError it raises is mapped to exit 64 by the
  // existing catch -- the same exit code as the unrecognized-value usage errors.
  const exitSpy = captureProcessExit();
  const cwd = process.cwd();
  try {
    process.chdir(dir); // hermetic: no ambient alcove.yaml is consulted
    await expect(
      handler({
        _: [],
        $0: "alcove",
        identity: ["Party A", "Party B"],
        "log-level": "silent",
        force: false,
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
  } finally {
    process.chdir(cwd);
    exitSpy.mockRestore();
  }
});

test("handler rejects a repeated --log-level (exit 64) naming the flag", async () => {
  // --log-level is resolved before the logger exists, so its repeat guard reports
  // on stderr and exits 64 directly rather than through the logger-based catch.
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler({
        _: [],
        $0: "alcove",
        "log-level": ["info", "debug"],
      } as unknown as Arguments),
    ).rejects.toThrow("exit:64");
    expect(errSpy).toHaveBeenCalledWith("--log-level may be given only once");
  } finally {
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }
});

// --- readConfigHints ---------------------------------------------------------

test("readConfigHints returns empty when the default config is absent", () => {
  // run from a dir with no alcove.yaml
  const cwd = process.cwd();
  try {
    process.chdir(dir);
    expect(readConfigHints(undefined, false)).toEqual({});
  } finally {
    process.chdir(cwd);
  }
});

test("readConfigHints throws when an explicit config file is missing", () => {
  expect(() => readConfigHints(path.join(dir, "nope.yaml"), true)).toThrow(
    UsageError,
  );
});

// A YAML parse failure embeds a snippet of the offending source in its message,
// which can hold an inline credential; the path-only guard must close both a
// syntax error (a YAMLParseError reproducing the malformed line) and an
// unresolved alias (a plain ReferenceError echoing the alias name). Mirrors the
// exchange-side guard (exchange.test.ts).
test.each([
  ["syntax error (tab indentation)", (s: string) => `\t  password: ${s}\n`],
  ["unresolved alias", (s: string) => `signing:\n  password: *${s}\n`],
])("readConfigHints does not echo an inline credential: %s", (_, mk) => {
  const SECRET = "S3cr3tSFTPPassw0rd";
  const cfg = path.join(dir, "alcove.yaml");
  fs.writeFileSync(cfg, mk(SECRET));
  let caught: unknown;
  try {
    readConfigHints(cfg, true);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(UsageError);
  expect((caught as Error).message).toContain("could not be parsed as YAML");
  expect((caught as Error).message).not.toContain(SECRET);
});

test("readConfigHints reads a relative identity_file the working directory holds another file at from the configuration's folder and warns, unless --identity-file replaces it", () => {
  const folder = fs.mkdtempSync(path.join(dir, "config-"));
  const elsewhere = fs.mkdtempSync(path.join(dir, "elsewhere-"));
  const cfg = path.join(folder, "alcove.yaml");
  fs.writeFileSync(cfg, "signing:\n  identity_file: id.json\n");
  fs.writeFileSync(path.join(folder, "id.json"), "{}");
  fs.writeFileSync(path.join(elsewhere, "id.json"), "{}");
  const warnings: string[] = [];
  const warn = vi
    .spyOn(getLogger("config"), "warn")
    .mockImplementation((...args: unknown[]) => {
      warnings.push(String(args[0]));
    });
  const cwd = process.cwd();
  try {
    process.chdir(elsewhere);
    expect(readConfigHints(cfg, true, true)).toEqual({ configFile: cfg });
    expect(warnings).toEqual([]);
    expect(readConfigHints(cfg, true)).toEqual({
      configFile: cfg,
      identityFile: path.join(folder, "id.json"),
      identityFileAsWritten: "id.json",
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(
      `signing.identity_file in ${cfg} is written id.json, so this run reads ${path.join(folder, "id.json")}`,
    );
    expect(warnings[0]).toContain(
      `Earlier releases read ${path.join(fs.realpathSync(elsewhere), "id.json")}`,
    );
  } finally {
    process.chdir(cwd);
    warn.mockRestore();
  }
});

test("readConfigHints reads identity and identity_file from YAML", () => {
  const identityFile = platformAbsolutePath("/keys/id.json");
  const cfg = path.join(dir, "alcove.yaml");
  fs.writeFileSync(
    cfg,
    [
      "linkage_terms:",
      "  identity: Party From Config",
      "signing:",
      `  identity_file: ${identityFile}`,
    ].join("\n"),
  );
  expect(readConfigHints(cfg, true)).toEqual({
    configFile: cfg,
    identity: "Party From Config",
    identityFile,
    identityFileAsWritten: identityFile,
  });
});

test("the loaded identity's label is escaped where it is logged", async () => {
  const idPath = path.join(dir, "id.json");
  idFile.saveSigningIdentity(
    idPath,
    await generateSigningIdentity("Sant\u00e9 Records\u0007\u202eUnit"),
  );
  const { stderr } = await runFingerprint({ "identity-file": idPath });
  expect(stderr).toContain("Identity: Sant\\xe9 Records\\x07\\u202eUnit");
});
