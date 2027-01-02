import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NEW_INVITATION_REMEDY } from "@alcove/session/auth";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { KEY_FILE_SHARED_SECRET_FORMAT_MESSAGE } from "@alcove/session/keyFile";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import { rotationHistoryPruneFixtures } from "@alcove/session/testing/rotationHistoryPruneFixtures";
import { localTimeText } from "@alcove/failure-causes/localTime";
import { OUT_OF_SYNC_TOKENS_DOC_URL } from "../../src/docLinks";
import {
  absentKeyFileError,
  buildRotatedKeyFile,
  checkKeyFileExpiry,
  clearRotationInFlight,
  dropPreviousSecret,
  invitationKeyRefusalError,
  invitedKeyContents,
  invitedKeySavedNotice,
  loadKeyFile,
  keyFileFromInvitation,
  keyFileUnusableCauseOf,
  markRotationInFlight,
  rotationInFlightNotice,
  rotationWriteContents,
  saveInvitedKeyFile,
  saveKeyFile,
  storedInvitationKeyNotice,
  type KeyFile,
} from "../../src/keyFile";
import { takenKeyContents } from "../../src/keptConfigurationTake";
import { fileKeyStore, type KeyStore } from "../../src/keyStore";
import {
  exitCodeForError,
  renderFailureForOperator,
} from "../../src/util/exit";
import {
  denyDirectoryWrites,
  restoreDirectoryWrites,
} from "../directoryWriteAccess";
import { denyReads, restoreReads } from "../readAccess";

// 43-char base64url token satisfying the sharedSecret format constraint.
const TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

// A distinct 43-char base64url secret, to prove the provisioned key holds the
// token's secret rather than a coincidental default.
const INVITE_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAM";

function inviteToken(expires?: string): InvitationToken {
  return {
    version: "1",
    linkageTerms: getDefaultLinkageTerms("Inviter Org"),
    sharedSecret: INVITE_SECRET,
    expires,
  };
}

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-test-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

// --- loadKeyFile -------------------------------------------------------------

test("loadKeyFile returns undefined when the file does not exist", () => {
  const result = loadKeyFile(path.join(dir, "missing.key"));
  expect(result).toBeUndefined();
});

test("loadKeyFile parses a valid key file with sharedSecret and expires", () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(
    keyPath,
    JSON.stringify({
      sharedSecret: TOKEN,
      expires: "2027-01-01T00:00:00.000Z",
    }),
  );
  fs.chmodSync(keyPath, 0o600);
  const result = loadKeyFile(keyPath);
  expect(result?.sharedSecret).toBe(TOKEN);
  expect(result?.expires).toBe("2027-01-01T00:00:00.000Z");
});

test("loadKeyFile parses a valid key file with sharedSecret only", () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  fs.chmodSync(keyPath, 0o600);
  const result = loadKeyFile(keyPath);
  expect(result?.sharedSecret).toBe(TOKEN);
  expect(result?.expires).toBeUndefined();
});

test("loadKeyFile throws when sharedSecret is missing", () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(
    keyPath,
    JSON.stringify({ expires: "2027-01-01T00:00:00.000Z" }),
  );
  expect(() => loadKeyFile(keyPath)).toThrow();
});

test("loadKeyFile throws when sharedSecret is empty", () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: "" }));
  expect(() => loadKeyFile(keyPath)).toThrow();
});

test("loadKeyFile throws when expires is not a valid ISO 8601 datetime", () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(
    keyPath,
    JSON.stringify({ sharedSecret: TOKEN, expires: "not-a-date" }),
  );
  expect(() => loadKeyFile(keyPath)).toThrow();
});

test("loadKeyFile does not echo file content on an invalid-JSON key file", () => {
  // The key file holds the shared secret. A JSON parse failure must report
  // path-only: Node's JSON.parse echoes a snippet of the source start in its
  // message (here exactly the leading 10 chars), so a file that begins with the
  // secret would otherwise leak it. The 10-char marker leads the file so the old
  // (content-echoing) path would expose it; the guard must not.
  const keyPath = path.join(dir, ".alcove.key");
  const MARKER = "LEAKME1234";
  fs.writeFileSync(keyPath, `${MARKER} not json`);
  let caught: unknown;
  try {
    loadKeyFile(keyPath);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(UsageError);
  expect((caught as Error).message).toContain(keyPath);
  expect((caught as Error).message).toContain(NOT_A_KEY_FILE);
  expect(renderFailureForOperator(caught)).not.toContain(MARKER);
});

const NOT_A_KEY_FILE = "is not a key file this version of Alcove can read.";

/** What loading the key file at `keyPath` throws. */
function loadFailure(keyPath: string): unknown {
  try {
    loadKeyFile(keyPath);
  } catch (err) {
    return err;
  }
  throw new Error("the key file loaded");
}

test.each([
  ["a field off its format", JSON.stringify({ sharedSecret: "short" })],
  ["cut-off JSON", '{"sharedSecret":"AAAA'],
])("loadKeyFile names %s as malformed, with no parser text", (_, source) => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, source);
  const err = loadFailure(keyPath);
  expect(exitCodeForError(err)).toBe(64);
  expect((err as Error).message).toBe(`${keyPath} ${NOT_A_KEY_FILE}`);
  expect((err as Error).cause).toBeUndefined();
  expect(keyFileUnusableCauseOf(err)).toEqual({
    kind: "key-file-unusable",
    path: keyPath,
    problem: "malformed",
  });
});

test("loadKeyFile names a key file a newer version wrote", () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(
    keyPath,
    JSON.stringify({ version: 99, sharedSecret: TOKEN }),
  );
  const err = loadFailure(keyPath);
  expect((err as Error).message).toContain("a newer version of Alcove");
  expect(keyFileUnusableCauseOf(err)?.problem).toBe("newer");
});

test("loadKeyFile names a file this process may not read as unreadable", () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, { sharedSecret: TOKEN });
  denyReads(keyPath);
  try {
    const err = loadFailure(keyPath);
    expect(exitCodeForError(err)).toBe(64);
    expect(keyFileUnusableCauseOf(err)).toEqual({
      kind: "key-file-unusable",
      path: keyPath,
      problem: "unreadable",
      accessRefused: true,
    });
  } finally {
    restoreReads(keyPath);
  }
});

test("loadKeyFile names a folder at the path as not a file", () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.mkdirSync(keyPath);
  expect(keyFileUnusableCauseOf(loadFailure(keyPath))?.problem).toBe(
    "not-a-file",
  );
});

test("an absent key file is missing, and a link to nothing is not a file", () => {
  const keyPath = path.join(dir, ".alcove.key");
  expect(keyFileUnusableCauseOf(absentKeyFileError(keyPath))?.problem).toBe(
    "missing",
  );
  fs.symlinkSync(path.join(dir, "gone"), keyPath);
  expect(loadKeyFile(keyPath)).toBeUndefined();
  expect(keyFileUnusableCauseOf(absentKeyFileError(keyPath))?.problem).toBe(
    "not-a-file",
  );
});

