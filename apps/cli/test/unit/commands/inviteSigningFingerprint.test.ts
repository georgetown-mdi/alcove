import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, expect, test, vi } from "vitest";
import logLibrary from "loglevel";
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

import { validateInvite } from "../../../src/commands/invite";
import { saveConfig } from "../../../src/config";
import { saveSigningIdentity } from "../../../src/signingIdentityFile";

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
