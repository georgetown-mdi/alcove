import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeEach, expect, test } from "vitest";
import YAML from "yaml";

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { prepareForExchange } from "@alcove/core/exchange";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";
import type { SigningIdentity } from "@alcove/core/records/signingIdentity";
import { PARTNER_REFUSED_EXIT_CODE } from "@alcove/cli-contract";
import { saveSigningIdentity } from "@alcove/party-files/signingIdentityFile";

import { saveConfig } from "../../../src/config";

/**
 * The inviter's signing fingerprint carried by the invitation and pinned by
 * the acceptance, end to end through the CLI as two operators run it: the
 * inviter signs from its config, the acceptor accepts and later turns signing
 * on, and a signed exchange between them succeeds. Once the inviter replaces
 * its signing identity, the acceptor's next run refuses the new certificate
 * before any payload moves. The other way round, an inviter's re-invite keeps
 * the pin it adopted: its next run refuses the acceptor's new identity with
 * both fingerprints, and runs once the operator trusts the presented one.
 *
 * Every step is a real child process so each party reads its own files as an
 * operator's run would. filedrop only: the pin check is transport-agnostic.
 */

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const cliEntry = path.join(here, "../../../src/index.ts");
const beta2Fixtures = path.join(
  here,
  "../../../../../packages/core/test/config/fixtures/shipped/v0.9.0-beta.2",
);

const CSV_HEADER = "ssn,last_name,first_name,date_of_birth";
const CSV_FIELDS = ["ssn", "last_name", "first_name", "date_of_birth"];
const INVITER_CSV =
  `${CSV_HEADER}\n` +
  "123456789,SMITH,JOHN,19900115\n" +
  "234567890,JONES,MARY,19850623\n";
const ACCEPTOR_CSV =
  `${CSV_HEADER}\n` +
  "123456789,SMITH,JOHN,19900115\n" +
  "456789012,WHITE,JAMES,19880520\n";
const PROVISION_ROWS = [
  {
    ssn: "123456789",
    last_name: "SMITH",
    first_name: "JOHN",
    date_of_birth: "19900115",
  },
];

const PEER_TIMEOUT = "45s";
const PARTY_DEADLINE_MS = 120_000;
const CASE_TIMEOUT_MS = 300_000;

