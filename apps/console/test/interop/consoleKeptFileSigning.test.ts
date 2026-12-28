import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  cliEntry,
  expectCliSucceeded,
  invitationFrom,
  sharedSecretIn,
  startCli,
} from "@alcove/testkit/cliParty";
import { parseSensitiveYaml } from "@alcove/document-schema/sensitiveFile";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";

/**
 * What the real `alcove accept` states of signing over an `alcove.yaml` kept
 * in the console's working folder, each time the console asks for a held
 * invitation from a partner who signs, and what accepting it then writes.
 */

const CSV =
  "ssn,first_name,last_name,date_of_birth\n" +
  "111223334,bob,smith,1990-01-02\n";
const PARTNER_IDENTITY = "Agency A, a@agency-a.example";
const CONSOLE_IDENTITY = "Agency B, b@agency-b.example";

let root: string;
let partnerDir: string;
let dataRoot: string;
let manager: JobManager;
let invitation: string;

/** Run the real `alcove` in `cwd` as an operator there does. */
async function alcove(cwd: string, ...args: Array<string>) {
  const run = await startCli({ args, cwd, timeoutMs: 60_000 });
  expectCliSucceeded(run, args.join(" "));
  return run;
}

/** The `signing.mode` of the working folder's `alcove.yaml`. */
function keptMode(): unknown {
  const config = parseSensitiveYaml(
    readFileSync(path.join(dataRoot, JOB_FILE_NAMES.config), "utf8"),
    "kept configuration",
  ) as { signing?: { mode?: unknown } };
  return config.signing?.mode ?? "none";
}

/** What an answer states of the kept file's signing, and its reference. */
function signingIn(
  answer: Awaited<
    ReturnType<JobManager["heldInvitation" | "reviewInvitation"]>
  >,
): {
  reference: string;
  mode: string;
  turnedOnWith: { identityFile: string; fingerprint: string } | undefined;
} {
  if (answer.kind !== "answer" || answer.answer.status !== "read")
    throw new Error(`the CLI took no review: ${JSON.stringify(answer)}`);
  const kept = answer.answer.keptConfiguration as
    | {
        signing: { mode: string };
        setsCertificateSigning?: { identityFile: string; fingerprint: string };
      }
    | undefined;
  if (kept === undefined) throw new Error("no kept configuration was stated");
  return {
    reference: answer.answer.invitationReference,
    mode: kept.signing.mode,
    turnedOnWith: kept.setsCertificateSigning,
  };
}

/** The arguments that accept `text` as the console's accept child does. */
function acceptArgs(text: string, ...flags: Array<string>): Array<string> {
  const invitationFile = path.join(root, "invitation.txt");
  writeFileSync(invitationFile, text);
  return [
    "accept",
    "--consent-to-terms",
    "--no-run",
    ...flags,
    `@${invitationFile}`,
  ];
}

/** Accept `text` in the working folder on the command line. */
async function accept(text: string, ...flags: Array<string>): Promise<void> {
  await alcove(dataRoot, ...acceptArgs(text, ...flags));
}

/** Take the invitation into the kept files, whose stored secret it
 * replaces. */
async function acceptIntoKeptFiles(): Promise<void> {
  const before = sharedSecretIn(dataRoot);
  await accept(invitation);
  expect(sharedSecretIn(dataRoot)).not.toBe(before);
}

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "alcove-console-kept-"));
  partnerDir = path.join(root, "partner");
  dataRoot = path.join(root, "console");
  const configHome = path.join(root, "config");
  for (const dir of [partnerDir, dataRoot, configHome]) mkdirSync(dir);
  vi.stubEnv("XDG_CONFIG_HOME", configHome);
  vi.stubEnv("ALCOVE_SIGNING_DIR", "");
  manager = new JobManager({ dataRoot, binaryPath: cliEntry });
  writeFileSync(path.join(partnerDir, "input.csv"), CSV);

  await alcove(
    partnerDir,
    "init",
    "--identity",
    PARTNER_IDENTITY,
    "sftp://partner.sftp.test/drop",
    "input.csv",
  );
  // The files the working folder keeps are those an earlier invitation left,
  // made before the partner signed.
  const earlier = invitationFrom(await alcove(partnerDir, "invite"));
  await accept(earlier, "--identity", CONSOLE_IDENTITY);
  rmSync(path.join(partnerDir, JOB_FILE_NAMES.key));

  const partnerKey = path.join(partnerDir, "signing.json");
  await alcove(
    partnerDir,
    "signing",
    "fingerprint",
    `--identity=${PARTNER_IDENTITY}`,
    `--identity-file=${partnerKey}`,
  );
  await alcove(
    partnerDir,
    "config",
    "set",
    `signing.identity_file=${partnerKey}`,
    "signing.mode=certificate",
  );
  invitation = invitationFrom(await alcove(partnerDir, "invite"));
});

