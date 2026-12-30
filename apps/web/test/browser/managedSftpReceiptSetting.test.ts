/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { commands } from "vitest/browser";

import { decodeInvitation } from "@alcove/exchange-file/invitation";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";

import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorLaunchPayload,
} from "@exchange/acceptorColumnsModel";
import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  createSigningIdentity,
  deleteSigningIdentity,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { generateInvitation } from "@psi/invitation";
import { receiptSettingEdit } from "@recurring/managedReceiptSettingModel";
import { reinviteManagedExchange } from "@psi/managed/managedReinviteDriver";
import { runManagedExchangeInBrowser } from "@psi/managed/managedRunDriver";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";
import { takePartnerReinvite } from "@psi/managed/managedReinviteAcceptDriver";

import {
  BROWSER_CSV,
  BROWSER_IDENTITY,
  readBrowserCsv,
} from "../liveWebrtc/browserPeer";
import { CLI_IDENTITY } from "../liveWebrtc/legTypes";
import { storeBrowserMadeKey } from "../utils/sftpSignInFixtures";

import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type {
  CliSftpPartyRequest,
  CliSftpPartyStart,
} from "../devServer/sftpCliParty";
import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { NewManagedExchange } from "@psi/managed/managedRecordBuild";
import type { RunOutputs } from "@psi/runOutputs";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { SshTarget } from "../devServer/sshTargetCommands";

declare module "vitest/internal/browser" {
  interface BrowserCommands {
    runCliSftpPartyCommand: (
      id: number,
      args: Array<string>,
    ) => Promise<string>;
    sharedDirectoryFiles: (targetId: number) => Promise<Record<string, string>>;
  }
}

/**
 * Runs of an exchange saved over SFTP after each change of its receipt
 * setting, in each seat, against a native sshd through an SFTP relay
 * (test/devServer/sshTargetCommands.ts), with the built `alcove` as the
 * partner (test/devServer/sftpCliParty.ts), and once with another exchange
 * saved in this browser as the partner. The setting is saved through the
 * page's model and store; its page is managedReceiptSetting.test.ts.
 */

/** The inactivity limit of a run that is to be refused, which also bounds how
 * long its close waits for the partner to read its last message
 * (docs/spec/FILE_SYNC_RUN.md, Phase 3); unset, the run keeps the default. */
const refusedRun = vi.hoisted(() => ({
  inactivityTimeoutMs: undefined as number | undefined,
}));

// The browser party polls as fast as the CLI party does; a saved connection
// keeps no poll interval.
vi.mock("@psi/transport/sftpRunConnection", async (importOriginal) => {
  const actual = await importOriginal<typeof SftpRunConnection>();
  return {
    ...actual,
    openSftpRunConnection: (
      options: Parameters<typeof actual.openSftpRunConnection>[0],
    ) =>
      actual.openSftpRunConnection({
        ...options,
        connection: {
          ...options.connection,
          options: {
            ...options.connection.options,
            pollIntervalMs: 200,
            ...(refusedRun.inactivityTimeoutMs !== undefined && {
              inactivityTimeoutMs: refusedRun.inactivityTimeoutMs,
            }),
          },
        },
      }),
  };
});

// Without an sshd these skip, and the run's prerequisite gate
// (test/requireTestPrerequisites.ts) names it, failing the run in CI.
const sshTest = test.skipIf(!(await commands.sshTargetAvailable()));

/** Up to six runs over polled files, with a Node process start for each CLI
 * invocation between them. */
const SETTING_TEST_TIMEOUT_MS = 360_000;

const REFUSED_RUN_INACTIVITY_TIMEOUT_SECONDS = 15;

const CLI_SIGNING_FILE = "signing.json";
const PARTNER_IDENTITY = "Sam Alvarez";

const cleanups: Array<() => Promise<void>> = [];

beforeAll(() => commands.requireFreshCliBuild());

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await clearManagedExchanges();
  for (const entry of await listSigningIdentities())
    await deleteSigningIdentity(
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );
});

async function startTarget(): Promise<SshTarget> {
  const target = await commands.startSshTarget({
    origin: location.origin,
    tls: true,
  });
  cleanups.push(() => commands.stopSshTarget(target.id));
  return target;
}

