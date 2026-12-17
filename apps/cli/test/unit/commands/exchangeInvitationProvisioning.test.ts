import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import YAML from "yaml";

import {
  computeCertificateFingerprint,
  encodeInvitation,
  generateSigningIdentity,
} from "@alcove/core";
import type { InvitationToken, LinkageTerms } from "@alcove/core";

import { handler } from "../../../src/commands/exchange";
import { persistTermsUpdate } from "../../../src/config";
import { runProtocol } from "../../../src/protocol";
import { saveSigningIdentity } from "../../../src/signingIdentityFile";
import { captureProcessExit } from "../../exitCapture";

import type { Arguments } from "yargs";

// What `exchange --invitation` checks against its configuration on the run
// that writes the key: the invitation's terms, and on the accepting side the
// partner's signing fingerprint it states. Driven through the command, with
// only the exchange itself mocked, so a refusal is shown to come before it.

const logged = vi.hoisted(() => ({
  infos: [] as string[],
  warns: [] as string[],
  errors: [] as string[],
}));

vi.mock("@alcove/core", async (importActual) => {
  const actual = await importActual<typeof import("@alcove/core")>();
  return {
    ...actual,
    getLogger: (_name: string) => ({
      getLevel: () => actual.getLogger("invitation-provisioning").getLevel(),
      info: (msg: string, ...args: unknown[]) =>
        logged.infos.push([msg, ...args.map(String)].join(" ")),
      debug: () => {},
      trace: () => {},
      warn: (msg: string, ...args: unknown[]) =>
        logged.warns.push([msg, ...args.map(String)].join(" ")),
      error: (msg: string, ...args: unknown[]) =>
        logged.errors.push([msg, ...args.map(String)].join(" ")),
    }),
  };
});

vi.mock("../../../src/protocol", () => ({ runProtocol: vi.fn() }));

// Run after the pin write, so a test can make the key store refuse the key
// that follows it.
const afterPinWrite = vi.hoisted(() => ({
  run: undefined as (() => void) | undefined,
}));

vi.mock("../../../src/config", async (importActual) => {
  const actual = await importActual<typeof import("../../../src/config")>();
  return {
    ...actual,
    persistAcceptedPartnerFingerprint: (
      ...args: Parameters<typeof actual.persistAcceptedPartnerFingerprint>
    ) => {
      const refresh = actual.persistAcceptedPartnerFingerprint(...args);
      afterPinWrite.run?.();
      return refresh;
    },
  };
});

const INVITE_SECRET = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAg";
// Two partner fingerprints: 43 unpadded base64url characters each.
const STATED_FINGERPRINT = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";
const OTHER_FINGERPRINT = "qQ1Xf2LdS1kq3a2PgqYV0tVq3m0n4sA8yJmP1c7hY0E";

// The inviter receives the result and the acceptor does not, so the two
// readings of the terms differ by side.
const INVITER_TERMS = {
  version: "1.0.0",
  identity: "Inviter Org",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: false },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
} as LinkageTerms;

const ACCEPTOR_TERMS = {
  ...INVITER_TERMS,
  identity: "Test Party",
  output: { expectsOutput: false, shareWithPartner: true },
} as LinkageTerms;

let dir: string;
let configDir: string;
let configFile: string;
let keyFile: string;
let identityFile: string;
let input: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-invitation-terms-"));
  configDir = path.join(dir, "config");
  fs.mkdirSync(configDir);
  configFile = path.join(configDir, "alcove.yaml");
  keyFile = path.join(dir, ".alcove.key");
  identityFile = path.join(dir, "signing-identity.json");
  input = path.join(dir, "in.csv");
  fs.writeFileSync(input, "ssn\n123456789\n");
  logged.infos.length = 0;
  logged.warns.length = 0;
  logged.errors.length = 0;
  afterPinWrite.run = undefined;
  vi.mocked(runProtocol).mockReset();
  vi.mocked(runProtocol).mockResolvedValue({ outcome: "completed" });
});

afterEach(() => {
  fs.chmodSync(configDir, 0o755);
  fs.rmSync(dir, { recursive: true, force: true });
});

const WEBRTC_CONNECTION = (role: "inviter" | "acceptor") => ({
  channel: "webrtc",
  server: { host: "broker.example" },
  role,
});