afterEach(async () => {
  await manager.shutdown();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const review = async () =>
  signingIn(await manager.reviewInvitation({ kind: "pasted", invitation }));

test("with no signing key it says nothing of signing, and accepting leaves the file unsigned", async () => {
  const { reference, ...signing } = await review();
  expect(signing).toEqual({ mode: "none", turnedOnWith: undefined });
  expect(signingIn(await manager.heldInvitation(reference))).toEqual({
    reference,
    ...signing,
  });
  await acceptIntoKeptFiles();
  expect(keptMode()).toBe("none");
});

test("once the console has made the key, it says accepting turns signing on, and accepting does", async () => {
  const { reference } = await review();
  const made = await manager.resolveSigningFingerprint({
    identityLabel: CONSOLE_IDENTITY,
  });
  if (made.kind !== "ok") throw new Error(`no key was made: ${made.kind}`);
  expect(made.created).toBe(true);

  const held = signingIn(await manager.heldInvitation(reference));
  expect(held).toEqual({
    reference,
    mode: "none",
    turnedOnWith: {
      identityFile: expect.stringMatching(/signing-identity\.json$/),
      fingerprint: made.fingerprint,
    },
  });
  await acceptIntoKeptFiles();
  expect(keptMode()).toBe("certificate");
});

test("once the operator has turned signing on, it says the file signs, and accepting leaves it on", async () => {
  const { reference } = await review();
  await alcove(
    dataRoot,
    "signing",
    "fingerprint",
    `--identity=${CONSOLE_IDENTITY}`,
  );
  await alcove(dataRoot, "config", "set", "signing.mode=certificate");
  expect(signingIn(await manager.heldInvitation(reference))).toEqual({
    reference,
    mode: "certificate",
    turnedOnWith: undefined,
  });
  await acceptIntoKeptFiles();
  expect(keptMode()).toBe("certificate");
});

test("a kept file whose key is for another name is refused at review and at acceptance, which changes neither file", async () => {
  await alcove(
    dataRoot,
    "signing",
    "fingerprint",
    "--identity=Agency Z, z@agency-z.example",
    "--identity-file=signing.json",
  );
  await alcove(
    dataRoot,
    "config",
    "set",
    "signing.identity_file=signing.json",
    "signing.mode=certificate",
  );
  const files = [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].map((name) =>
    path.join(dataRoot, name),
  );
  const before = files.map((file) => readFileSync(file, "utf8"));
  const refusal = [
    'is bound to the name "Agency Z, z@agency-z.example", but your name in ' +
      `these terms is "${CONSOLE_IDENTITY}"`,
    `create a signing key for "${CONSOLE_IDENTITY}" at another path with the ` +
      "command below, with PATH replaced by that path, and name that path in " +
      "signing.identity_file",
  ];

  const reviewed = await manager.reviewInvitation({
    kind: "pasted",
    invitation,
  });
  expect(reviewed).toMatchObject({
    kind: "refused",
    reason: "keptConfiguration",
  });
  for (const text of refusal)
    expect(JSON.stringify(reviewed)).toContain(
      JSON.stringify(text).slice(1, -1),
    );

  const accepted = await startCli({
    args: acceptArgs(invitation),
    cwd: dataRoot,
    timeoutMs: 60_000,
  });
  expect(accepted.exitCode, accepted.output).toBe(64);
  for (const text of refusal) expect(accepted.output).toContain(text);
  expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before);
});