test.skipIf(process.platform === "win32")(
  "a link that loops is not a file, and one on the way to the key file leaves it missing",
  async () => {
    const loop = path.join(dir, "loop");
    fs.symlinkSync(loop, loop);
    const err = loadFailure(loop);
    expect(exitCodeForError(err)).toBe(64);
    expect(keyFileUnusableCauseOf(err)).toEqual({
      kind: "key-file-unusable",
      path: loop,
      problem: "not-a-file",
    });
    const shown = renderFailureForOperator(err);
    expect(shown).toContain("move what is at that path aside");
    expect(shown).not.toContain("mount");
    expect(
      keyFileUnusableCauseOf(loadFailure(path.join(loop, ".alcove.key")))
        ?.problem,
    ).toBe("missing");
    expect((await refusalOver(loop)).message).toContain(
      "It could not be read (too many symbolic links encountered, ELOOP). " +
        FIX_OR_MOVE_ASIDE,
    );
    expect(
      (await refusalOver(path.join(loop, ".alcove.key"))).message,
    ).toContain("Make the folder holding the key file reachable again");
  },
);

// --- saveKeyFile -------------------------------------------------------------

test("saveKeyFile writes a file that loadKeyFile can read back", () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, {
    sharedSecret: TOKEN,
    expires: "2028-06-01T12:00:00.000Z",
  });
  const result = loadKeyFile(keyPath);
  expect(result?.sharedSecret).toBe(TOKEN);
  expect(result?.expires).toBe("2028-06-01T12:00:00.000Z");
});

test("saveKeyFile writes valid JSON with a trailing newline", () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, { sharedSecret: TOKEN });
  const raw = fs.readFileSync(keyPath, "utf8");
  expect(() => JSON.parse(raw)).not.toThrow();
  expect(raw.endsWith("\n")).toBe(true);
});

test("saveKeyFile rejects a malformed sharedSecret before writing to disk", () => {
  const keyPath = path.join(dir, ".alcove.key");
  // UsageError (not a plain Error) so the CLI classifies it as exit 64, not a
  // transport failure (exit 69).
  expect(() => saveKeyFile(keyPath, { sharedSecret: "too-short" })).toThrow(
    UsageError,
  );
  expect(() => saveKeyFile(keyPath, { sharedSecret: "too-short" })).toThrow(
    "base64url-encoded 32-byte value",
  );
  expect(fs.existsSync(keyPath)).toBe(false);
});

// --- keyFileFromInvitation / saveInvitedKeyFile -----------------------------

/** The key {@link keyFileFromInvitation} returns to write, or a failure. */
async function keyToWrite(
  invitation: string,
  keyPath: string,
): Promise<KeyFile> {
  const provisioning = await keyFileFromInvitation(
    invitation,
    fileKeyStore(keyPath),
  );
  if (provisioning.kind !== "write")
    throw new Error("expected a key to write, not the stored key");
  return provisioning.keyFile;
}

/** Run `act`, asserting it leaves the key file's bytes as they were. */
async function expectKeyFileUnchanged(
  keyPath: string,
  act: () => Promise<unknown>,
): Promise<void> {
  const before = fs.readFileSync(keyPath, "utf8");
  try {
    await act();
  } finally {
    expect(fs.readFileSync(keyPath, "utf8")).toBe(before);
  }
}

test("keyFileFromInvitation decodes the token's secret and expiry, records the invitation, and writes nothing", async () => {
  // The inviter-side (composing-party) copy holds BOTH the shared secret and
  // the invitation's expiry -- matching `alcove invite`, contrast accept's copy
  // which strips the expiry.
  const keyPath = path.join(dir, ".alcove.key");
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const encoded = await encodeInvitation(inviteToken(expires));
  expect(await keyToWrite(encoded, keyPath)).toEqual({
    sharedSecret: INVITE_SECRET,
    expires,
    invitationVerifier: await deriveHistoryVerifier(INVITE_SECRET),
  });
  expect(fs.existsSync(keyPath)).toBe(false);
});

test("saveInvitedKeyFile writes the decoded key owner-only", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const encoded = await encodeInvitation(inviteToken(expires));
  saveInvitedKeyFile(keyPath, await keyToWrite(encoded, keyPath));
  expect(loadKeyFile(keyPath)).toEqual({
    sharedSecret: INVITE_SECRET,
    expires,
    invitationVerifier: await deriveHistoryVerifier(INVITE_SECRET),
  });
  if (process.platform !== "win32")
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
});

test("keyFileFromInvitation resolves an @path invitation reference", async () => {
  // The @-file form (`--invitation "@code.txt"`) reads the code from a file so it
  // stays out of shell history; the resolved code decodes identically.
  const keyPath = path.join(dir, ".alcove.key");
  const codePath = path.join(dir, "code.txt");
  const encoded = await encodeInvitation(inviteToken());
  fs.writeFileSync(codePath, `${encoded}\n`);
  expect((await keyToWrite(`@${codePath}`, keyPath)).sharedSecret).toBe(
    INVITE_SECRET,
  );
});

test("a retry before the rotation runs from the stored key and writes nothing", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const encoded = await encodeInvitation(inviteToken());
  saveInvitedKeyFile(keyPath, await keyToWrite(encoded, keyPath));
  await expectKeyFileUnchanged(keyPath, async () =>
    expect(await keyFileFromInvitation(encoded, fileKeyStore(keyPath))).toEqual(
      { kind: "stored" },
    ),
  );
});

test.each(["initiator", "responder"] as const)(
  "a retry after the %s's rotation runs from the stored key and writes nothing",
  async (role) => {
    const keyPath = path.join(dir, ".alcove.key");
    const encoded = await encodeInvitation(inviteToken());
    const invited = await keyToWrite(encoded, keyPath);
    saveKeyFile(
      keyPath,
      await rotationWriteContents({
        rotatedSecret: NEXT_SECRET,
        tokenMaxAgeDays: undefined,
        now: Date.now(),
        role,
        usedPrevious: false,
        atRunStart: invited,
      }),
    );
    // The initiator's confirmation write, past which the file holds no
    // previous secret either.
    dropPreviousSecret(keyPath, NEXT_SECRET);
    expect(loadKeyFile(keyPath)?.sharedSecret).toBe(NEXT_SECRET);
    await expectKeyFileUnchanged(keyPath, async () =>
      expect(
        await keyFileFromInvitation(encoded, fileKeyStore(keyPath)),
      ).toEqual({ kind: "stored" }),
    );
  },
);