/** Write a configuration with `terms`, signing under `signingMode` (a
 * certificate mode with an identity labelled with its identity), and return
 * the fingerprint of an identity so labelled. */
async function seedSignedConfig(
  terms: LinkageTerms,
  partnerFingerprint?: string,
  connection: Record<string, unknown> = {
    channel: "filedrop",
    path: path.join(dir, "drop"),
  },
  signingMode: "certificate" | "none" = "certificate",
): Promise<string> {
  const identity = await generateSigningIdentity(terms.identity!);
  saveSigningIdentity(identityFile, identity);
  fs.writeFileSync(
    configFile,
    YAML.stringify({
      connection,
      linkage_terms: {
        version: terms.version,
        identity: terms.identity,
        date: terms.date,
        algorithm: terms.algorithm,
        output: {
          expects_output: terms.output.expectsOutput,
          share_with_partner: terms.output.shareWithPartner,
        },
        deduplicate: terms.deduplicate,
        linkage_fields: terms.linkageFields,
        linkage_keys: terms.linkageKeys,
      },
      signing: {
        mode: signingMode,
        ...(signingMode === "certificate" && { identity_file: identityFile }),
        ...(partnerFingerprint !== undefined && {
          partner_fingerprint: partnerFingerprint,
        }),
      },
    }),
  );
  return computeCertificateFingerprint(identity.certificate);
}

async function invitationFor(
  terms: LinkageTerms,
  inviterSigningFingerprint?: string,
): Promise<string> {
  const token: InvitationToken = {
    version: inviterSigningFingerprint !== undefined ? "3" : "1",
    linkageTerms: terms,
    sharedSecret: INVITE_SECRET,
    ...(inviterSigningFingerprint !== undefined && {
      inviterSigningFingerprint,
    }),
  };
  return encodeInvitation(token);
}

function argvWith(invitation: string): Arguments {
  return {
    _: [],
    $0: "alcove",
    input,
    "config-file": configFile,
    "key-file": keyFile,
    "log-level": "silent",
    invitation,
  } as unknown as Arguments;
}

/** A later run, from the key an earlier `--invitation` run stored. */
function storedKeyArgv(): Arguments {
  const { invitation: _invitation, ...argv } = argvWith("") as Arguments & {
    invitation?: string;
  };
  return argv as Arguments;
}

function pinOnFile(): unknown {
  return (
    YAML.parse(fs.readFileSync(configFile, "utf8")) as {
      signing: { partner_fingerprint?: string };
    }
  ).signing.partner_fingerprint;
}

function pinMarkOnFile(): unknown {
  return (
    YAML.parse(fs.readFileSync(configFile, "utf8")) as {
      signing: { partner_fingerprint_confirmed?: boolean };
    }
  ).signing.partner_fingerprint_confirmed;
}

/** Run the handler, expecting it to exit 64 before the exchange, and return
 * what it reported. */
async function refusedRun(argv: Arguments): Promise<string> {
  const exitSpy = captureProcessExit();
  try {
    await expect(handler(argv)).rejects.toThrow("exit:64");
  } finally {
    exitSpy.mockRestore();
  }
  expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  expect(fs.existsSync(keyFile)).toBe(false);
  return logged.errors.join("\n");
}

test("the accepting side records the fingerprint its invitation states and holds the run to it", async () => {
  await seedSignedConfig(ACCEPTOR_TERMS);
  await handler(
    argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT)),
  );
  expect(vi.mocked(runProtocol)).toHaveBeenCalledOnce();
  expect(vi.mocked(runProtocol).mock.calls[0]![0].signing).toMatchObject({
    partnerFingerprint: STATED_FINGERPRINT,
    partnerFingerprintConfirmed: false,
    acceptingSide: true,
  });
  expect(pinOnFile()).toBe(STATED_FINGERPRINT);
  expect(pinMarkOnFile()).toBe(false);
  expect(fs.existsSync(keyFile)).toBe(true);
  expect(logged.infos.join("\n")).toContain(
    `pinned your partner's signing fingerprint ${STATED_FINGERPRINT}, from ` +
      "the invitation, as signing.partner_fingerprint in",
  );
});

