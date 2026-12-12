import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import logLibrary from "loglevel";
import type { Arguments } from "yargs";
import YAML from "yaml";
import {
  computeCertificateFingerprint,
  decodeInvitation,
  generateSigningIdentity,
  getDefaultLinkageTerms,
  getLogger,
  inferMetadata,
  OperatorConfigError,
  UsageError,
} from "@alcove/core";
import type { SigningConfig } from "@alcove/core";

import {
  clearedPartnerPinNotice,
  handler as inviteHandler,
  validateInvite,
} from "../../../src/commands/invite";
import { saveConfig } from "../../../src/config";
import { saveSigningIdentity } from "../../../src/signingIdentityFile";
import { captureProcessExit, runToExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";

const silentLog = getLogger("invite-signing-fingerprint-test");
silentLog.setLevel("silent");

const tmpDirs: string[] = [];
afterEach(() => {
  for (const dir of tmpDirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

function configWithSigning(signing: SigningConfig | undefined): {
  dir: string;
  configPath: string;
  keyPath: string;
} {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-signing-"));
  tmpDirs.push(dir);
  const configPath = path.join(dir, "alcove.yaml");
  saveConfig(configPath, {
    connection: { channel: "filedrop", path: "/mnt/share" },
    linkageTerms: getDefaultLinkageTerms(
      "Agency A",
      inferMetadata(["first_name", "last_name", "dob", "ssn"], []),
    ),
    ...(signing !== undefined ? { signing } : {}),
  });
  return { dir, configPath, keyPath: path.join(dir, ".alcove.key") };
}

async function inviteFrom(
  configPath: string,
  keyPath: string,
  log: ReturnType<typeof getLogger> = silentLog,
) {
  const ready = await validateInvite({
    resolved: { mode: "offline" },
    options: {
      configFile: configPath,
      keyFile: keyPath,
      identity: "Agency A",
      record: false,
      eventStream: false,
      logLevel: logLibrary.levels.SILENT,
      verbosity: 0,
    },
    acceptTimeout: 900,
    log,
  });
  return decodeInvitation(ready.invitation);
}

test("validateInvite: a certificate-mode config states its identity's fingerprint for the acceptor to pin", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-id-"));
  tmpDirs.push(dir);
  const identityFile = path.join(dir, "signing.json");
  const identity = await generateSigningIdentity("Agency A");
  saveSigningIdentity(identityFile, identity);
  const { configPath, keyPath } = configWithSigning({
    mode: "certificate",
    identityFile,
  });
  const token = await inviteFrom(configPath, keyPath);
  expect(token.inviterSigningFingerprint).toBe(
    await computeCertificateFingerprint(identity.certificate),
  );
  expect(token.version).toBe("3");
});

test("validateInvite: a config naming no signing identity states no fingerprint and is not refused", async () => {
  for (const signing of [
    undefined,
    { mode: "none" },
    { mode: "certificate" },
  ] satisfies Array<SigningConfig | undefined>) {
    const { configPath, keyPath } = configWithSigning(signing);
    const token = await inviteFrom(configPath, keyPath);
    expect(token.inviterSigningFingerprint).toBeUndefined();
    expect(token.version).toBe("1");
  }
});

test("validateInvite: a named signing identity file that does not exist yet mints a token without the fingerprint and says so", async () => {
  const missing = "/nonexistent/alcove-signing.json";
  const { configPath, keyPath } = configWithSigning({
    mode: "certificate",
    identityFile: missing,
  });
  const log = getLogger("invite-signing-missing-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  const token = await inviteFrom(configPath, keyPath, log);
  expect(token.inviterSigningFingerprint).toBeUndefined();
  expect(token.version).toBe("1");
  const notices = infoSpy.mock.calls
    .map(([message]) => String(message))
    .filter((message) => message.includes("no signing identity was found"));
  expect(notices).toEqual([
    `no signing identity was found at ${missing}, the path ` +
      "signing.identity_file names, so the invitation carries no signing " +
      "fingerprint and your partner's first exchange pins your certificate " +
      "instead.",
  ]);
});

test("validateInvite: a signing identity file that is malformed is refused before the mint", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-id-"));
  tmpDirs.push(dir);
  const identityFile = path.join(dir, "signing.json");
  fs.writeFileSync(identityFile, "not an identity", { mode: 0o600 });
  const { configPath, keyPath } = configWithSigning({
    mode: "certificate",
    identityFile,
  });
  let thrown: unknown;
  try {
    await inviteFrom(configPath, keyPath);
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(UsageError);
  expect(fs.existsSync(keyPath)).toBe(false);
});

test("validateInvite: a signing identity bound to another name than the terms' is refused before the mint", async () => {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-id-"));
  tmpDirs.push(dir);
  const identityFile = path.join(dir, "signing.json");
  saveSigningIdentity(identityFile, await generateSigningIdentity("Agency Z"));
  const { configPath, keyPath } = configWithSigning({
    mode: "certificate",
    identityFile,
  });
  await expect(inviteFrom(configPath, keyPath)).rejects.toBeInstanceOf(
    OperatorConfigError,
  );
  expect(fs.existsSync(keyPath)).toBe(false);
});

// --- the partner pin an offline invite clears ---------------------------------

const PARTNER_FP = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";

test("validateInvite: a config pinning a partner marks the pin for clearing, and one pinning none does not", async () => {
  for (const [signing, clears] of [
    [{ mode: "certificate", partnerFingerprint: PARTNER_FP }, true],
    [{ mode: "certificate" }, undefined],
    [undefined, undefined],
  ] satisfies Array<[SigningConfig | undefined, true | undefined]>) {
    const { configPath, keyPath } = configWithSigning(signing);
    const before = fs.readFileSync(configPath, "utf8");
    const ready = await validateInvite({
      resolved: { mode: "offline" },
      options: {
        configFile: configPath,
        keyFile: keyPath,
        identity: "Agency A",
        record: false,
        eventStream: false,
        logLevel: logLibrary.levels.SILENT,
        verbosity: 0,
      },
      acceptTimeout: 900,
      log: silentLog,
    });
    if (ready.mode !== "offlineFromConfig")
      throw new Error("expected an invite from the config");
    expect(ready.clearsPartnerPin).toBe(clears);
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
  }
});

/** Run the offline invite handler on `configPath` at warn level and return the
 *  config's text afterwards with what the run wrote to stderr. */
async function inviteHandlerFrom(
  configPath: string,
  keyPath: string,
): Promise<{ raw: string; stderr: string; invitation: string }> {
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const exit = captureProcessExit();
  const stdio = captureStdio();
  try {
    await inviteHandler({
      _: [],
      $0: "alcove",
      identity: "Agency A",
      args: [],
      "config-file": configPath,
      "key-file": keyPath,
      "log-level": "warn",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
    expect(fs.existsSync(keyPath)).toBe(true);
    return {
      raw: fs.readFileSync(configPath, "utf8"),
      stderr: stdio.stderrWrites.join(""),
      invitation: String(logSpy.mock.calls[0]?.[0]),
    };
  } finally {
    stdio.restore();
    logSpy.mockRestore();
    exit.mockRestore();
  }
}

test("handler: an offline invite from a config pinning a partner clears the pin, keeps it, and says which", async () => {
  const { configPath, keyPath } = configWithSigning({
    mode: "certificate",
    partnerFingerprint: PARTNER_FP,
  });
  const { raw, stderr, invitation } = await inviteHandlerFrom(
    configPath,
    keyPath,
  );
  await expect(decodeInvitation(invitation)).resolves.toBeDefined();
  const signing = (YAML.parse(raw) as { signing: Record<string, unknown> })
    .signing;
  expect(signing).toEqual({
    mode: "certificate",
    partner_fingerprint_before_invite: PARTNER_FP,
  });
  expect(stderr).toContain(clearedPartnerPinNotice(PARTNER_FP, configPath));
  expect(stderr.split(PARTNER_FP).length - 1).toBe(2);
});

test("handler: an offline invite from a config pinning no partner leaves it byte for byte and prints no clear line", async () => {
  for (const signing of [{ mode: "certificate" }, undefined] satisfies Array<
    SigningConfig | undefined
  >) {
    const { configPath, keyPath } = configWithSigning(signing);
    const before = fs.readFileSync(configPath, "utf8");
    const { raw, stderr } = await inviteHandlerFrom(configPath, keyPath);
    expect(raw).toBe(before);
    expect(stderr).not.toContain("cleared your partner's signing fingerprint");
  }
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "handler: a key file write that fails leaves the config pinning the partner byte for byte and prints no clear line",
  async () => {
    const { dir, configPath } = configWithSigning({
      mode: "certificate",
      partnerFingerprint: PARTNER_FP,
    });
    const readOnlyDir = path.join(dir, "read-only");
    fs.mkdirSync(readOnlyDir);
    const keyPath = path.join(readOnlyDir, ".alcove.key");
    const before = fs.readFileSync(configPath, "utf8");
    fs.chmodSync(readOnlyDir, 0o500);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = captureProcessExit();
    const stdio = captureStdio();
    try {
      await runToExit(() =>
        inviteHandler({
          _: [],
          $0: "alcove",
          identity: "Agency A",
          args: [],
          "config-file": configPath,
          "key-file": keyPath,
          "log-level": "warn",
          record: false,
        } as unknown as Arguments),
      );
      expect(exit).toHaveBeenCalledOnce();
      expect(fs.existsSync(keyPath)).toBe(false);
      expect(fs.readFileSync(configPath, "utf8")).toBe(before);
      expect(logSpy).not.toHaveBeenCalled();
      expect(stdio.stderrWrites.join("")).not.toContain(
        "cleared your partner's signing fingerprint",
      );
    } finally {
      fs.chmodSync(readOnlyDir, 0o700);
      stdio.restore();
      logSpy.mockRestore();
      exit.mockRestore();
    }
  },
);

test("clearedPartnerPinNotice: names the cleared pin, the file, the next run's report, and the way back", () => {
  expect(clearedPartnerPinNotice(PARTNER_FP, "/srv/alcove.yaml")).toBe(
    `cleared your partner's signing fingerprint ${PARTNER_FP} from ` +
      "signing.partner_fingerprint in /srv/alcove.yaml: a new invitation " +
      "replaces it, so the next signed exchange pins the certificate your " +
      "partner presents and says whether its fingerprint differs. If your " +
      "partner's signing identity has not changed, set " +
      `signing.partner_fingerprint back to ${PARTNER_FP} to hold them to it.`,
  );
});