test("a retry after several rotations runs from the stored key, the invitation's own expiry long past", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const realNow = Date.now();
  const encoded = await encodeInvitation(
    inviteToken(new Date(realNow + 60_000).toISOString()),
  );
  let held = await keyToWrite(encoded, keyPath);
  for (const [n, rotatedSecret] of [TOKEN, NEXT_SECRET, TOKEN].entries())
    held = await rotationWriteContents({
      rotatedSecret,
      tokenMaxAgeDays: 30,
      now: realNow + n,
      role: n % 2 === 0 ? "initiator" : "responder",
      usedPrevious: false,
      atRunStart: held,
    });
  saveKeyFile(keyPath, held);
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(realNow + 120_000));
    await expectKeyFileUnchanged(keyPath, async () =>
      expect(
        await keyFileFromInvitation(encoded, fileKeyStore(keyPath)),
      ).toEqual({ kind: "stored" }),
    );
  } finally {
    vi.useRealTimers();
  }
});

test("a key from a different invitation is refused, saying so and naming alcove accept, and is left untouched", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, await invitedKeyContents(TOKEN));
  const encoded = await encodeInvitation(inviteToken());
  await expectKeyFileUnchanged(keyPath, async () => {
    const refusal = await keyFileFromInvitation(
      encoded,
      fileKeyStore(keyPath),
    ).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(UsageError);
    expect((refusal as Error).message).toBe(
      `--invitation wrote nothing: the key file at ${keyPath} holds a key ` +
        "from a different invitation. To replace that key with this " +
        "invitation's, run 'alcove accept' with this invitation. To run " +
        "with the key it holds, drop --invitation.",
    );
  });
});

test("a key that records no invitation is refused, saying the run cannot tell", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const encoded = await encodeInvitation(inviteToken());
  saveKeyFile(keyPath, { sharedSecret: TOKEN });
  await expectKeyFileUnchanged(keyPath, () =>
    expect(
      keyFileFromInvitation(encoded, fileKeyStore(keyPath)),
    ).rejects.toThrow(
      "holds a key that does not record which invitation it came from, so " +
        "this run cannot tell whether it came from this one. To run with " +
        "the key it holds, drop --invitation.",
    ),
  );
});

test("a key that records no invitation but holds this invitation's secret runs from the stored key and writes nothing", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const encoded = await encodeInvitation(inviteToken());
  saveKeyFile(keyPath, { sharedSecret: INVITE_SECRET });
  expect(JSON.parse(fs.readFileSync(keyPath, "utf8")).version).toBe(1);
  await expectKeyFileUnchanged(keyPath, async () =>
    expect(await keyFileFromInvitation(encoded, fileKeyStore(keyPath))).toEqual(
      { kind: "stored" },
    ),
  );
});

test.skipIf(process.platform === "win32")(
  "a link to a missing file at the key path is refused as an unreadable entry, and nothing is written",
  async () => {
    const keyPath = path.join(dir, ".alcove.key");
    const missing = path.join(dir, "missing.key");
    fs.symlinkSync(missing, keyPath);
    const encoded = await encodeInvitation(inviteToken());
    const refusal = await keyFileFromInvitation(
      encoded,
      fileKeyStore(keyPath),
    ).catch((err: unknown) => err);
    expect(refusal).toBeInstanceOf(UsageError);
    expect((refusal as Error).message).toBe(
      `--invitation wrote nothing: the key file at ${keyPath} holds an ` +
        "entry that is not a key file this run can read, such as a link to " +
        "a missing file. Fix that entry or, if no exchange has run with " +
        "this invitation yet, move it aside. Then run the same command again.",
    );
    expect(fs.lstatSync(keyPath).isSymbolicLink()).toBe(true);
    expect(fs.existsSync(missing)).toBe(false);
  },
);

test("a Vault secret emptied between the two reads is refused with no key file cause", async () => {
  const store: KeyStore = {
    ...fileKeyStore("secret/alcove at https://vault.example.org"),
    kind: "vault",
    holdsKey: async () => true,
    load: async () => undefined,
  };
  const refusal = await keyFileFromInvitation(
    await encodeInvitation(inviteToken()),
    store,
  ).catch((err: unknown) => err);
  expect(refusal).toBeInstanceOf(UsageError);
  expect(keyFileUnusableCauseOf(refusal)).toBeUndefined();
});

test("a key file on storage that does not answer is not to be removed", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, { sharedSecret: TOKEN });
  const store: KeyStore = {
    ...fileKeyStore(keyPath),
    load: async () => {
      throw Object.assign(new Error("EIO: i/o error, read"), {
        errno: -5,
        syscall: "read",
        code: "EIO",
      });
    },
  };
  const refusal = await keyFileFromInvitation(
    await encodeInvitation(inviteToken()),
    store,
  ).catch((err: unknown) => err);
  expect((refusal as Error).message).toContain(
    "It could not be read (i/o error, EIO). Make the folder holding the key " +
      "file reachable again, then run the same command again.",
  );
  expect((refusal as Error).message).not.toContain("remove");
});

/** Run `--invitation` over the entry at `keyPath`, returning its refusal. */
async function refusalOver(keyPath: string): Promise<Error> {
  const encoded = await encodeInvitation(inviteToken());
  const refusal = await keyFileFromInvitation(
    encoded,
    fileKeyStore(keyPath),
  ).catch((err: unknown) => err);
  expect(refusal).toBeInstanceOf(UsageError);
  expect(exitCodeForError(refusal)).toBe(64);
  return refusal as Error;
}

/** Every file under `target`, with its bytes, so a write shows. */
function snapshot(target: string): Array<[string, string]> {
  if (!fs.lstatSync(target).isDirectory())
    return [[target, fs.readFileSync(target, "utf8")]];
  return fs
    .readdirSync(target)
    .flatMap((name) => snapshot(path.join(target, name)));
}

const FIX_OR_MOVE_ASIDE =
  "Fix that entry or, if no exchange has run with this invitation yet, move " +
  "it aside. Then run the same command again.";
const NEWER_REMEDY =
  "Use the version of Alcove that wrote the key file, or a newer one.";

const UNREADABLE_FILE_CONTENTS: ReadonlyArray<{
  name: string;
  contents: string;
  says: string;
  /** The refusal's own remedy, where it is not FIX_OR_MOVE_ASIDE. */
  remedy?: string;
}> = [
  {
    name: "a malformed field",
    contents: JSON.stringify({ sharedSecret: TOKEN, expires: "not a date" }),
    says: "expires",
  },
  {
    name: "a secret that is not a secret",
    contents: JSON.stringify({ sharedSecret: 7 }),
    says: "sharedSecret",
  },
  {
    name: "a version from a newer Alcove",
    contents: JSON.stringify({ version: 99, sharedSecret: TOKEN }),
    says: "version 99",
    remedy: NEWER_REMEDY,
  },
  {
    name: "a field this version does not read",
    contents: JSON.stringify({ sharedSecret: TOKEN, futureField: "x" }),
    says: "futureField",
    remedy: NEWER_REMEDY,
  },
  {
    name: "JSON that is cut off",
    contents: `{"sharedSecret": "${TOKEN}"`,
    says: "It could not be parsed as JSON.",
  },
  {
    name: "no contents",
    contents: "",
    says: "It could not be parsed as JSON.",
  },
];