test("the accepting side runs from a pin on file that equals the invitation's, writing no pin", async () => {
  await seedSignedConfig(ACCEPTOR_TERMS, STATED_FINGERPRINT);
  const before = fs.readFileSync(configFile, "utf8");
  await handler(
    argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT)),
  );
  expect(vi.mocked(runProtocol).mock.calls[0]![0].signing).toMatchObject({
    partnerFingerprint: STATED_FINGERPRINT,
    partnerFingerprintConfirmed: true,
    acceptingSide: true,
  });
  expect(fs.readFileSync(configFile, "utf8")).toBe(before);
  expect(logged.infos.join("\n")).not.toContain("pinned your partner's");
});

test("a different pin on file is refused naming both, and nothing is written", async () => {
  await seedSignedConfig(ACCEPTOR_TERMS, OTHER_FINGERPRINT);
  const before = fs.readFileSync(configFile, "utf8");
  const reported = await refusedRun(
    argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT)),
  );
  expect(reported).toContain(
    `pins your partner's signing fingerprint ${OTHER_FINGERPRINT}, and this ` +
      `invitation states ${STATED_FINGERPRINT}, so the run stopped before ` +
      "connecting and wrote nothing.",
  );
  expect(reported).toContain(
    `'alcove config set --partner-fingerprint=${STATED_FINGERPRINT}'`,
  );
  expect(fs.readFileSync(configFile, "utf8")).toBe(before);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a configuration that cannot be written is refused stating the invitation's fingerprint and the command that sets it (skipped where a directory cannot be made read-only for its owner)",
  async () => {
    await seedSignedConfig(ACCEPTOR_TERMS);
    fs.chmodSync(configDir, 0o555);
    const reported = await refusedRun(
      argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT)),
    );
    expect(reported).toContain(
      "so this run records the one your partner's invitation states into",
    );
    expect(reported).toContain("The run stopped before connecting.");
    expect(reported).toContain(
      `Your partner's invitation states their fingerprint, ${STATED_FINGERPRINT}. ` +
        `'alcove config set --partner-fingerprint=${STATED_FINGERPRINT}' ` +
        "sets it in a writable copy of that file, named with --config-file.",
    );
  },
);

test("the inviting side, whose own fingerprint the invitation states, pins nothing", async () => {
  const own = await seedSignedConfig(INVITER_TERMS);
  await handler(argvWith(await invitationFor(INVITER_TERMS, own)));
  expect(vi.mocked(runProtocol)).toHaveBeenCalledOnce();
  expect(
    vi.mocked(runProtocol).mock.calls[0]![0].signing?.partnerFingerprint,
  ).toBeUndefined();
  expect(vi.mocked(runProtocol).mock.calls[0]![0].signing?.acceptingSide).toBe(
    false,
  );
  expect(pinOnFile()).toBeUndefined();
  expect(logged.infos.join("\n")).not.toContain("pinned your partner's");
});

test("the inviting side keeps the trust step whatever its configuration marks the pin", async () => {
  const own = await seedSignedConfig(INVITER_TERMS, OTHER_FINGERPRINT);
  const doc = YAML.parse(fs.readFileSync(configFile, "utf8")) as {
    signing: Record<string, unknown>;
  };
  doc.signing.partner_fingerprint_confirmed = false;
  fs.writeFileSync(configFile, YAML.stringify(doc));
  await handler(argvWith(await invitationFor(INVITER_TERMS, own)));
  expect(vi.mocked(runProtocol).mock.calls[0]![0].signing).toMatchObject({
    partnerFingerprint: OTHER_FINGERPRINT,
    partnerFingerprintConfirmed: false,
    acceptingSide: false,
  });
});

// A later run is placed by the file alone. The decision the pair below feeds
// -- an unconfirmed pin on the accepting side withholds the trust step, any
// other keeps it -- is pinned in packages/core/test/records/partnerPinConfirmation.test.ts.

test("the accepting side's later runs, from the stored key, hold the unconfirmed pin on the accepting side", async () => {
  await seedSignedConfig(ACCEPTOR_TERMS);
  await handler(
    argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT)),
  );
  expect(pinMarkOnFile()).toBe(false);
  await handler(storedKeyArgv());
  expect(vi.mocked(runProtocol)).toHaveBeenCalledTimes(2);
  expect(vi.mocked(runProtocol).mock.calls[1]![0].signing).toMatchObject({
    partnerFingerprint: STATED_FINGERPRINT,
    partnerFingerprintConfirmed: false,
    acceptingSide: true,
  });
});

