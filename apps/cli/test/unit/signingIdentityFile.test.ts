import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UsageError } from "@alcove/errors/errors";
import {
  SIGNING_CERTIFICATE_VERSION,
  SIGNING_IDENTITY_V2_VERSION,
  SIGNING_IDENTITY_VERSION,
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/signing/signingIdentity";
import { getLogger } from "@alcove/untrusted-text/logger";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { SigningIdentity } from "@alcove/signing/signingIdentity";
import * as signingIdentityFile from "@alcove/party-files/signingIdentityFile";
import {
  IdentityFormatVersionError,
  identityFormatAge,
  identityFormatNumber,
  loadSigningCertificate,
  loadSigningIdentity,
  readableBoundLabel,
  saveSigningIdentity,
} from "@alcove/party-files/signingIdentityFile";
import { nextStepBeneathFailure } from "../../src/util/exit";
import { pathAsShellWord } from "../platformPaths";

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
const READ_VERSIONS_TEXT = `${SIGNING_IDENTITY_VERSION} and ${SIGNING_IDENTITY_V2_VERSION}`;

function identityVersion(formatNumber: number): string {
  return `${IDENTITY_FAMILY}v${formatNumber}`;
}

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-sign-test-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

test("loadSigningIdentity resolves undefined when the file does not exist", async () => {
  await expect(
    loadSigningIdentity(path.join(dir, "missing.json")),
  ).resolves.toBeUndefined();
});

test("save then load round-trips and preserves the fingerprint", async () => {
  const idPath = path.join(dir, "signing-identity.json");
  const id = await generateSigningIdentity("Party A, Agency A");
  saveSigningIdentity(idPath, id);
  const before = await computeCertificateFingerprint(id.certificate);

  const loaded = await loadSigningIdentity(idPath);
  expect(loaded).toEqual({ ...id, version: SIGNING_IDENTITY_V2_VERSION });
  expect(await computeCertificateFingerprint(loaded!.certificate)).toBe(before);
});

test("a v1 file loads through its migration step and is not rewritten", async () => {
  const idPath = path.join(dir, "signing-identity.json");
  const id = await generateSigningIdentity("Party A", { format: "v1" });
  saveSigningIdentity(idPath, id);
  const written = fs.readFileSync(idPath, "utf8");

  expect(await loadSigningIdentity(idPath)).toEqual({
    ...id,
    version: SIGNING_IDENTITY_V2_VERSION,
  });
  expect(await loadSigningCertificate(idPath)).toEqual(id.certificate);
  expect(fs.readFileSync(idPath, "utf8")).toBe(written);
});

test.each([
  ["dual", undefined],
  ["ECDSA-only", { verifies: async () => true, signs: async () => false }],
] as const)(
  "a %s v2 identity loads and saves back as written",
  async (_case, mlDsa87) => {
    const idPath = path.join(dir, "signing-identity.json");
    const id = await generateSigningIdentity(
      "Party A",
      mlDsa87 === undefined ? { format: "v2" } : { format: "v2", mlDsa87 },
    );
    saveSigningIdentity(idPath, id);
    expect(await loadSigningIdentity(idPath)).toEqual(id);
    expect(await loadSigningCertificate(idPath)).toEqual(id.certificate);
  },
);

test("a v1 file holding a v2 certificate is refused by both loaders", async () => {
  const idPath = path.join(dir, "mixed.json");
  const id = await generateSigningIdentity("Party A", { format: "v2" });
  fs.writeFileSync(
    idPath,
    JSON.stringify({ ...id, version: SIGNING_IDENTITY_VERSION }),
    { mode: 0o600 },
  );
  for (const load of [loadSigningCertificate, loadSigningIdentity]) {
    const err = await load(idPath).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(err).toBeInstanceOf(UsageError);
    expect(err).not.toBeInstanceOf(IdentityFormatVersionError);
    expect((err as Error).message).toBe(
      `signing key file at ${idPath} is format version ${SIGNING_IDENTITY_VERSION}, ` +
        `and this version of Alcove could not move it to version ${SIGNING_IDENTITY_V2_VERSION}: ` +
        `its certificate is not an ${SIGNING_CERTIFICATE_VERSION} certificate. ` +
        `The file was not changed. Replace it with the command below, with NAME the identity your agreed terms ` +
        `name (linkage_terms.identity). The replacement is a new signing key with a new ` +
        `fingerprint, which every partner who pinned the old one refuses until they trust the ` +
        `new one on their side, from their refusal of it.`,
    );
    expect(nextStepBeneathFailure(err)).toBe(
      `  alcove signing fingerprint --identity-file=${pathAsShellWord(idPath)} --force --identity=NAME`,
    );
  }
});

test.skipIf(process.platform === "win32")(
  "saveSigningIdentity writes the file owner-read-only on Unix",
  async () => {
    const idPath = path.join(dir, "signing-identity.json");
    saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
    const mode = fs.statSync(idPath).mode & 0o777;
    expect(mode).toBe(0o600);
  },
);

test("saveSigningIdentity creates parent directories", async () => {
  const idPath = path.join(dir, "nested", "deeper", "signing-identity.json");
  saveSigningIdentity(idPath, await generateSigningIdentity("Party A"));
  expect(fs.existsSync(idPath)).toBe(true);
});

test("loadSigningIdentity does not echo file content on an invalid-JSON file", async () => {
  // The identity file holds the P-256 private key. A JSON parse failure must
  // report path-only: Node's JSON.parse echoes a snippet of the source start in
  // its message (here exactly the leading 10 chars), so a file that begins with
  // the key would otherwise leak it. The 10-char marker leads the file so the old
  // (content-echoing) path would expose it; the guard must not.
  const idPath = path.join(dir, "leaky.json");
  const MARKER = "LEAKME1234";
  fs.writeFileSync(idPath, `${MARKER} not json`, { mode: 0o600 });
  let caught: unknown;
  try {
    await loadSigningIdentity(idPath);
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(UsageError);
  expect((caught as Error).message).toContain(idPath);
  expect((caught as Error).message).toContain("could not be parsed as JSON");
  expect((caught as Error).message).not.toContain(MARKER);
});

test("loadSigningIdentity rejects with UsageError on a tampered (inconsistent) identity", async () => {
  const idPath = path.join(dir, "tampered.json");
  const id = await generateSigningIdentity("Party A");
  const other = await generateSigningIdentity("Party A");
  // swap in a private key that no longer matches the certificate's public key
  id.privateKey = other.privateKey;
  fs.writeFileSync(idPath, JSON.stringify(id), { mode: 0o600 });
  await expect(loadSigningIdentity(idPath)).rejects.toThrow(UsageError);
});

test("loadSigningCertificate resolves undefined when the file does not exist", async () => {
  await expect(
    loadSigningCertificate(path.join(dir, "missing.json")),
  ).resolves.toBeUndefined();
});

test("loadSigningCertificate returns the identity's certificate", async () => {
  const idPath = path.join(dir, "signing-identity.json");
  const id = await generateSigningIdentity("Party A, Agency A");
  saveSigningIdentity(idPath, id);
  const certificate = await loadSigningCertificate(idPath);
  expect(certificate).toEqual(id.certificate);
});

test("loadSigningCertificate does not import the private key beside it", async () => {
  // A caller that only needs whose certificate this is takes the public half,
  // so a private key the signing path refuses -- here not a key at all -- does
  // not stand between it and the certificate.
  const idPath = path.join(dir, "inconsistent.json");
  const id = await generateSigningIdentity("Party A");
  fs.writeFileSync(
    idPath,
    JSON.stringify({ ...id, privateKey: "not a key at all" }),
    { mode: 0o600 },
  );
  await expect(loadSigningIdentity(idPath)).rejects.toThrow(UsageError);
  expect(await loadSigningCertificate(idPath)).toEqual(id.certificate);
});

test("this build's identity format versions have format numbers", () => {
  // Without one, every other-version file would take the shape refusal.
  expect(identityFormatNumber(SIGNING_IDENTITY_V2_VERSION)).toBe(READ_NUMBER);
  expect(identityFormatNumber(SIGNING_IDENTITY_VERSION)).toBe(
    OLDEST_READ_NUMBER,
  );
  expect(Number.isInteger(READ_NUMBER)).toBe(true);
  expect(Number.isInteger(OLDEST_READ_NUMBER)).toBe(true);
});

test.each([
  [identityVersion(OLDEST_READ_NUMBER - 1), "older"],
  [identityVersion(READ_NUMBER + 1), "newer"],
  // Compared as numbers: as strings, v12 would sort before v3.
  [identityVersion(READ_NUMBER + 10), "newer"],
  [SIGNING_IDENTITY_VERSION, undefined],
  [SIGNING_IDENTITY_V2_VERSION, undefined],
  [`${SIGNING_IDENTITY_VERSION}-unrecognized`, undefined],
  [`${IDENTITY_FAMILY}v0${READ_NUMBER}`, undefined],
  [`${IDENTITY_FAMILY}v0-synthetic`, undefined],
  ["alcove-signing-cert/v1", undefined],
  [3, undefined],
])("identityFormatAge(%j) is %s", (version, age) => {
  expect(identityFormatAge(version)).toBe(age);
});

test.each([
  {
    age: "older",
    foundVersion: identityVersion(OLDEST_READ_NUMBER - 1),
    commandBelow: true,
    remedy:
      "Replace it with the command below, with NAME the identity your " +
      "agreed terms name (linkage_terms.identity). The replacement is a new signing key with a " +
      "new fingerprint, which every partner who pinned the old " +
      "one refuses until they trust the new one on their side, from their " +
      "refusal of it.",
  },
  {
    age: "newer",
    foundVersion: identityVersion(READ_NUMBER + 1),
    commandBelow: false,
    remedy: "Run the newer version of Alcove that wrote it.",
  },
])(
  "both loaders refuse an identity file whose format version is $age, by name",
  async ({ age, foundVersion, commandBelow, remedy }) => {
    // The certificate has its own version, but a document that is not a
    // signing identity of a recognized format is not mined for one here while
    // loadSigningIdentity refuses it, so the two refusals are pinned together.
    const idPath = path.join(dir, "other-version.json");
    const id = await generateSigningIdentity("Party A");
    fs.writeFileSync(idPath, JSON.stringify({ ...id, version: foundVersion }), {
      mode: 0o600,
    });
    const expected =
      `signing key file at ${idPath} was written by ${age === "newer" ? "a" : "an"} ` +
      `${age} version of Alcove: its format is ${foundVersion}, and this ` +
      `version reads ${READ_VERSIONS_TEXT}. ` +
      remedy;
    for (const load of [loadSigningCertificate, loadSigningIdentity]) {
      const err = await load(idPath).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(err).toBeInstanceOf(UsageError);
      expect(err).toBeInstanceOf(IdentityFormatVersionError);
      expect((err as IdentityFormatVersionError).foundVersion).toBe(
        foundVersion,
      );
      expect((err as IdentityFormatVersionError).age).toBe(age);
      expect((err as Error).message).toBe(expected);
      expect(sanitizeErrorForDisplay(err)).toBe(expected);
      expect(nextStepBeneathFailure(err)).toBe(
        commandBelow
          ? `  alcove signing fingerprint --identity-file=${pathAsShellWord(idPath)} --force --identity=NAME`
          : undefined,
      );
    }
  },
);

// One path per character a shell would act on inside double quotes.
const SHELL_ACTIVE_PATHS = [
  ["a dollar sign", "$HOME/id$(touch pwned).json"],
  ["a backtick", "`touch pwned`/id.json"],
  ["a double quote", 'say "hi"/id.json'],
  ["a backslash", "back\\slash\\id.json"],
  ["a single quote", "it's/id.json"],
] as const;

test.skipIf(process.platform === "win32").each(SHELL_ACTIVE_PATHS)(
  "the replacement command for an older identity at a path with %s reaches a shell as the path",
  async (_case, relative) => {
    const idPath = path.join(dir, relative);
    fs.mkdirSync(path.dirname(idPath), { recursive: true });
    const id = await generateSigningIdentity("Party A");
    fs.writeFileSync(
      idPath,
      JSON.stringify({
        ...id,
        version: identityVersion(OLDEST_READ_NUMBER - 1),
      }),
      { mode: 0o600 },
    );
    const err = await loadSigningIdentity(idPath).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    const step = nextStepBeneathFailure(err);
    expect(step).toBe(
      `  alcove signing fingerprint --identity-file='${idPath.replaceAll("'", "'\\''")}' --force --identity=NAME`,
    );
    const line = (step ?? "").trim();
    const prefix = "alcove signing fingerprint ";
    expect(line.startsWith(prefix)).toBe(true);
    const args = execFileSync(
      "sh",
      ["-c", `printf '%s\\n' ${line.slice(prefix.length)}`],
      { encoding: "utf8", cwd: dir },
    );
    expect(args).toBe(`--identity-file=${idPath}\n--force\n--identity=NAME\n`);
    expect(fs.existsSync(path.join(dir, "pwned"))).toBe(false);
  },
);

test.each([
  ["a version outside the identity family", "alcove-signing-cert/v3"],
  [
    "an identity version with an overlong label",
    `alcove-signing-identity/${"v".repeat(33)}`,
  ],
  [
    "an identity version whose label is not a number",
    `${IDENTITY_FAMILY}v0-synthetic`,
  ],
  [
    "an identity version whose number has a leading zero",
    `${IDENTITY_FAMILY}v0${READ_NUMBER}`,
  ],
])(
  "%s keeps the shape refusal, naming the field and its rule",
  async (_case, version) => {
    const idPath = path.join(dir, "not-an-identity.json");
    const id = await generateSigningIdentity("Party A");
    fs.writeFileSync(idPath, JSON.stringify({ ...id, version }), {
      mode: 0o600,
    });
    const err = await loadSigningIdentity(idPath).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(err).toBeInstanceOf(UsageError);
    expect(err).not.toBeInstanceOf(IdentityFormatVersionError);
    expect((err as Error).message).toBe(
      `signing key file at ${idPath} is malformed or unsupported: ` +
        `version: Invalid input: expected "${SIGNING_IDENTITY_V2_VERSION}"`,
    );
  },
);

test("a current-version file missing its fields is refused with one readable issue", async () => {
  const idPath = path.join(dir, "fields-missing.json");
  fs.writeFileSync(
    idPath,
    JSON.stringify({ version: SIGNING_IDENTITY_VERSION }),
    { mode: 0o600 },
  );
  const err = await loadSigningIdentity(idPath).then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(err).toBeInstanceOf(UsageError);
  expect(err).not.toBeInstanceOf(IdentityFormatVersionError);
  expect((err as Error).message).toBe(
    `signing key file at ${idPath} is malformed or unsupported: ` +
      "privateKey: Invalid input: expected object, received undefined",
  );
});

test("a document with no version field is not named as another version", async () => {
  const idPath = path.join(dir, "no-version.json");
  const id = await generateSigningIdentity("Party A");
  const { version: _dropped, ...unversioned } = id;
  fs.writeFileSync(idPath, JSON.stringify(unversioned), { mode: 0o600 });
  for (const load of [loadSigningCertificate, loadSigningIdentity]) {
    const err = await load(idPath).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(err).toBeInstanceOf(UsageError);
    expect(err).not.toBeInstanceOf(IdentityFormatVersionError);
    expect((err as Error).message).toContain("is malformed or unsupported");
  }
});

test("loadSigningCertificate rejects a certificate whose self-signature is broken", async () => {
  // The identity binding is still checked: an altered certificate no longer
  // ties the identity it names to the key that signs with it.
  const idPath = path.join(dir, "tampered-certificate.json");
  const id = await generateSigningIdentity("Party A");
  fs.writeFileSync(
    idPath,
    JSON.stringify({
      ...id,
      certificate: { ...id.certificate, identity: "Party Z" },
    }),
    { mode: 0o600 },
  );
  await expect(loadSigningCertificate(idPath)).rejects.toThrow(UsageError);
});

test.skipIf(process.platform === "win32").each([
  ["loadSigningIdentity", loadSigningIdentity],
  ["loadSigningCertificate", loadSigningCertificate],
] as const)(
  "%s warns about an over-permissive file it then refuses",
  async (_name, load) => {
    // The nudge belongs to the read, not to a parse that succeeded: a document
    // neither loader can make sense of was read off disk all the same, and the
    // private key is in it whether or not this format is recognized.
    const idPath = path.join(dir, "over-permissive.json");
    fs.writeFileSync(idPath, "{ not an identity", { mode: 0o644 });
    fs.chmodSync(idPath, 0o644);
    const warn = vi
      .spyOn(getLogger("file-utils"), "warn")
      .mockImplementation(() => {});
    try {
      await expect(load(idPath)).rejects.toThrow(UsageError);
      const warned = warn.mock.calls.map(([message]) => String(message));
      expect(
        warned.some(
          (message) =>
            message.includes(idPath) &&
            message.includes("restrict to 0600") &&
            message.includes("signing private key"),
        ),
      ).toBe(true);
    } finally {
      warn.mockRestore();
    }
  },
);

test.skipIf(process.platform === "win32")(
  "the refusal names a backslashed path as the operator typed it",
  async () => {
    // The path is the operator's own, so the display sink renders it as given
    // while the fragment beside it keeps the escape. Off Windows a backslash is
    // a legal filename character, so one file name stands in for the separator.
    const identityPath = path.join(dir, "C:\\alcove\\signing-identity.json");
    fs.writeFileSync(identityPath, '{"version":"nonsense\\u001b[2K"}');

    const err = await loadSigningIdentity(identityPath).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    const rendered = sanitizeErrorForDisplay(err);
    expect(rendered).toContain("C:\\alcove\\signing-identity.json");
    expect(rendered).not.toContain("\u001b");
  },
);

test.runIf(process.platform === "win32")(
  "the refusal names a Windows path as the operator typed it",
  async () => {
    // The separators here are real ones, which the escape would double on their
    // way to the operator.
    const identityPath = path.join(dir, "alcove", "signing-identity.json");
    fs.mkdirSync(path.dirname(identityPath), { recursive: true });
    fs.writeFileSync(identityPath, '{"version":"nonsense\\u001b[2K"}');

    const err = await loadSigningIdentity(identityPath).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    const rendered = sanitizeErrorForDisplay(err);
    expect(identityPath).toContain("\\");
    expect(rendered).toContain(identityPath);
    expect(rendered).not.toContain(identityPath.replaceAll("\\", "\\\\"));
    expect(rendered).not.toContain("\u001b");
  },
);

test("the module resolves no identity path of its own", () => {
  // This module reads and writes only the path it is handed. Where the
  // identity is when no path was named is decided in one place,
  // @alcove/cli-contract/signing-identity-location, so a second rule here
  // could not drift from it.
  const exported = Object.keys(signingIdentityFile);
  expect(exported).toEqual(
    expect.arrayContaining([
      "loadSigningCertificate",
      "loadSigningIdentity",
      "saveSigningIdentity",
    ]),
  );
  expect(
    exported.filter((name) => /default|dir|path/i.test(name)),
  ).toHaveLength(0);
});

test("a read refusal names the setting and the path as written beside the path tried", async () => {
  fs.mkdirSync(path.join(dir, "sub"));
  fs.mkdirSync(path.join(dir, "id.json"));
  const identityPath = `${dir}${path.sep}sub/../id.json`;
  for (const load of [loadSigningIdentity, loadSigningCertificate])
    await expect(load(identityPath, "sub/../id.json")).rejects.toThrow(
      `signing.identity_file 'sub/../id.json': signing key file at ${identityPath} could not be read (illegal operation on a directory, EISDIR)`,
    );
  await expect(loadSigningIdentity(identityPath)).rejects.toThrow(
    /^signing key file at /,
  );
});

test.each([
  {
    refusal: "a malformed file",
    document: async () => JSON.stringify({ version: SIGNING_IDENTITY_VERSION }),
    says: "is malformed or unsupported",
  },
  {
    refusal: "a file that is not JSON",
    document: () => Promise.resolve("{ not json"),
    says: "",
  },
  {
    refusal: "a file of another format version",
    document: async () =>
      JSON.stringify({
        ...(await generateSigningIdentity("Party A")),
        version: identityVersion(READ_NUMBER + 1),
      }),
    says: "was written by a newer version of Alcove",
  },
])(
  "the refusal of $refusal names the setting and the path as written beside the path tried",
  async ({ document, says }) => {
    fs.mkdirSync(path.join(dir, "sub"));
    const identityPath = `${dir}${path.sep}sub/../id.json`;
    fs.writeFileSync(path.join(dir, "id.json"), await document(), {
      mode: 0o600,
    });
    for (const load of [loadSigningIdentity, loadSigningCertificate]) {
      const err = await load(identityPath, "sub/../id.json").then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(err).toBeInstanceOf(UsageError);
      expect((err as Error).message).toMatch(
        /^signing\.identity_file 'sub\/\.\.\/id\.json': signing key file at /,
      );
      expect((err as Error).message).toContain(`${identityPath} ${says}`);
    }
  },
);

// Every identity file format Alcove has written keeps the bound name at
// `certificate.identity`: the two this version reads, and the development
// formats before the 0.9.0-beta.1 reset, whose version strings stand in here
// on a document of the current shape.
test.each([
  { format: "v1", version: SIGNING_IDENTITY_VERSION, dual: false },
  { format: "v2", version: SIGNING_IDENTITY_V2_VERSION, dual: false },
  { format: "v2", version: SIGNING_IDENTITY_V2_VERSION, dual: true },
  {
    format: "v1",
    version: "psilink-signing-identity/v2",
    certificateVersion: "psilink-signing-cert/v2",
    dual: false,
  },
  {
    format: "v1",
    version: "alcove-signing-identity/v3",
    certificateVersion: "alcove-signing-cert/v3",
    dual: false,
  },
] as const)(
  "readableBoundLabel reads the name a $version identity file is bound to (dual: $dual)",
  async ({ format, version, dual, ...rest }) => {
    const label = "Party A, Agency A";
    const mlDsa87 = { verifies: async () => true, signs: async () => dual };
    const id: SigningIdentity =
      format === "v2"
        ? await generateSigningIdentity(label, { format, mlDsa87 })
        : await generateSigningIdentity(label);
    const certificateVersion =
      "certificateVersion" in rest ? rest.certificateVersion : undefined;
    const idPath = path.join(dir, "id.json");
    fs.writeFileSync(
      idPath,
      JSON.stringify({
        ...id,
        version,
        certificate: {
          ...id.certificate,
          ...(certificateVersion !== undefined && {
            version: certificateVersion,
          }),
        },
      }),
      { mode: 0o600 },
    );
    expect(readableBoundLabel(idPath)).toBe("Party A, Agency A");
  },
);

test.each([
  { name: "no file", content: undefined },
  { name: "a file that is not JSON", content: "{ not json" },
  { name: "a document that is not an object", content: "[]" },
  { name: "no certificate", content: '{"version":"x"}' },
  { name: "a certificate with no name", content: '{"certificate":{}}' },
  {
    name: "a name that is not text",
    content: '{"certificate":{"identity":7}}',
  },
  { name: "an empty name", content: '{"certificate":{"identity":""}}' },
  {
    name: "a name linkage terms cannot state",
    content: '{"certificate":{"identity":"Party\\u0007A"}}',
  },
])("readableBoundLabel reads no name from $name", ({ content }) => {
  const idPath = path.join(dir, "id.json");
  if (content !== undefined) fs.writeFileSync(idPath, content);
  expect(readableBoundLabel(idPath)).toBeUndefined();
});