test.each(UNREADABLE_FILE_CONTENTS)(
  "a key file with $name is refused with exit 64, naming the path and no secret, and is left untouched",
  async ({ contents, says, remedy }) => {
    const keyPath = path.join(dir, ".alcove.key");
    fs.writeFileSync(keyPath, contents);
    const refusal = await refusalOver(keyPath);
    expect(refusal.message).toMatch(/^--invitation wrote nothing: /);
    expect(refusal.message).toContain(keyPath);
    expect(refusal.message).toContain(says);
    expect(refusal.message).not.toContain(TOKEN);
    expect(refusal.message).not.toContain(INVITE_SECRET);
    expect(refusal.message).not.toContain("[{");
    if (remedy === undefined) {
      expect(refusal.message).toMatch(
        new RegExp(`${escapeRegExp(FIX_OR_MOVE_ASIDE)}$`),
      );
    } else {
      expect(refusal.message).toMatch(new RegExp(`${escapeRegExp(remedy)}$`));
      expect(refusal.message).not.toContain("remove");
    }
    expect(fs.readFileSync(keyPath, "utf8")).toBe(contents);
  },
);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("a version from a newer Alcove is refused with the catalog's remedy alone, never advice to remove the key", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(
    keyPath,
    JSON.stringify({ version: 99, sharedSecret: TOKEN }),
  );
  const refusal = await refusalOver(keyPath);
  expect(refusal.message).toBe(
    `--invitation wrote nothing: the key file at ${keyPath} holds an entry ` +
      "that is not a key file this run can read. version: The key file is " +
      "format version 99, made by a newer version of Alcove than this one, " +
      `which reads up to version 2. ${NEWER_REMEDY}`,
  );
  expect(refusal.message).not.toContain("remove");
});

test("a secret that is malformed names its field once", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: "too-short" }));
  const refusal = await refusalOver(keyPath);
  expect(refusal.message).toContain(
    "entry that is not a key file this run can read. sharedSecret must be a base64url-encoded 32-byte value",
  );
  expect(refusal.message).not.toContain("sharedSecret: sharedSecret");
  expect(refusal.message).not.toContain("too-short");
});

/** A key store over `keyPath` whose load raises `err`. */
function keyStoreFailingWith(keyPath: string, err: Error): KeyStore {
  return {
    ...fileKeyStore(keyPath),
    load: async () => {
      throw err;
    },
  };
}

test("a failure the key file's unreadability does not explain passes through unchanged", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  const encoded = await encodeInvitation(inviteToken());
  const typeError = new TypeError("a defect in the load");
  await expect(
    keyFileFromInvitation(encoded, keyStoreFailingWith(keyPath, typeError)),
  ).rejects.toBe(typeError);
  const otherUsage = new UsageError("some other usage failure");
  await expect(
    keyFileFromInvitation(encoded, keyStoreFailingWith(keyPath, otherUsage)),
  ).rejects.toBe(otherUsage);
  const inconsistent = new InternalConsistencyError("inconsistent");
  await expect(
    keyFileFromInvitation(encoded, keyStoreFailingWith(keyPath, inconsistent)),
  ).rejects.toBe(inconsistent);
});

/** A coded error of the kind Node raises for a call it refuses, not a read. */
function codedError<E extends Error>(err: E, code: string): E {
  return Object.assign(err, { code });
}

test("a key file too large to read is refused as an unreadable entry", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  const encoded = await encodeInvitation(inviteToken());
  for (const code of ["ERR_STRING_TOO_LONG", "ERR_FS_FILE_TOO_LARGE"]) {
    const tooLarge = codedError(new Error("too large"), code);
    const caught = await keyFileFromInvitation(
      encoded,
      keyStoreFailingWith(keyPath, tooLarge),
    ).catch((err: unknown) => err);
    expect(caught).toBeInstanceOf(UsageError);
    expect(exitCodeForError(caught)).toBe(64);
    expect(String((caught as Error).message)).toContain(
      "It is too large to be a key file. Fix that entry or, if",
    );
  }
});

test("a coded TypeError or RangeError of the load keeps its class and is not refused as unreadable", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  const encoded = await encodeInvitation(inviteToken());
  const typeError = codedError(
    new TypeError("bad argument"),
    "ERR_INVALID_ARG_TYPE",
  );
  await expect(
    keyFileFromInvitation(encoded, keyStoreFailingWith(keyPath, typeError)),
  ).rejects.toBe(typeError);
  const rangeError = codedError(
    new RangeError("out of range"),
    "ERR_OUT_OF_RANGE",
  );
  await expect(
    keyFileFromInvitation(encoded, keyStoreFailingWith(keyPath, rangeError)),
  ).rejects.toBe(rangeError);
  expect(exitCodeForError(typeError)).toBe(69);
});

test("a key path holding a NUL byte is not refused as an unreadable entry", async () => {
  const keyPath = path.join(dir, ".alcove\0.key");
  const encoded = await encodeInvitation(inviteToken());
  const outcome = await keyFileFromInvitation(
    encoded,
    fileKeyStore(keyPath),
  ).catch((err: unknown) => err);
  expect(String(outcome)).not.toContain("It could not be read");
  expect(String(outcome)).not.toContain("wrote nothing");
});

test("an object with an issues array that is not the library's schema failure passes through", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
  const encoded = await encodeInvitation(inviteToken());
  const lookalike = Object.assign(new Error("not a schema failure"), {
    issues: [{ path: ["sharedSecret"], message: "looks like an issue" }],
  });
  await expect(
    keyFileFromInvitation(encoded, keyStoreFailingWith(keyPath, lookalike)),
  ).rejects.toBe(lookalike);
  const plain = { issues: [{ path: ["sharedSecret"], message: "x" }] };
  const plainStore = {
    ...fileKeyStore(keyPath),
    load: async () => {
      throw plain;
    },
  };
  await expect(keyFileFromInvitation(encoded, plainStore)).rejects.toBe(plain);
});

test.each([
  ["EACCES", "permission denied"],
  ["EPERM", "operation not permitted"],
])(
  "a %s on the key file is refused to make it readable, never to remove it",
  async (code, words) => {
    const keyPath = path.join(dir, ".alcove.key");
    fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
    const encoded = await encodeInvitation(inviteToken());
    const systemError = Object.assign(new Error(`${code}: denied, open`), {
      code,
      errno: -13,
      syscall: "open",
    });
    const refusal = await keyFileFromInvitation(
      encoded,
      keyStoreFailingWith(keyPath, systemError),
    ).catch((err: unknown) => err as Error);
    expect(exitCodeForError(refusal)).toBe(64);
    expect((refusal as Error).message).toBe(
      `--invitation wrote nothing: the key file at ${keyPath} holds an ` +
        "entry that is not a key file this run can read. It could not be " +
        `read (${words}, ${code}). Make the key file readable by the ` +
        "account this run uses, then run the same command again.",
    );
    expect((refusal as Error).message).not.toContain("remove");
    expect((refusal as Error).cause).toBe(systemError);
  },
);