test("the inviting side's configuration, after the write 'alcove apply' makes, reads as the inviting side and keeps the trust step", async () => {
  const own = await seedSignedConfig(INVITER_TERMS, OTHER_FINGERPRINT);
  await handler(argvWith(await invitationFor(INVITER_TERMS, own)));
  persistTermsUpdate(configFile, {
    linkageTerms: INVITER_TERMS,
    expectedPartnerDeduplicate: false,
  });
  const applied = YAML.parse(fs.readFileSync(configFile, "utf8")) as Record<
    string,
    unknown
  >;
  expect(applied["expected_partner_deduplicate"]).toBe(false);
  await handler(storedKeyArgv());
  expect(vi.mocked(runProtocol)).toHaveBeenCalledTimes(2);
  expect(vi.mocked(runProtocol).mock.calls[1]![0].signing).toMatchObject({
    partnerFingerprint: OTHER_FINGERPRINT,
    partnerFingerprintConfirmed: true,
    acceptingSide: false,
  });
  expect(pinMarkOnFile()).toBeUndefined();
});

test("terms the run would refuse are refused before connecting, and nothing is written", async () => {
  await seedSignedConfig(ACCEPTOR_TERMS);
  const reported = await refusedRun(
    argvWith(
      await invitationFor(
        { ...INVITER_TERMS, algorithm: "psi-c" } as LinkageTerms,
        STATED_FINGERPRINT,
      ),
    ),
  );
  expect(reported).toContain(
    "this invitation's terms differ from the configuration at",
  );
  expect(reported).toContain("algorithm mismatch");
  expect(pinOnFile()).toBeUndefined();
});

test("the accepting side compares the terms as accept does: its own terms read as the inviter's are refused", async () => {
  // A configuration holding the inviter's own terms takes an invitation of
  // them on the inviting side only, so on the accepting side the result
  // directions differ.
  await seedSignedConfig({ ...INVITER_TERMS, identity: "Test Party" });
  const reported = await refusedRun(
    argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT)),
  );
  expect(reported).toContain("output mismatch");
});

test.each([
  {
    role: "acceptor" as const,
    terms: { ...INVITER_TERMS, identity: "Test Party" },
    remedy: "Check with your partner that this invitation is the one",
  },
  {
    role: "inviter" as const,
    terms: ACCEPTOR_TERMS,
    remedy:
      "Make the invitation again from this configuration, or correct " +
      "linkage_terms in it.",
  },
])(
  "an invitation stating no fingerprint is compared from the side a webrtc connection.role of $role states",
  async ({ role, terms, remedy }) => {
    await seedSignedConfig(
      terms as LinkageTerms,
      undefined,
      WEBRTC_CONNECTION(role),
    );
    const reported = await refusedRun(
      argvWith(await invitationFor(INVITER_TERMS)),
    );
    expect(reported).toContain("output mismatch");
    expect(reported).toContain(remedy);
  },
);

test("the inviting side's terms refusal sends it to its own invitation and configuration, not to its partner", async () => {
  await seedSignedConfig(
    ACCEPTOR_TERMS,
    undefined,
    WEBRTC_CONNECTION("inviter"),
  );
  const reported = await refusedRun(
    argvWith(await invitationFor(INVITER_TERMS)),
  );
  expect(reported).toContain(
    "this invitation's terms differ from those in the configuration at",
  );
  expect(reported).not.toContain("Check with your partner");
  expect(reported).not.toContain("alcove accept");
});

test.each(["certificate", "none"] as const)(
  "a webrtc connection.role of inviter decides the side over an invitation stating another fingerprint, which it does not pin (signing.mode: %s)",
  async (signingMode) => {
    await seedSignedConfig(
      ACCEPTOR_TERMS,
      undefined,
      WEBRTC_CONNECTION("inviter"),
      signingMode,
    );
    const reported = await refusedRun(
      argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT)),
    );
    expect(reported).toContain("output mismatch");
    expect(pinOnFile()).toBeUndefined();

    vi.mocked(runProtocol).mockClear();
    await seedSignedConfig(
      INVITER_TERMS,
      undefined,
      WEBRTC_CONNECTION("inviter"),
      signingMode,
    );
    await handler(
      argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT)),
    );
    expect(vi.mocked(runProtocol)).toHaveBeenCalledOnce();
    expect(
      vi.mocked(runProtocol).mock.calls[0]![0].signing?.partnerFingerprint,
    ).toBeUndefined();
    expect(pinOnFile()).toBeUndefined();
    expect(logged.infos.join("\n")).not.toContain("pinned your partner's");
  },
);

