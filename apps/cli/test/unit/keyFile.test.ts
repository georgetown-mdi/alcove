import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  deriveHistoryVerifier,
  encodeInvitation,
  getDefaultLinkageTerms,
  UsageError,
} from "@alcove/core";
import type { InvitationToken } from "@alcove/core";
import { rotationHistoryPruneFixtures } from "@alcove/core/testing";
import { OUT_OF_SYNC_TOKENS_DOC_URL } from "../../src/docLinks";
import {
  buildRotatedKeyFile,
  checkKeyFileExpiry,
  clearRotationInFlight,
  dropPreviousSecret,
  loadKeyFile,
  keyFileFromInvitation,
  markRotationInFlight,
  rotationInFlightNotice,
  rotationWriteContents,
  saveInvitedKeyFile,
  saveKeyFile,
} from "../../src/keyFile";
import { fileKeyStore } from "../../src/keyStore";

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
  expect((caught as Error).message).toContain("could not be parsed as JSON");
  expect((caught as Error).message).not.toContain(MARKER);
});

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

test("keyFileFromInvitation decodes the token's secret and expiry and writes nothing", async () => {
  // The inviter-side (composing-party) copy holds BOTH the shared secret and
  // the invitation's expiry -- matching `alcove invite`, contrast accept's copy
  // which strips the expiry.
  const keyPath = path.join(dir, ".alcove.key");
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const encoded = await encodeInvitation(inviteToken(expires));
  expect(await keyFileFromInvitation(encoded, fileKeyStore(keyPath))).toEqual({
    sharedSecret: INVITE_SECRET,
    expires,
  });
  expect(fs.existsSync(keyPath)).toBe(false);
});

test("saveInvitedKeyFile writes the decoded key owner-only", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const encoded = await encodeInvitation(inviteToken(expires));
  saveInvitedKeyFile(
    keyPath,
    await keyFileFromInvitation(encoded, fileKeyStore(keyPath)),
  );
  expect(loadKeyFile(keyPath)).toEqual({
    sharedSecret: INVITE_SECRET,
    expires,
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
  expect(
    (await keyFileFromInvitation(`@${codePath}`, fileKeyStore(keyPath)))
      .sharedSecret,
  ).toBe(INVITE_SECRET);
});

test("keyFileFromInvitation errors when a key file already exists and leaves it untouched", async () => {
  // A pre-existing key file is a clean, actionable error, never an overwrite:
  // the secret rotates after the first exchange, so re-supplying the original
  // code must not resurrect a stale secret.
  const keyPath = path.join(dir, ".alcove.key");
  const existing = JSON.stringify({ sharedSecret: TOKEN }) + "\n";
  fs.writeFileSync(keyPath, existing);
  const encoded = await encodeInvitation(inviteToken());
  await expect(
    keyFileFromInvitation(encoded, fileKeyStore(keyPath)),
  ).rejects.toBeInstanceOf(UsageError);
  await expect(
    keyFileFromInvitation(encoded, fileKeyStore(keyPath)),
  ).rejects.toThrow("already exists");
  expect(fs.readFileSync(keyPath, "utf8")).toBe(existing);
});

test("keyFileFromInvitation's refusal of an existing key file names alcove accept as the way to take a new invitation", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  fs.writeFileSync(keyPath, JSON.stringify({ sharedSecret: TOKEN }) + "\n");
  const encoded = await encodeInvitation(inviteToken());
  await expect(
    keyFileFromInvitation(encoded, fileKeyStore(keyPath)),
  ).rejects.toThrow(
    "To take a new invitation into this key file, run 'alcove accept' with " +
      "it, which replaces the secret in place. Or drop --invitation to run " +
      "with the existing key.",
  );
});

test("saveInvitedKeyFile refuses a key file written after the decode, leaving it untouched", async () => {
  // The decode's pre-check passed; a second process provisions before the
  // write. The exclusive create refuses with the pre-check's own message.
  const keyPath = path.join(dir, ".alcove.key");
  const encoded = await encodeInvitation(inviteToken());
  const decoded = await keyFileFromInvitation(encoded, fileKeyStore(keyPath));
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
  expect((refusal as Error).message).toContain("already exists");
  expect(fs.readFileSync(keyPath, "utf8")).toBe(concurrentWriterContent);
});

test("keyFileFromInvitation fails closed on a malformed code", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  await expect(
    keyFileFromInvitation("not-a-valid-invitation", fileKeyStore(keyPath)),
  ).rejects.toBeInstanceOf(UsageError);
  expect(fs.existsSync(keyPath)).toBe(false);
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
    ).rejects.toThrow(expires);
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

test("a field the key file schema does not know is refused by name and the file left as it is", () => {
  const keyPath = path.join(dir, ".alcove.key");
  const bytes =
    "{\n" +
    `  "sharedSecret": "${TOKEN}",\n` +
    '  "fieldFromALaterBuild": "2026-02-01T00:00:00.000Z"\n' +
    "}\n";
  fs.writeFileSync(keyPath, bytes, { mode: 0o600 });
  expect(() => loadKeyFile(keyPath)).toThrow(
    'The key file has the field \\"fieldFromALaterBuild\\", which this ' +
      "version of Alcove does not read: it was made by a newer version of " +
      "Alcove.",
  );
  expect(() =>
    markRotationInFlight(keyPath, TOKEN, Date.parse("2026-03-01T12:00:00Z")),
  ).toThrow("fieldFromALaterBuild");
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

test("a re-invite's key file holds no previous secret and no history", async () => {
  const keyPath = path.join(dir, ".alcove.key");
  const keyFile = await keyFileFromInvitation(
    await encodeInvitation(inviteToken()),
    fileKeyStore(keyPath),
  );
  saveInvitedKeyFile(keyPath, keyFile);
  const written = loadKeyFile(keyPath);
  expect(written?.previousSharedSecret).toBeUndefined();
  expect(written?.rotationHistory).toBeUndefined();
});