test.each(UNREADABLE_FILE_CONTENTS)(
  "a key file with $name is refused with no cause and no dump of the failure",
  async ({ contents }) => {
    const keyPath = path.join(dir, ".alcove.key");
    fs.writeFileSync(keyPath, contents);
    const refusal = await refusalOver(keyPath);
    expect(refusal.cause).toBeUndefined();
    const rendered = renderFailureForOperator(refusal);
    expect(rendered).not.toContain("caused by");
    expect(rendered).not.toMatch(/[[{]/);
  },
);

test("a malformed secret is refused with the fix-or-move-aside remedy alone, not the library's request for a new invitation", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: "too-short" }));
  const refusal = await refusalOver(keyPath);
  expect(refusal.message).not.toContain(NEW_INVITATION_REMEDY);
  expect(refusal.message).not.toContain("new invitation");
  expect(refusal.message).toBe(
    `--invitation wrote nothing: the key file at ${keyPath} holds an entry ` +
      "that is not a key file this run can read. " +
      `${KEY_FILE_SHARED_SECRET_FORMAT_MESSAGE}. ${FIX_OR_MOVE_ASIDE}`,
  );
});

test("the refusal of an unreadable key file carries the error that caused it", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.mkdirSync(keyPath);
  const refusal = await refusalOver(keyPath);
  expect((refusal.cause as NodeJS.ErrnoException).code).toBe("EISDIR");
});

test("a directory at the key path is refused with exit 64, naming the path and the error code, and is left untouched", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.mkdirSync(keyPath);
  fs.writeFileSync(path.join(keyPath, "inside"), TOKEN);
  const before = snapshot(keyPath);
  const refusal = await refusalOver(keyPath);
  expect(refusal.message).toBe(
    `--invitation wrote nothing: the key file at ${keyPath} holds an entry ` +
      "that is not a key file this run can read. It could not be read " +
      `(illegal operation on a directory, EISDIR). ${FIX_OR_MOVE_ASIDE}`,
  );
  expect(snapshot(keyPath)).toEqual(before);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a key file the user cannot read is refused with exit 64, naming the path and the error code, and is left untouched",
  async () => {
    const keyPath = path.join(dir, ".alcove.key");
    fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }));
    fs.chmodSync(keyPath, 0o000);
    try {
      const refusal = await refusalOver(keyPath);
      expect(refusal.message).toContain(keyPath);
      expect(refusal.message).toContain("(permission denied, EACCES)");
      expect(refusal.message).toContain("Make the key file readable");
      expect(refusal.message).not.toContain("remove");
      expect(refusal.message).not.toContain(TOKEN);
    } finally {
      fs.chmodSync(keyPath, 0o600);
    }
    expect(snapshot(keyPath)).toEqual([
      [keyPath, JSON.stringify({ sharedSecret: TOKEN })],
    ]);
  },
);

test("a malformed field is refused naming the field and rule, in one sentence for each", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(
    keyPath,
    JSON.stringify({ sharedSecret: TOKEN, expires: "not a date" }),
  );
  const refusal = await refusalOver(keyPath);
  expect(refusal.message).toMatch(
    new RegExp(
      `^--invitation wrote nothing: the key file at ${keyPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} holds an entry that is not a key file this run can read\\. expires: .+\\. ${escapeRegExp(FIX_OR_MOVE_ASIDE)}$`,
    ),
  );
});

test("a take by alcove accept replaces the invitation the key records", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const first = await encodeInvitation(inviteToken());
  const taken = await encodeInvitation({
    ...inviteToken(),
    sharedSecret: TOKEN,
  });
  saveKeyFile(
    keyPath,
    await takenKeyContents({
      current: await keyToWrite(first, keyPath),
      sharedSecret: TOKEN,
      expires: undefined,
      now: Date.now(),
    }),
  );
  expect(loadKeyFile(keyPath)?.invitationVerifier).toBe(
    await deriveHistoryVerifier(TOKEN),
  );
  await expect(
    keyFileFromInvitation(first, fileKeyStore(keyPath)),
  ).rejects.toThrow("holds a key from a different invitation");
  expect(await keyFileFromInvitation(taken, fileKeyStore(keyPath))).toEqual({
    kind: "stored",
  });
});

test("no refusal or notice holds the secret or the verifier", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const encoded = await encodeInvitation(inviteToken());
  const verifier = await deriveHistoryVerifier(INVITE_SECRET);
  const store = { kind: "file" as const, location: keyPath };
  const texts = [
    invitedKeySavedNotice(store),
    storedInvitationKeyNotice(store),
    ...(
      [
        "different-invitation",
        "no-invitation-record",
        "unreadable-entry",
        "saved-since-check",
      ] as const
    ).map((reason) => invitationKeyRefusalError(store, reason).message),
  ];
  saveKeyFile(keyPath, { sharedSecret: TOKEN });
  texts.push(
    String(
      await keyFileFromInvitation(encoded, fileKeyStore(keyPath)).catch(
        (err: unknown) => err,
      ),
    ),
  );
  for (const text of texts) {
    expect(text).not.toContain(INVITE_SECRET);
    expect(text).not.toContain(verifier);
    expect(text).not.toContain(encoded);
  }
});

test("saveInvitedKeyFile refuses a key file written after the decode, leaving it untouched", async () => {
  // The decode found no key file; a second process provisions before the
  // write. The exclusive create refuses rather than overwrite.
  const keyPath = path.join(dir, ".alcove.key");
  const encoded = await encodeInvitation(inviteToken());
  const decoded = await keyToWrite(encoded, keyPath);
  const concurrentWriterContent =
    JSON.stringify({ sharedSecret: TOKEN }) + "\n";
  fs.writeFileSync(keyPath, concurrentWriterContent);
  let refusal: unknown;
  try {
    saveInvitedKeyFile(keyPath, decoded);
  } catch (err) {
    refusal = err;
  }
  expect(refusal).toBeInstanceOf(UsageError);
  expect((refusal as Error).message).toBe(
    `--invitation wrote nothing: the key file at ${keyPath} holds a key ` +
      "saved after this run found it empty. Run the same command again.",
  );
  expect(fs.readFileSync(keyPath, "utf8")).toBe(concurrentWriterContent);
});

test("keyFileFromInvitation fails closed on a malformed code", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  await expect(
    keyFileFromInvitation("not-a-valid-invitation", fileKeyStore(keyPath)),
  ).rejects.toBeInstanceOf(UsageError);
  expect(fs.existsSync(keyPath)).toBe(false);
});

test("keyFileFromInvitation refuses a malformed code over a stored key, leaving it untouched", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, await invitedKeyContents(INVITE_SECRET));
  await expectKeyFileUnchanged(keyPath, () =>
    expect(
      keyFileFromInvitation("not-a-valid-invitation", fileKeyStore(keyPath)),
    ).rejects.toThrow("invalid invitation"),
  );
});

