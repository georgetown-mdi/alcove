import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import logLibrary from "loglevel";
import type { Arguments } from "yargs";
import { decodeInvitation } from "@alcove/core/config/invitation";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { OperatorConfigError, UsageError } from "@alcove/errors/errors";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import { getLogger } from "@alcove/untrusted-text/logger";
import type { SigningConfig } from "@alcove/core/config/signing";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import {
  handler as inviteHandler,
  validateInvite,
} from "../../../src/commands/invite";
import { mintedInvitation } from "../../mintedInvitation";
import { saveConfig } from "../../../src/config";
import { nextStepBeneathFailure } from "../../../src/util/exit";
import { captureProcessExit } from "../../exitCapture";
import { captureStdio } from "../../loggingTestSupport";
import { pathAsShellWord, platformAbsolutePath } from "../../platformPaths";
import {
  expectNoSigningFolder,
  withConfigHome,
} from "../../signingEnvironment";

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
  return decodeInvitation((await mintedInvitation(ready)).invitation);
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

test("validateInvite: a config that does not sign states no fingerprint and is not refused", async () => {
  for (const signing of [undefined, { mode: "none" }] satisfies Array<
    SigningConfig | undefined
  >) {
    const { configPath, keyPath } = configWithSigning(signing);
    const token = await inviteFrom(configPath, keyPath);
    expect(token.inviterSigningFingerprint).toBeUndefined();
    expect(token.version).toBe("1");
  }
});

test("validateInvite: certificate mode naming no identity file states the fingerprint of the one in the signing folder", async () => {
  const configHome = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-xdg-"));
  tmpDirs.push(configHome);
  const folder = path.join(configHome, "alcove");
  fs.mkdirSync(folder, { mode: 0o700 });
  const identityPath = path.join(folder, "alcove-signing-identity.json");
  const identity = await generateSigningIdentity("Agency A");
  saveSigningIdentity(identityPath, identity);
  const { configPath, keyPath } = configWithSigning({ mode: "certificate" });
  const before = fs.readFileSync(configPath, "utf8");
  const log = getLogger("invite-signing-default-test");
  log.setLevel("silent");
  const infoSpy = vi.spyOn(log, "info");
  const token = await withConfigHome(configHome, () =>
    inviteFrom(configPath, keyPath, log),
  );
  expect(token.inviterSigningFingerprint).toBe(
    await computeCertificateFingerprint(identity.certificate),
  );
  expect(infoSpy.mock.calls.map(([message]) => String(message))).toContain(
    `signing with ${identityPath} (in your signing folder)`,
  );
  // The default-resolved path is never written into the configuration.
  expect(fs.readFileSync(configPath, "utf8")).toBe(before);
});

test("validateInvite: certificate mode with no identity at the default location is refused before the mint, naming the command that makes one", async () => {
  const configHome = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-xdg-"));
  tmpDirs.push(configHome);
  const { configPath, keyPath } = configWithSigning({ mode: "certificate" });
  const thrown = await withConfigHome(configHome, () =>
    inviteFrom(configPath, keyPath),
  ).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(thrown).toBeInstanceOf(UsageError);
  expect((thrown as Error).message).toContain(
    "no signing key was found at " +
      path.join(configHome, "alcove", "alcove-signing-identity.json") +
      ", in your signing folder.",
  );
  expect(nextStepBeneathFailure(thrown)).toBe(
    `  alcove signing fingerprint --config-file=${pathAsShellWord(configPath)}`,
  );
  expect(fs.existsSync(keyPath)).toBe(false);
  expectNoSigningFolder(configHome);
});

test("validateInvite: a named signing identity file that does not exist is refused before the mint, never replaced by the default", async () => {
  const configHome = fs.mkdtempSync(path.join(tmpdir(), "alcove-invite-xdg-"));
  tmpDirs.push(configHome);
  fs.mkdirSync(path.join(configHome, "alcove"), { mode: 0o700 });
  saveSigningIdentity(
    path.join(configHome, "alcove", "alcove-signing-identity.json"),
    await generateSigningIdentity("Agency A"),
  );
  const missing = platformAbsolutePath("/nonexistent/alcove-signing.json");
  const { configPath, keyPath } = configWithSigning({
    mode: "certificate",
    identityFile: missing,
  });
  const thrown = await withConfigHome(configHome, () =>
    inviteFrom(configPath, keyPath),
  ).then(
    () => undefined,
    (err: unknown) => err,
  );
  expect(thrown).toBeInstanceOf(UsageError);
  expect((thrown as Error).message).toContain(
    `no signing key was found at ${missing}, the path signing.identity_file names`,
  );
  expect(fs.existsSync(keyPath)).toBe(false);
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

test("handler: an offline invite from a config pinning a partner leaves the pin and the rest of the file as they are", async () => {
  const partnerFingerprint = "iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg";
  const { dir, configPath, keyPath } = configWithSigning({
    mode: "certificate",
    partnerFingerprint,
  });
  saveSigningIdentity(
    path.join(dir, ".alcove-signing-identity.json"),
    await generateSigningIdentity("Agency A"),
  );
  const before = fs.readFileSync(configPath, "utf8");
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
      "log-level": "info",
      record: false,
    } as unknown as Arguments);
    expect(exit).not.toHaveBeenCalled();
    await expect(
      decodeInvitation(String(logSpy.mock.calls[0]?.[0])),
    ).resolves.toBeDefined();
    expect(fs.existsSync(keyPath)).toBe(true);
    expect(fs.readFileSync(configPath, "utf8")).toBe(before);
    expect(stdio.stderrWrites.join("")).not.toContain(partnerFingerprint);
  } finally {
    stdio.restore();
    logSpy.mockRestore();
    exit.mockRestore();
  }
});