function connectionTo(target: SshTarget): SFTPConnectionConfig {
  return {
    channel: "sftp",
    server: {
      host: target.serverHost,
      port: target.serverPort,
      username: target.username,
      path: target.remoteRoot,
      hostKeyFingerprint: target.hostKeyFingerprints.ed25519,
    },
  };
}

/** Save the exchange with a key an earlier build made in this browser, and let
 * that key into the server's account. */
async function save(
  target: SshTarget,
  fields: Omit<NewManagedExchange, "label" | "sftpRelayUrl">,
): Promise<string> {
  const { id } = await createManagedExchange({
    ...fields,
    label: "Riverbend over SFTP",
    sftpRelayUrl: target.relayUrl,
  });
  await commands.authorizeSshKey(target.id, await storeBrowserMadeKey(id));
  return id;
}

/** The exchange saved by the inviting party, and its invitation. */
async function savedInviter(
  target: SshTarget,
): Promise<{ id: string; invitation: string }> {
  const minted = await generateInvitation({
    allowedRelays: undefined,
    inviterName: BROWSER_IDENTITY,
    file: new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
    location: { origin: window.location.origin, signaling: undefined },
    connectionEndpoint: {
      channel: "sftp",
      host: target.serverHost,
      port: target.serverPort,
      path: target.remoteRoot,
      relayUrl: target.relayUrl,
    },
  });
  const id = await save(target, {
    exchangeFile: composeManagedExchangeFile({
      connection: connectionTo(target),
      linkageTerms: minted.linkageTerms,
      metadata: minted.metadata,
      standardization: minted.standardization,
    }),
    side: "inviter",
    sharedSecret: minted.sharedSecret,
    expires: minted.expires,
  });
  return { id, invitation: minted.encoded };
}

/** The exchange saved by the party that accepted `token` as `name`. */
async function savedAcceptor(
  target: SshTarget,
  token: InvitationToken,
  name: string,
): Promise<string> {
  const { rawRows, columns } = await readBrowserCsv(BROWSER_CSV);
  const { edits } = acceptorLaunchPayload(
    acceptorColumnsEditorState(
      acceptorInitialColumnsState(columns),
      token.linkageTerms,
      rawRows,
    ),
  );
  return await save(target, {
    exchangeFile: composeManagedExchangeFile({
      connection: connectionTo(target),
      linkageTerms: deriveAcceptedLinkageTerms(token.linkageTerms, name, false),
      metadata: edits.metadata,
      standardization: edits.standardization,
      expectedPartnerDeduplicate: token.linkageTerms.deduplicate,
    }),
    side: "acceptor",
    sharedSecret: token.sharedSecret,
    expires: token.expires,
  });
}

async function stored(id: string) {
  const record = await getManagedExchange(id);
  if (record === undefined) throw new Error(`no saved exchange ${id}`);
  return record;
}

/** A run of the saved exchange as a schedule starts it, with no one at the
 * page. */
async function runSaved(id: string): Promise<RunOutputs> {
  const { exchange } = await runManagedExchangeInBrowser({
    record: runnableManagedExchangeOrRefuse(await stored(id)),
    source: {
      kind: "file",
      file: new File([BROWSER_CSV], "input.csv", { type: "text/csv" }),
    },
    signal: new AbortController().signal,
    urls: { create: () => "blob:result", revoke: () => {} },
  });
  return exchange;
}

/** Start the CLI party in `request`'s seat; its first run is under way. */
async function startCliParty(
  target: SshTarget,
  request: Pick<CliSftpPartyRequest, "seat" | "invitation" | "sftpRelay">,
): Promise<CliSftpPartyStart> {
  const cli = await commands.startCliSftpParty(target.id, {
    ...request,
    remotePath: target.remoteRoot,
  });
  cleanups.push(() => commands.stopCliSftpParty(cli.id));
  return cli;
}