test("keyFileFromInvitation fails closed on an expired code", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const realNow = Date.now();
  const expires = new Date(realNow + 60_000).toISOString();
  // Encode while still in the future (encodeInvitation requires it), then advance
  // past the expiry so the decode rejects it by name.
  const encoded = await encodeInvitation(inviteToken(expires));
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(realNow + 120_000));
    await expect(
      keyFileFromInvitation(encoded, fileKeyStore(keyPath)),
    ).rejects.toThrow(`the invitation expired ${localTimeText(expires)};`);
  } finally {
    vi.useRealTimers();
  }
  expect(fs.existsSync(keyPath)).toBe(false);
});

// --- buildRotatedKeyFile -----------------------------------------------------

// A fixed clock so the computed `expires` can be asserted exactly rather than
// within a tolerance (the production caller passes Date.now()).
const FIXED_NOW = Date.parse("2026-01-01T00:00:00.000Z");

test("buildRotatedKeyFile stamps expires = now + tokenMaxAgeDays days when set", () => {
  const result = buildRotatedKeyFile(TOKEN, 30, FIXED_NOW);
  expect(result.sharedSecret).toBe(TOKEN);
  // 2026-01-01 + 30 days = 2026-01-31 (January has 31 days).
  expect(result.expires).toBe("2026-01-31T00:00:00.000Z");
});

test("buildRotatedKeyFile omits expires when tokenMaxAgeDays is undefined", () => {
  const result = buildRotatedKeyFile(TOKEN, undefined, FIXED_NOW);
  expect(result.sharedSecret).toBe(TOKEN);
  expect(result.expires).toBeUndefined();
});

test("buildRotatedKeyFile uses the exact 86_400_000 ms-per-day formula", () => {
  const result = buildRotatedKeyFile(TOKEN, 1, FIXED_NOW);
  expect(Date.parse(result.expires as string) - FIXED_NOW).toBe(86_400_000);
});

test("buildRotatedKeyFile rejects a non-positive tokenMaxAgeDays", () => {
  // Defense-in-depth against a caller bypassing schema validation: 0 or a
  // negative would stamp an immediately-expired token. UsageError -> exit 64.
  expect(() => buildRotatedKeyFile(TOKEN, 0, FIXED_NOW)).toThrow(UsageError);
  expect(() => buildRotatedKeyFile(TOKEN, -5, FIXED_NOW)).toThrow(UsageError);
});

test("buildRotatedKeyFile rejects a non-integer tokenMaxAgeDays", () => {
  // A float would stamp a sub-day boundary the schema's z.int() forbids.
  expect(() => buildRotatedKeyFile(TOKEN, 1.5, FIXED_NOW)).toThrow(UsageError);
});

test("buildRotatedKeyFile rejects a tokenMaxAgeDays that overflows the date range", () => {
  // A safety check for a caller bypassing the config-schema cap (MAX_TOKEN_MAX_AGE_DAYS):
  // a value whose `now + N days` stamp leaves the representable Date range fails
  // as a UsageError (exit 64) here, not as an opaque RangeError from toISOString()
  // after a handshake. ~1e8 days overflows the Date range; ~5e6 days stays in
  // range but stamps a >4-digit ISO year that loadKeyFile could not parse back.
  expect(() => buildRotatedKeyFile(TOKEN, 100_000_000, FIXED_NOW)).toThrow(
    UsageError,
  );
  expect(() => buildRotatedKeyFile(TOKEN, 5_000_000, FIXED_NOW)).toThrow(
    UsageError,
  );
});

// --- checkKeyFileExpiry ------------------------------------------------------

test("checkKeyFileExpiry returns ok when there is no expires", () => {
  expect(checkKeyFileExpiry({ sharedSecret: TOKEN }, FIXED_NOW)).toBe("ok");
});

test("checkKeyFileExpiry returns expired when expires is at or before now", () => {
  expect(
    checkKeyFileExpiry(
      { sharedSecret: TOKEN, expires: "2025-12-31T23:59:59.000Z" },
      FIXED_NOW,
    ),
  ).toBe("expired");
  // Exactly now counts as expired.
  expect(
    checkKeyFileExpiry(
      { sharedSecret: TOKEN, expires: new Date(FIXED_NOW).toISOString() },
      FIXED_NOW,
    ),
  ).toBe("expired");
});

test("checkKeyFileExpiry returns ok for a future token when no threshold is given", () => {
  // Without a threshold (no max-age policy in force) an unexpired token is ok,
  // never expiring-soon; only the unconditional expired stop applies.
  expect(
    checkKeyFileExpiry(
      { sharedSecret: TOKEN, expires: "2026-01-02T00:00:00.000Z" },
      FIXED_NOW,
    ),
  ).toBe("ok");
});

test("checkKeyFileExpiry returns expiring-soon within the threshold window", () => {
  // 5 days remaining, threshold 10 days -> expiring soon.
  expect(
    checkKeyFileExpiry(
      { sharedSecret: TOKEN, expires: "2026-01-06T00:00:00.000Z" },
      FIXED_NOW,
      { warnThresholdDays: 10 },
    ),
  ).toBe("expiring-soon");
});

test("checkKeyFileExpiry returns ok beyond the threshold window", () => {
  // 20 days remaining, threshold 10 days -> ok.
  expect(
    checkKeyFileExpiry(
      { sharedSecret: TOKEN, expires: "2026-01-21T00:00:00.000Z" },
      FIXED_NOW,
      { warnThresholdDays: 10 },
    ),
  ).toBe("ok");
});

test("checkKeyFileExpiry treats an unparseable expires as expired (fail closed)", () => {
  // Defense-in-depth for a caller bypassing loadKeyFile's ISO-datetime validation:
  // a malformed timestamp must not be classified as "ok" (NaN <= now is false).
  expect(
    checkKeyFileExpiry(
      { sharedSecret: TOKEN, expires: "not-a-date" },
      FIXED_NOW,
    ),
  ).toBe("expired");
});

test("checkKeyFileExpiry returns expired even when a threshold is given", () => {
  // The expired hard stop takes precedence over the expiring-soon window.
  expect(
    checkKeyFileExpiry(
      { sharedSecret: TOKEN, expires: "2025-06-01T00:00:00.000Z" },
      FIXED_NOW,
      { warnThresholdDays: 10 },
    ),
  ).toBe("expired");
});

test("checkKeyFileExpiry handles a fractional threshold (non-multiple of 3)", () => {
  // token_max_age_days / 3 is fractional for non-multiples (10 / 3 = 3.333...);
  // the millisecond comparison handles it without rounding. 3 days remaining is
  // within 3.333 days (expiring soon); 4 days remaining is beyond it (ok).
  const threshold = 10 / 3;
  expect(
    checkKeyFileExpiry(
      { sharedSecret: TOKEN, expires: "2026-01-04T00:00:00.000Z" },
      FIXED_NOW,
      { warnThresholdDays: threshold },
    ),
  ).toBe("expiring-soon");
  expect(
    checkKeyFileExpiry(
      { sharedSecret: TOKEN, expires: "2026-01-05T00:00:00.000Z" },
      FIXED_NOW,
      { warnThresholdDays: threshold },
    ),
  ).toBe("ok");
});