test("a webrtc connection.role of acceptor does not pin an invitation stating the party's own fingerprint", async () => {
  const own = await seedSignedConfig(
    ACCEPTOR_TERMS,
    undefined,
    WEBRTC_CONNECTION("acceptor"),
  );
  await handler(argvWith(await invitationFor(INVITER_TERMS, own)));
  expect(vi.mocked(runProtocol)).toHaveBeenCalledOnce();
  expect(
    vi.mocked(runProtocol).mock.calls[0]![0].signing?.partnerFingerprint,
  ).toBeUndefined();
  expect(pinOnFile()).toBeUndefined();
  expect(logged.infos.join("\n")).not.toContain("pinned your partner's");
});

test("a key store refusing the key after the pin is written says the pin was recorded and no key was written", async () => {
  await seedSignedConfig(ACCEPTOR_TERMS);
  afterPinWrite.run = () => fs.writeFileSync(keyFile, "{}");
  const exitSpy = captureProcessExit();
  try {
    await expect(
      handler(argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT))),
    ).rejects.toThrow("exit:64");
  } finally {
    exitSpy.mockRestore();
  }
  expect(vi.mocked(runProtocol)).not.toHaveBeenCalled();
  expect(pinOnFile()).toBe(STATED_FINGERPRINT);
  const reported = logged.errors.join("\n");
  expect(reported).toContain(
    "--invitation recorded your partner's signing fingerprint in the " +
      "configuration at",
  );
  expect(reported).toContain("and wrote no key: the key file at");
  expect(reported).toContain(
    "holds a key saved after this run found it empty.",
  );
  expect(reported).not.toContain("wrote nothing");
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "a configuration that cannot be written under another signing mode records no pin and says how to record it (skipped where a directory cannot be made read-only for its owner)",
  async () => {
    await seedSignedConfig(ACCEPTOR_TERMS, undefined, undefined, "none");
    fs.chmodSync(configDir, 0o555);
    await handler(
      argvWith(await invitationFor(INVITER_TERMS, STATED_FINGERPRINT)),
    );
    expect(vi.mocked(runProtocol)).toHaveBeenCalledOnce();
    expect(pinOnFile()).toBeUndefined();
    expect(logged.warns.join("\n")).toContain(
      `your partner's signing fingerprint ${STATED_FINGERPRINT}, from the ` +
        "invitation, was not recorded because the configuration at",
    );
    expect(logged.warns.join("\n")).toContain(
      `cannot be written. 'alcove config set --partner-fingerprint=${STATED_FINGERPRINT}' ` +
        "records it in a writable copy of that file, named with --config-file.",
    );
  },
);

test("an invitation stating no fingerprint is taken on either side of a configuration that states none, and terms neither side takes are refused", async () => {
  await seedSignedConfig(ACCEPTOR_TERMS);
  await handler(argvWith(await invitationFor(INVITER_TERMS)));
  expect(vi.mocked(runProtocol)).toHaveBeenCalledOnce();
  expect(pinOnFile()).toBeUndefined();

  fs.rmSync(keyFile);
  vi.mocked(runProtocol).mockClear();
  await seedSignedConfig({ ...INVITER_TERMS, identity: "Test Party" });
  await handler(argvWith(await invitationFor(INVITER_TERMS)));
  expect(vi.mocked(runProtocol)).toHaveBeenCalledOnce();

  fs.rmSync(keyFile);
  vi.mocked(runProtocol).mockClear();
  const reported = await refusedRun(
    argvWith(
      await invitationFor({
        ...INVITER_TERMS,
        linkageFields: [{ name: "dob", type: "date_of_birth" }],
        linkageKeys: [{ name: "DOB", elements: [{ field: "dob" }] }],
      } as LinkageTerms),
    ),
  );
  expect(reported).toContain("linkage fields do not match");
});