interface FinishedRun {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

let work: string;
let dropDir: string;

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-invitation-pin-"));
  dropDir = path.join(work, "drop");
  fs.mkdirSync(dropDir);
  fs.writeFileSync(path.join(work, "a-input.csv"), INVITER_CSV);
  fs.writeFileSync(path.join(work, "b-input.csv"), ACCEPTOR_CSV);
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function runCli(args: string[]): Promise<FinishedRun> {
  const child = spawn(
    process.execPath,
    [require.resolve("tsx/cli"), cliEntry, ...args],
    { cwd: work, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const deadline = setTimeout(() => child.kill("SIGKILL"), PARTY_DEADLINE_MS);
  return new Promise((resolve) => {
    child.once("close", (exitCode) => {
      clearTimeout(deadline);
      resolve({ exitCode, stdout, stderr });
    });
  });
}

function exchangeArgs(party: "a" | "b"): string[] {
  return [
    "exchange",
    path.join(work, `${party}-input.csv`),
    path.join(work, `${party}-out`),
    "--config-file",
    path.join(work, `${party}.yaml`),
    "--key-file",
    path.join(work, `${party}.key`),
    "--peer-timeout",
    PEER_TIMEOUT,
    "--log-level",
    "error",
  ];
}

function resultFilesIn(folder: string): string[] {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter((name) => name.endsWith(".csv"));
}

function signingOf(configPath: string): unknown {
  return YAML.parse(fs.readFileSync(configPath, "utf8")).signing;
}

/**
 * Write the inviter's signing configuration and identity (a new one by default), and mint its
 * invitation offline into `invitation.txt`. Returns the inviter's identity
 * file, its fingerprint, and the invitation file.
 */
async function mintSigningInvitation(
  inviterIdentity?: SigningIdentity,
): Promise<{
  inviterIdentityFile: string;
  inviterFingerprint: string;
  invitationFile: string;
}> {
  const inviterIdentityFile = path.join(work, "a-identity.json");
  const identity =
    inviterIdentity ?? (await generateSigningIdentity("party-a"));
  saveSigningIdentity(inviterIdentityFile, identity);
  const inviterFingerprint = await computeCertificateFingerprint(
    identity.certificate,
  );
  const prepared = prepareForExchange(
    {},
    "party-a",
    PROVISION_ROWS,
    CSV_FIELDS,
  );
  saveConfig(path.join(work, "a.yaml"), {
    connection: {
      channel: "filedrop",
      path: dropDir,
      options: { pollIntervalMs: 1 },
    },
    linkageTerms: prepared.linkageTerms,
    metadata: prepared.metadata,
    signing: { mode: "certificate", identityFile: inviterIdentityFile },
  });

  const invite = await runCli([
    "invite",
    "--config-file",
    path.join(work, "a.yaml"),
    "--key-file",
    path.join(work, "a.key"),
    "--log-level",
    "error",
  ]);
  expect(invite.exitCode).toBe(0);
  const invitationFile = path.join(work, "invitation.txt");
  fs.writeFileSync(invitationFile, invite.stdout.trim());
  return { inviterIdentityFile, inviterFingerprint, invitationFile };
}

test(
  "an accepted invitation pins the inviter's signing identity, and refuses the one that replaces it",
  async () => {
    const { inviterIdentityFile, inviterFingerprint, invitationFile } =
      await mintSigningInvitation();

    const accept = await runCli([
      "accept",
      `@${invitationFile}`,
      "--identity",
      "party-b",
      "--consent-to-terms",
      "--no-run",
      "--config-file",
      path.join(work, "b.yaml"),
      "--key-file",
      path.join(work, "b.key"),
      "--log-level",
      "error",
    ]);
    expect(accept.exitCode).toBe(0);
    expect(signingOf(path.join(work, "b.yaml"))).toEqual({
      mode: "none",
      partner_fingerprint: inviterFingerprint,
    });

    // The acceptor points the invitation's folder at its own copy of the
    // shared folder, and turns signing on, keeping the pin the acceptance wrote.
    const acceptorIdentityFile = path.join(work, "b-identity.json");
    saveSigningIdentity(
      acceptorIdentityFile,
      await generateSigningIdentity("party-b"),
    );
    const acceptorConfig = YAML.parseDocument(
      fs.readFileSync(path.join(work, "b.yaml"), "utf8"),
    );
    acceptorConfig.setIn(["connection", "path"], dropDir);
    acceptorConfig.setIn(["signing", "mode"], "certificate");
    acceptorConfig.setIn(["signing", "identity_file"], acceptorIdentityFile);
    fs.writeFileSync(path.join(work, "b.yaml"), acceptorConfig.toString());

    const [signedA, signedB] = await Promise.all([
      runCli(exchangeArgs("a")),
      runCli(exchangeArgs("b")),
    ]);
    expect(signedB.exitCode, signedB.stderr).toBe(0);
    expect(signedA.exitCode, signedA.stderr).toBe(0);
    expect(resultFilesIn(path.join(work, "b-out"))).toHaveLength(1);

    // The inviter replaces its signing identity without a new invitation.
    const replacement = await generateSigningIdentity("party-a");
    saveSigningIdentity(inviterIdentityFile, replacement);
    const replacementFingerprint = await computeCertificateFingerprint(
      replacement.certificate,
    );
    fs.rmSync(path.join(work, "b-out"), { recursive: true, force: true });

    const [, refused] = await Promise.all([
      runCli(exchangeArgs("a")),
      runCli(exchangeArgs("b")),
    ]);
    expect(refused.exitCode, refused.stderr).toBe(PARTNER_REFUSED_EXIT_CODE);
    expect(refused.stderr).toContain(
      "The run stopped before any of your linkage keys or payload rows were sent",
    );
    expect(refused.stderr).toContain(
      `Pinned fingerprint: ${inviterFingerprint}. Presented fingerprint: ` +
        `${replacementFingerprint}.`,
    );
    expect(refused.stderr).toContain(
      `'alcove config set signing.partner_fingerprint=${replacementFingerprint}'`,
    );
    expect(resultFilesIn(path.join(work, "b-out"))).toEqual([]);
    expect(signingOf(path.join(work, "b.yaml"))).toMatchObject({
      partner_fingerprint: inviterFingerprint,
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "files v0.9.0-beta.2 wrote after a key was replaced still run: a P-256-only key signs with a key of both signatures, and no fingerprint changes",
  async () => {
    const cannotSign = { verifies: async () => true, signs: async () => false };
    const { invitationFile } = await mintSigningInvitation(
      await generateSigningIdentity("party-a", { mlDsa87: cannotSign }),
    );
    // The inviter's signing block as that release left it, pinning Agency B's
    // key of both signatures and keeping the fingerprint it replaced.
    const beta2Signing = YAML.parse(
      fs.readFileSync(
        path.join(beta2Fixtures, "moved-pin-filedrop.alcove.yaml"),
        "utf8",
      ),
    ).signing;
    const inviterConfigPath = path.join(work, "a.yaml");
    const inviterConfig = YAML.parseDocument(
      fs.readFileSync(inviterConfigPath, "utf8"),
    );
    for (const key of ["partner_fingerprint", "partner_predecessor"])
      inviterConfig.setIn(["signing", key], beta2Signing[key]);
    fs.writeFileSync(inviterConfigPath, inviterConfig.toString());
    const inviterSigning = signingOf(inviterConfigPath);
    expect(inviterSigning).toHaveProperty("partner_predecessor");

    const accept = await runCli([
      "accept",
      `@${invitationFile}`,
      "--identity",
      "Agency B",
      "--consent-to-terms",
      "--no-run",
      "--config-file",
      path.join(work, "b.yaml"),
      "--key-file",
      path.join(work, "b.key"),
      "--log-level",
      "error",
    ]);
    expect(accept.exitCode, accept.stderr).toBe(0);
    const acceptorIdentityFile = path.join(work, "b-identity.json");
    const keyFile = fs.readFileSync(
      path.join(beta2Fixtures, "upgraded.signing-key.json"),
    );
    expect(JSON.parse(keyFile.toString())).toHaveProperty("succession");
    fs.writeFileSync(acceptorIdentityFile, keyFile, { mode: 0o600 });
    const acceptorConfig = YAML.parseDocument(
      fs.readFileSync(path.join(work, "b.yaml"), "utf8"),
    );
    acceptorConfig.setIn(["connection", "path"], dropDir);
    acceptorConfig.setIn(["signing", "mode"], "certificate");
    acceptorConfig.setIn(["signing", "identity_file"], acceptorIdentityFile);
    fs.writeFileSync(path.join(work, "b.yaml"), acceptorConfig.toString());

    const [signedA, signedB] = await Promise.all([
      runCli(exchangeArgs("a")),
      runCli(exchangeArgs("b")),
    ]);
    expect(signedA.exitCode, signedA.stderr).toBe(0);
    expect(signedB.exitCode, signedB.stderr).toBe(0);
    expect(resultFilesIn(path.join(work, "b-out"))).toHaveLength(1);
    expect(signingOf(inviterConfigPath)).toEqual(inviterSigning);
    expect(fs.readFileSync(acceptorIdentityFile)).toEqual(keyFile);
  },
  CASE_TIMEOUT_MS,
);

test(
  "a party provisioned by exchange --invitation pins the fingerprint the invitation states, and refuses the identity that replaces it at its first signed run",
  async () => {
    const { inviterIdentityFile, inviterFingerprint, invitationFile } =
      await mintSigningInvitation();

    // The accepting party's configuration is written without `alcove accept`,
    // as a provisioning Job's is: the terms an acceptance derives, signing
    // on, and no pin.
    const acceptorIdentityFile = path.join(work, "b-identity.json");
    saveSigningIdentity(
      acceptorIdentityFile,
      await generateSigningIdentity("party-b"),
    );
    const inviterTerms = prepareForExchange(
      {},
      "party-a",
      PROVISION_ROWS,
      CSV_FIELDS,
    );
    saveConfig(path.join(work, "b.yaml"), {
      connection: {
        channel: "filedrop",
        path: dropDir,
        options: { pollIntervalMs: 1 },
      },
      linkageTerms: deriveAcceptedLinkageTerms(
        inviterTerms.linkageTerms,
        "party-b",
      ),
      metadata: inviterTerms.metadata,
      signing: { mode: "certificate", identityFile: acceptorIdentityFile },
    });

    // The inviter replaces its signing identity before the first exchange.
    const replacement = await generateSigningIdentity("party-a");
    saveSigningIdentity(inviterIdentityFile, replacement);
    const replacementFingerprint = await computeCertificateFingerprint(
      replacement.certificate,
    );

    const [, refused] = await Promise.all([
      runCli(exchangeArgs("a")),
      runCli([...exchangeArgs("b"), "--invitation", `@${invitationFile}`]),
    ]);
    expect(refused.exitCode, refused.stderr).toBe(PARTNER_REFUSED_EXIT_CODE);
    expect(refused.stderr).toContain(
      `Pinned fingerprint: ${inviterFingerprint}. Presented fingerprint: ` +
        `${replacementFingerprint}.`,
    );
    expect(resultFilesIn(path.join(work, "b-out"))).toEqual([]);
    // The identity file is inside the configuration's folder, so it is saved
    // relative to that folder.
    expect(signingOf(path.join(work, "b.yaml"))).toEqual({
      mode: "certificate",
      identity_file: path.relative(work, acceptorIdentityFile),
      partner_fingerprint: inviterFingerprint,
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "an acceptance that would run stops before the run when the inviter signs and the acceptor does not, and the exchange runs once the acceptor signs",
  async () => {
    const { inviterFingerprint, invitationFile } =
      await mintSigningInvitation();

    const accept = await runCli([
      "accept",
      pathToFileURL(dropDir).href,
      `@${invitationFile}`,
      path.join(work, "b-input.csv"),
      path.join(work, "b-out"),
      "--identity",
      "party-b",
      "--consent-to-terms",
      "--config-file",
      path.join(work, "b.yaml"),
      "--key-file",
      path.join(work, "b.key"),
      "--peer-timeout",
      PEER_TIMEOUT,
    ]);
    expect(accept.exitCode, accept.stderr).toBe(0);
    expect(accept.stderr).toContain(
      "signing.mode: your partner signs receipts, so the " +
        "exchange is refused until you sign too: turn signed receipts on " +
        "with 'alcove config set signing.mode=certificate', which makes your " +
        "signing key if you have none",
    );
    expect(accept.stderr).toContain(
      "this acceptance did not run the exchange: your partner signs " +
        "receipts and the exchange is refused until you sign too",
    );
    expect(accept.stderr).toContain(
      "To turn signed receipts on, making your signing key, run:",
    );
    expect(accept.stderr).toContain(
      `alcove exchange --config-file=${path.join(work, "b.yaml")} ` +
        `--key-file=${path.join(work, "b.key")} INPUT_FILE`,
    );
    expect(resultFilesIn(path.join(work, "b-out"))).toEqual([]);
    expect(fs.existsSync(path.join(work, "b.key"))).toBe(true);
    expect(signingOf(path.join(work, "b.yaml"))).toEqual({
      mode: "none",
      partner_fingerprint: inviterFingerprint,
    });

    const acceptorIdentityFile = path.join(work, "b-identity.json");
    saveSigningIdentity(
      acceptorIdentityFile,
      await generateSigningIdentity("party-b"),
    );
    const acceptorConfig = YAML.parseDocument(
      fs.readFileSync(path.join(work, "b.yaml"), "utf8"),
    );
    acceptorConfig.setIn(["signing", "mode"], "certificate");
    acceptorConfig.setIn(["signing", "identity_file"], acceptorIdentityFile);
    fs.writeFileSync(path.join(work, "b.yaml"), acceptorConfig.toString());

    const [signedA, signedB] = await Promise.all([
      runCli(exchangeArgs("a")),
      runCli(exchangeArgs("b")),
    ]);
    expect(signedB.exitCode, signedB.stderr).toBe(0);
    expect(signedA.exitCode, signedA.stderr).toBe(0);
    expect(resultFilesIn(path.join(work, "b-out"))).toHaveLength(1);
  },
  CASE_TIMEOUT_MS,
);

test(
  "an inviter's re-invite keeps its pin: the next run refuses the partner's new identity with both fingerprints, and runs once it is trusted",
  async () => {
    const { inviterIdentityFile, invitationFile } =
      await mintSigningInvitation();
    const acceptArgs = [
      "accept",
      `@${invitationFile}`,
      "--identity",
      "party-b",
      "--consent-to-terms",
      "--no-run",
      "--config-file",
      path.join(work, "b.yaml"),
      "--key-file",
      path.join(work, "b.key"),
      "--log-level",
      "error",
    ];
    const acceptorIdentityFile = path.join(work, "b-identity.json");
    const acceptSigning = async (): Promise<void> => {
      const accepted = await runCli(acceptArgs);
      expect(accepted.exitCode, accepted.stderr).toBe(0);
      const acceptorConfig = YAML.parseDocument(
        fs.readFileSync(path.join(work, "b.yaml"), "utf8"),
      );
      acceptorConfig.setIn(["connection", "path"], dropDir);
      acceptorConfig.setIn(["signing", "mode"], "certificate");
      acceptorConfig.setIn(["signing", "identity_file"], acceptorIdentityFile);
      fs.writeFileSync(path.join(work, "b.yaml"), acceptorConfig.toString());
    };
    await acceptSigning();
    const firstAcceptorIdentity = await generateSigningIdentity("party-b");
    saveSigningIdentity(acceptorIdentityFile, firstAcceptorIdentity);
    const firstAcceptorFingerprint = await computeCertificateFingerprint(
      firstAcceptorIdentity.certificate,
    );

    const [firstA, firstB] = await Promise.all([
      runCli(exchangeArgs("a")),
      runCli(exchangeArgs("b")),
    ]);
    expect(firstA.exitCode, firstA.stderr).toBe(0);
    expect(firstB.exitCode, firstB.stderr).toBe(0);
    expect(signingOf(path.join(work, "a.yaml"))).toMatchObject({
      partner_fingerprint: firstAcceptorFingerprint,
    });

    // The acceptor makes a new identity, and the two re-key from a new
    // invitation, each removing its key file first; the acceptor accepts into
    // a new configuration.
    const secondAcceptorIdentity = await generateSigningIdentity("party-b");
    saveSigningIdentity(acceptorIdentityFile, secondAcceptorIdentity);
    const secondAcceptorFingerprint = await computeCertificateFingerprint(
      secondAcceptorIdentity.certificate,
    );
    fs.rmSync(path.join(work, "a.key"));
    fs.rmSync(path.join(work, "b.key"));
    const reinvite = await runCli([
      "invite",
      "--config-file",
      path.join(work, "a.yaml"),
      "--key-file",
      path.join(work, "a.key"),
      "--log-level",
      "warn",
    ]);
    expect(reinvite.exitCode, reinvite.stderr).toBe(0);
    expect(reinvite.stderr).not.toContain(firstAcceptorFingerprint);
    // The identity file is inside the configuration's folder, so it is saved
    // relative to that folder.
    const pinnedSigning = {
      mode: "certificate",
      identity_file: path.relative(work, inviterIdentityFile),
      partner_fingerprint: firstAcceptorFingerprint,
    };
    expect(signingOf(path.join(work, "a.yaml"))).toEqual(pinnedSigning);
    fs.writeFileSync(invitationFile, reinvite.stdout.trim());
    fs.rmSync(path.join(work, "b.yaml"));
    await acceptSigning();

    const [refusedA, refusedB] = await Promise.all([
      runCli(exchangeArgs("a")),
      runCli(exchangeArgs("b")),
    ]);
    expect(refusedA.exitCode, refusedA.stderr).toBe(PARTNER_REFUSED_EXIT_CODE);
    expect(refusedB.exitCode, refusedB.stderr).not.toBe(0);
    expect(refusedA.stderr).toContain(
      `Pinned fingerprint: ${firstAcceptorFingerprint}. Presented ` +
        `fingerprint: ${secondAcceptorFingerprint}.`,
    );
    expect(refusedA.stderr).not.toMatch(/invit/);
    expect(signingOf(path.join(work, "a.yaml"))).toEqual(pinnedSigning);

    // The operator trusts the presented fingerprint by the step the refusal
    // names, and runs again.
    const trusted = await runCli([
      "config",
      "set",
      `signing.partner_fingerprint=${secondAcceptorFingerprint}`,
      "--config-file",
      path.join(work, "a.yaml"),
      "--log-level",
      "error",
    ]);
    expect(trusted.exitCode, trusted.stderr).toBe(0);
    const [secondA, secondB] = await Promise.all([
      runCli(exchangeArgs("a")),
      runCli(exchangeArgs("b")),
    ]);
    expect(secondA.exitCode, secondA.stderr).toBe(0);
    expect(secondB.exitCode, secondB.stderr).toBe(0);
    expect(signingOf(path.join(work, "a.yaml"))).toEqual({
      ...pinnedSigning,
      partner_fingerprint: secondAcceptorFingerprint,
    });
  },
  CASE_TIMEOUT_MS,
);

test(
  "an online acceptance pins a kept configuration even when its run never reaches the inviter",
  async () => {
    const { inviterFingerprint, invitationFile } =
      await mintSigningInvitation();

    // A configuration kept from an earlier acceptance that pinned nothing,
    // which signs, so the acceptance runs instead of stopping.
    const acceptor = path.join(work, "b-identity.json");
    saveSigningIdentity(acceptor, await generateSigningIdentity("party-b"));
    const accept = await runCli([
      "accept",
      `@${invitationFile}`,
      "--identity",
      "party-b",
      "--consent-to-terms",
      "--no-run",
      "--config-file",
      path.join(work, "b.yaml"),
      "--key-file",
      path.join(work, "b-earlier.key"),
      "--log-level",
      "error",
    ]);
    expect(accept.exitCode, accept.stderr).toBe(0);
    const kept = YAML.parseDocument(
      fs.readFileSync(path.join(work, "b.yaml"), "utf8"),
    );
    kept.setIn(["connection", "path"], dropDir);
    kept.set(
      "signing",
      kept.createNode({ mode: "certificate", identity_file: acceptor }),
    );
    fs.writeFileSync(path.join(work, "b.yaml"), kept.toString());
    expect(signingOf(path.join(work, "b.yaml"))).toEqual({
      mode: "certificate",
      identity_file: acceptor,
    });

    // The inviter never runs, so the acceptance's run ends at the rendezvous,
    // before any terms exchange.
    const online = await runCli([
      "accept",
      pathToFileURL(dropDir).href,
      `@${invitationFile}`,
      path.join(work, "b-input.csv"),
      "--identity",
      "party-b",
      "--consent-to-terms",
      "--config-file",
      path.join(work, "b.yaml"),
      "--key-file",
      path.join(work, "b.key"),
      "--peer-timeout",
      "2s",
      "--log-level",
      "error",
    ]);
    expect(online.exitCode, online.stderr).not.toBe(0);
    expect(fs.existsSync(path.join(work, "b.key"))).toBe(false);
    expect(signingOf(path.join(work, "b.yaml"))).toEqual({
      mode: "certificate",
      identity_file: acceptor,
      partner_fingerprint: inviterFingerprint,
    });
  },
  CASE_TIMEOUT_MS,
);