/** The CLI's run already under way and the saved exchange's both complete. */
async function expectCompletes(id: string, cliId: number) {
  const run = await runSaved(id).catch((error: unknown) => ({ error }));
  const outcome = await commands.cliSftpPartyOutcome(cliId);
  if ("error" in run)
    throw new Error(`the saved exchange's run failed\n${outcome.output}`, {
      cause: run.error,
    });
  expect(outcome, outcome.output).toMatchObject({
    exitCode: 0,
    killedOnDeadline: false,
  });
  return run;
}

/** A message in the shared directory, which a stopped run's close holds there
 * for its partner before deleting it. */
const MESSAGE_NAME = /^[0-9a-f-]{36}-\d+\.json$/;

/** Neither side's run completes, and the directory is clear for the next; the
 * CLI's own output is returned. */
async function expectRefused(
  target: SshTarget,
  id: string,
  cliId: number,
): Promise<string> {
  await commands.rerunCliSftpParty(cliId, {
    inactivityTimeoutSeconds: REFUSED_RUN_INACTIVITY_TIMEOUT_SECONDS,
  });
  refusedRun.inactivityTimeoutMs =
    REFUSED_RUN_INACTIVITY_TIMEOUT_SECONDS * 1000;
  try {
    await expect(runSaved(id)).rejects.toThrow();
  } finally {
    refusedRun.inactivityTimeoutMs = undefined;
  }
  const outcome = await commands.cliSftpPartyOutcome(cliId);
  expect(outcome.killedOnDeadline, outcome.output).toBe(false);
  expect(outcome.exitCode, outcome.output).not.toBe(0);
  expect((await stored(id)).lastRun?.outcome).toBe("failed");
  await expect
    .poll(
      async () =>
        Object.keys(await commands.sharedDirectoryFiles(target.id)).filter(
          (name) => MESSAGE_NAME.test(name),
        ),
      {
        timeout: 2 * REFUSED_RUN_INACTIVITY_TIMEOUT_SECONDS * 1000,
        interval: 500,
      },
    )
    .toEqual([]);
  return outcome.output;
}

async function expectRerunCompletes(id: string, cliId: number) {
  await commands.rerunCliSftpParty(cliId);
  return await expectCompletes(id, cliId);
}

/** Save the receipt setting as its page does, signing with `identity` or,
 * without one, not signing. */
async function chooseReceipts(
  id: string,
  identity?: BrowserSigningIdentity,
): Promise<void> {
  const edit = receiptSettingEdit(
    identity === undefined ? { kind: "off" } : { kind: "on", identity },
    (await stored(id)).exchangeFile.linkageTerms.identity ?? "",
  );
  if (!edit.ok) throw new Error(edit.problem);
  await updateManagedExchangeLocalFields(id, edit.edits);
}

async function newKey(
  name: string = BROWSER_IDENTITY,
): Promise<BrowserSigningIdentity> {
  const { identity, file } = await createSigningIdentity(name);
  file.discard();
  return identity;
}

/** Turn receipts on in the CLI party's configuration, with a key of its own in
 * its folder, and return that key's fingerprint. */
async function cliSigns(cliId: number): Promise<string> {
  const output = await commands.runCliSftpPartyCommand(cliId, [
    "signing",
    "fingerprint",
    "--identity-file",
    CLI_SIGNING_FILE,
    "--identity",
    CLI_IDENTITY,
  ]);
  await commands.runCliSftpPartyCommand(cliId, [
    "config",
    "set",
    `signing.identity_file=${CLI_SIGNING_FILE}`,
    "signing.mode=certificate",
  ]);
  const fingerprint = /(?<![\w-])[\w-]{43}(?![\w-])/.exec(output)?.[0];
  if (fingerprint === undefined)
    throw new Error(`no fingerprint in the CLI's output:\n${output}`);
  return fingerprint;
}