// --- rotation-in-flight marker -----------------------------------------------

const OTHER_SECRET = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";

test("markRotationInFlight stamps the instant and keeps the secret and expiry", () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, {
    sharedSecret: TOKEN,
    expires: "2030-01-01T00:00:00.000Z",
  });
  markRotationInFlight(keyPath, TOKEN, Date.parse("2026-03-01T12:00:00Z"));
  expect(loadKeyFile(keyPath)).toEqual({
    sharedSecret: TOKEN,
    expires: "2030-01-01T00:00:00.000Z",
    rotationInFlightSince: "2026-03-01T12:00:00.000Z",
  });
});

test("markRotationInFlight keeps an earlier marker's instant", () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, { sharedSecret: TOKEN });
  markRotationInFlight(keyPath, TOKEN, Date.parse("2026-03-01T12:00:00Z"));
  markRotationInFlight(keyPath, TOKEN, Date.parse("2026-03-08T12:00:00Z"));
  expect(loadKeyFile(keyPath)?.rotationInFlightSince).toBe(
    "2026-03-01T12:00:00.000Z",
  );
});

test("markRotationInFlight writes nothing where no key file holds the secret", () => {
  const missing = path.join(dir, "missing.key");
  markRotationInFlight(missing, TOKEN, Date.now());
  expect(fs.existsSync(missing)).toBe(false);

  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, { sharedSecret: OTHER_SECRET });
  markRotationInFlight(keyPath, TOKEN, Date.now());
  expect(loadKeyFile(keyPath)).toEqual({ sharedSecret: OTHER_SECRET });
});

test("the rotated key file holds no marker, so its save clears one", () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, { sharedSecret: TOKEN });
  markRotationInFlight(keyPath, TOKEN, Date.now());
  saveKeyFile(keyPath, buildRotatedKeyFile(OTHER_SECRET, 30, Date.now()));
  expect(loadKeyFile(keyPath)?.rotationInFlightSince).toBeUndefined();
});

test("loadKeyFile rejects a marker that is not an ISO 8601 datetime", () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(
    keyPath,
    JSON.stringify({ sharedSecret: TOKEN, rotationInFlightSince: "soon" }),
  );
  expect(() => loadKeyFile(keyPath)).toThrow();
});

test("rotationInFlightNotice names the instant, both symptoms, and the recovery to read first", () => {
  const notice = rotationInFlightNotice(
    fileKeyStore("/srv/alcove/.alcove.key"),
    "2026-03-01T12:00:00.000Z",
  );
  expect(notice).toBe(
    "The key file at /srv/alcove/.alcove.key records a key exchange that " +
      "began at 2026-03-01T12:00:00.000Z and did not finish. The next run " +
      "usually completes it. If this run fails authentication or never " +
      `meets your partner, see ${OUT_OF_SYNC_TOKENS_DOC_URL} before asking ` +
      "for a new invitation.",
  );
});

test("clearRotationInFlight removes only the marker, and only beside the run's secret", () => {
  const keyPath = path.join(dir, ".alcove.key");
  saveKeyFile(keyPath, {
    sharedSecret: TOKEN,
    expires: "2030-01-01T00:00:00.000Z",
    rotationInFlightSince: "2026-03-01T12:00:00.000Z",
  });
  clearRotationInFlight(keyPath, OTHER_SECRET);
  expect(loadKeyFile(keyPath)?.rotationInFlightSince).toBe(
    "2026-03-01T12:00:00.000Z",
  );
  clearRotationInFlight(keyPath, TOKEN);
  expect(loadKeyFile(keyPath)).toEqual({
    sharedSecret: TOKEN,
    expires: "2030-01-01T00:00:00.000Z",
  });
});

// --- on-disk compatibility ---------------------------------------------------

const PENDING_FILE_BYTES =
  "{\n" +
  `  "sharedSecret": "${TOKEN}",\n` +
  '  "expires": "2030-01-01T00:00:00.000Z",\n' +
  '  "relayRegistrationPendingSince": "2026-02-01T00:00:00.000Z"\n' +
  "}\n";

test("a key file without a version reads, and each write states version 1 first", () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, PENDING_FILE_BYTES, { mode: 0o600 });
  expect(loadKeyFile(keyPath)).toEqual({
    sharedSecret: TOKEN,
    expires: "2030-01-01T00:00:00.000Z",
    relayRegistrationPendingSince: "2026-02-01T00:00:00.000Z",
  });

  markRotationInFlight(keyPath, TOKEN, Date.parse("2026-03-01T12:00:00Z"));
  expect(fs.readFileSync(keyPath, "utf8")).toBe(
    "{\n" +
      '  "version": 1,\n' +
      `  "sharedSecret": "${TOKEN}",\n` +
      '  "expires": "2030-01-01T00:00:00.000Z",\n' +
      '  "relayRegistrationPendingSince": "2026-02-01T00:00:00.000Z",\n' +
      '  "rotationInFlightSince": "2026-03-01T12:00:00.000Z"\n' +
      "}\n",
  );

  clearRotationInFlight(keyPath, TOKEN);
  expect(fs.readFileSync(keyPath, "utf8")).toBe(
    PENDING_FILE_BYTES.replace("{\n", '{\n  "version": 1,\n'),
  );

  saveKeyFile(keyPath, buildRotatedKeyFile(TOKEN, undefined, 0));
  expect(fs.readFileSync(keyPath, "utf8")).toBe(
    `{\n  "version": 1,\n  "sharedSecret": "${TOKEN}"\n}\n`,
  );
});

test("a field the key file schema does not know is refused as a newer version's and the file left as it is", () => {
  const keyPath = path.join(dir, ".alcove.key");
  const bytes =
    "{\n" +
    `  "sharedSecret": "${TOKEN}",\n` +
    '  "fieldFromALaterBuild": "2026-02-01T00:00:00.000Z"\n' +
    "}\n";
  fs.writeFileSync(keyPath, bytes, { mode: 0o600 });
  expect(keyFileUnusableCauseOf(loadFailure(keyPath))?.problem).toBe("newer");
  expect(() =>
    markRotationInFlight(keyPath, TOKEN, Date.parse("2026-03-01T12:00:00Z")),
  ).toThrow("was written by a newer version of Alcove");
  expect(fs.readFileSync(keyPath, "utf8")).toBe(bytes);
});

// --- The previous secret and the rotation history ---------------------------

// A third distinct secret: the one a rotation stores.
const NEXT_SECRET = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
const ROTATED_AT = Date.parse("2026-06-01T00:00:00Z");
const LATER = "2026-09-01T00:00:00.000Z";
const EARLIER = "2026-03-01T00:00:00.000Z";