describe("the receipt setting of an exchange saved over SFTP", () => {
  for (const side of ["inviter", "acceptor"] as const)
    sshTest(
      `as the ${side}, signs the next run, takes another key once a command-line partner ${side === "inviter" ? "takes the re-invite" : "trusts the fingerprint their stopped run shows"}, and stops signing when turned off`,
      async () => {
        const target = await startTarget();
        let id: string;
        let cliId: number;
        if (side === "inviter") {
          const saved = await savedInviter(target);
          id = saved.id;
          cliId = (
            await startCliParty(target, {
              seat: "acceptor",
              invitation: saved.invitation,
            })
          ).id;
        } else {
          const cli = await startCliParty(target, {
            seat: "inviter",
            sftpRelay: target.relayUrl,
          });
          cliId = cli.id;
          id = await savedAcceptor(
            target,
            await decodeInvitation(cli.invitation ?? ""),
            BROWSER_IDENTITY,
          );
        }
        expect((await expectCompletes(id, cliId)).receipt).toBeUndefined();

        const cliFingerprint = await cliSigns(cliId);
        const first = await newKey();
        await chooseReceipts(id, first);
        expect((await expectRerunCompletes(id, cliId)).receipt).toMatchObject({
          ownFingerprint: first.fingerprint,
          partnerFingerprint: cliFingerprint,
        });
        const pinned = {
          mode: "certificate",
          partnerFingerprint: cliFingerprint,
        };
        expect((await stored(id)).exchangeFile.signing).toEqual(pinned);

        const second = await newKey();
        await chooseReceipts(id, second);
        expect((await stored(id)).exchangeFile.signing).toEqual(pinned);
        if (side === "inviter") {
          const { reinvite } = await reinviteManagedExchange(id);
          expect(
            await commands.runCliSftpPartyCommand(cliId, [
              "accept",
              "--consent-to-terms",
              reinvite.encoded,
            ]),
          ).toContain(
            `pinned your partner's signing fingerprint ${second.fingerprint}`,
          );
        } else {
          const trust = `signing.partner_fingerprint=${second.fingerprint}`;
          expect(await expectRefused(target, id, cliId)).toContain(
            `alcove config set ${trust}`,
          );
          await commands.runCliSftpPartyCommand(cliId, [
            "config",
            "set",
            trust,
          ]);
        }
        expect((await expectRerunCompletes(id, cliId)).receipt).toMatchObject({
          ownFingerprint: second.fingerprint,
          partnerFingerprint: cliFingerprint,
        });

        await chooseReceipts(id);
        await expectRefused(target, id, cliId);
        await commands.runCliSftpPartyCommand(cliId, [
          "config",
          "set",
          "signing.mode=none",
        ]);
        expect((await expectRerunCompletes(id, cliId)).receipt).toBeUndefined();
        expect((await stored(id)).exchangeFile.signing).toEqual({
          ...pinned,
          mode: "none",
        });
      },
      SETTING_TEST_TIMEOUT_MS,
    );

  sshTest(
    "as the inviter, signs with another key once a partner in the web app takes the re-invite, with the server, folder and relay as they were",
    async () => {
      const target = await startTarget();
      const { id, invitation } = await savedInviter(target);
      const partnerId = await savedAcceptor(
        target,
        await decodeInvitation(invitation),
        PARTNER_IDENTITY,
      );
      const partnerKey = await newKey(PARTNER_IDENTITY);
      const first = await newKey();
      await chooseReceipts(id, first);
      await chooseReceipts(partnerId, partnerKey);
      const runBoth = () => Promise.all([runSaved(id), runSaved(partnerId)]);
      await runBoth();

      const second = await newKey();
      await chooseReceipts(id, second);
      const { reinvite } = await reinviteManagedExchange(id);
      const change = {
        held: first.fingerprint,
        stated: second.fingerprint,
      };
      expect(
        await takePartnerReinvite(partnerId, reinvite.encoded),
      ).toMatchObject({ kind: "signing-change", ...change });
      expect(
        await takePartnerReinvite(partnerId, reinvite.encoded, {
          confirmedSigningChange: change,
        }),
      ).toMatchObject({
        kind: "taken",
        keptSettings: [],
        takenSettings: [],
        partnerPin: "replaced",
      });
      const [own, partner] = await runBoth();
      expect(own.receipt).toMatchObject({
        ownFingerprint: second.fingerprint,
        partnerFingerprint: partnerKey.fingerprint,
      });
      expect(partner.receipt).toMatchObject({
        ownFingerprint: partnerKey.fingerprint,
        partnerFingerprint: second.fingerprint,
      });
    },
    SETTING_TEST_TIMEOUT_MS,
  );
});