test("an initiator's rotation write keeps the secret its handshake used, with its expires, and adds its verifier to the history", async () => {
  const written = await rotationWriteContents({
    rotatedSecret: NEXT_SECRET,
    tokenMaxAgeDays: undefined,
    now: ROTATED_AT,
    role: "initiator",
    usedPrevious: false,
    atRunStart: { sharedSecret: TOKEN, expires: LATER },
  });
  expect(written).toEqual({
    sharedSecret: NEXT_SECRET,
    previousSharedSecret: TOKEN,
    previousExpires: LATER,
    rotationHistory: [
      { verifier: await deriveHistoryVerifier(TOKEN), expires: LATER },
    ],
  });
});

test("a responder's rotation write keeps no previous secret and drops one the file held", async () => {
  const written = await rotationWriteContents({
    rotatedSecret: NEXT_SECRET,
    tokenMaxAgeDays: 30,
    now: ROTATED_AT,
    role: "responder",
    usedPrevious: false,
    atRunStart: {
      sharedSecret: TOKEN,
      previousSharedSecret: INVITE_SECRET,
      rotationHistory: [
        { verifier: await deriveHistoryVerifier(INVITE_SECRET) },
      ],
    },
  });
  expect(written.previousSharedSecret).toBeUndefined();
  expect(written.previousExpires).toBeUndefined();
  expect(written.expires).toBe(
    buildRotatedKeyFile(NEXT_SECRET, 30, ROTATED_AT).expires,
  );
  expect(written.rotationHistory).toEqual([
    { verifier: await deriveHistoryVerifier(TOKEN) },
    { verifier: await deriveHistoryVerifier(INVITE_SECRET) },
  ]);
});

test.each(["initiator", "responder"] as const)(
  "a %s's write after a handshake under the previous secret adds nothing to the history and discards the unshared current secret",
  async (role) => {
    const history = [
      { verifier: await deriveHistoryVerifier(INVITE_SECRET), expires: LATER },
    ];
    const written = await rotationWriteContents({
      rotatedSecret: NEXT_SECRET,
      tokenMaxAgeDays: undefined,
      now: ROTATED_AT,
      role,
      usedPrevious: true,
      atRunStart: {
        sharedSecret: TOKEN,
        previousSharedSecret: INVITE_SECRET,
        previousExpires: LATER,
        rotationHistory: history,
      },
    });
    expect(written.rotationHistory).toEqual(history);
    expect(JSON.stringify(written)).not.toContain(TOKEN);
    if (role === "initiator") {
      expect(written.previousSharedSecret).toBe(INVITE_SECRET);
      expect(written.previousExpires).toBe(LATER);
    } else {
      expect(written.previousSharedSecret).toBeUndefined();
    }
  },
);

test.each(rotationHistoryPruneFixtures.map((f) => [f.label, f] as const))(
  "a rotation write prunes the history as every app does: %s",
  async (_label, fixture) => {
    const retired =
      fixture.retired === undefined
        ? []
        : [
            {
              verifier: await deriveHistoryVerifier(TOKEN),
              ...(fixture.retired.expires !== undefined && {
                expires: fixture.retired.expires,
              }),
            },
          ];
    const written = await rotationWriteContents({
      rotatedSecret: INVITE_SECRET,
      tokenMaxAgeDays: undefined,
      now: fixture.now,
      role: "responder",
      usedPrevious: fixture.retired === undefined,
      atRunStart: {
        sharedSecret: TOKEN,
        ...(fixture.retired?.expires !== undefined && {
          expires: fixture.retired.expires,
        }),
        previousSharedSecret: INVITE_SECRET,
        rotationHistory: fixture.history,
      },
    });
    expect(written.rotationHistory ?? []).toEqual(
      [...retired, ...fixture.history].slice(0, fixture.kept),
    );
  },
);

test("a rotation write over a full history keeps the 64 newest verifiers", async () => {
  const full = Array.from({ length: 64 }, (_, n) => ({
    verifier: TOKEN.slice(0, 40) + String(n).padStart(2, "0") + "A",
  }));
  const written = await rotationWriteContents({
    rotatedSecret: NEXT_SECRET,
    tokenMaxAgeDays: undefined,
    now: ROTATED_AT,
    role: "responder",
    usedPrevious: false,
    atRunStart: { sharedSecret: TOKEN, rotationHistory: full },
  });
  expect(written.rotationHistory).toHaveLength(64);
  expect(written.rotationHistory?.[0]?.verifier).toBe(
    await deriveHistoryVerifier(TOKEN),
  );
  expect(written.rotationHistory?.[63]).toEqual(full[62]);
});

test("the confirmation write drops the previous secret and its expires, and keeps the rest", () => {
  const keyPath = path.join(dir, ".alcove.key");
  const history = [{ verifier: INVITE_SECRET }];
  saveKeyFile(keyPath, {
    sharedSecret: NEXT_SECRET,
    previousSharedSecret: TOKEN,
    previousExpires: LATER,
    relayRegistrationPendingSince: EARLIER,
    rotationHistory: history,
  });
  dropPreviousSecret(keyPath, NEXT_SECRET);
  expect(loadKeyFile(keyPath)).toEqual({
    sharedSecret: NEXT_SECRET,
    relayRegistrationPendingSince: EARLIER,
    rotationHistory: history,
  });
});

test("the confirmation write leaves a file holding another secret alone", () => {
  const keyPath = path.join(dir, ".alcove.key");
  const held = { sharedSecret: TOKEN, previousSharedSecret: INVITE_SECRET };
  saveKeyFile(keyPath, held);
  dropPreviousSecret(keyPath, NEXT_SECRET);
  expect(loadKeyFile(keyPath)).toEqual(held);
});

test.skipIf(process.getuid?.() === 0)(
  "a confirmation write that fails leaves the file as it was, both secrets in it",
  () => {
    const keyPath = path.join(dir, ".alcove.key");
    saveKeyFile(keyPath, {
      sharedSecret: NEXT_SECRET,
      previousSharedSecret: TOKEN,
      previousExpires: LATER,
      rotationHistory: [{ verifier: INVITE_SECRET }],
    });
    const before = fs.readFileSync(keyPath, "utf8");
    denyDirectoryWrites(dir);
    try {
      expect(() => dropPreviousSecret(keyPath, NEXT_SECRET)).toThrow();
    } finally {
      restoreDirectoryWrites(dir);
    }
    expect(fs.readFileSync(keyPath, "utf8")).toBe(before);
    expect(fs.readdirSync(dir)).toEqual([".alcove.key"]);
  },
);

test("a re-invite's key file holds no previous secret and no history", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const keyFile = await keyToWrite(
    await encodeInvitation(inviteToken()),
    keyPath,
  );
  saveInvitedKeyFile(keyPath, keyFile);
  const written = loadKeyFile(keyPath);
  expect(written?.previousSharedSecret).toBeUndefined();
  expect(written?.rotationHistory).toBeUndefined();
});
