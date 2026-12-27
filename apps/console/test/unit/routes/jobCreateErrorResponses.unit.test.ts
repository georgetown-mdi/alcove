import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  AcceptanceChoicesRefusedError,
  AcceptanceRefusedError,
  ConfigurationSaveBusyError,
  ConsoleShuttingDownError,
  ExchangeBusyError,
  HeldCredentialServerChangedError,
  InvitationMintBusyError,
  JobIntentUncomposableError,
  JobRendezvousRetainRequiredError,
  JobRendezvousUnavailableError,
  JobSftpCredentialConsoleOwnedError,
  MountedSigningIdentityMismatchError,
  OpenedConfigurationNotRunnableError,
  SftpUnavailableError,
  SignalingServerChangedError,
  SignalingServerUnavailableError,
  TermsApplyBusyError,
} from "@jobs/jobErrors";
import {
  NamedSigningIdentityChangedError,
  SigningIdentityLocationError,
} from "@jobs/signingIdentity";
import { JobInputNotFoundError } from "@jobs/workInputs";
import { MountedKeyFileRefusedError } from "@jobs/mountedKeyFile";
import { WorkingFolderFilesRefusedError } from "@jobs/workingFolderExchangeFiles";
import { ZeroSetupRemoteDirectoryError } from "@jobs/intentArgv";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as CreateRoute } from "../../../src/server/routes/index";
import { route as InvitationRoute } from "../../../src/server/routes/invitation";
import { route as SftpCredentialRoute } from "../../../src/server/routes/config/sftp-credential";
import { route as SftpRoute } from "../../../src/server/routes/sftp/index";

import {
  validIntent,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import type { JobManager } from "@jobs/jobManager";

const globals = globalThis as { jobManagerInstance?: JobManager };

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", tempDataRoot("create-error-responses"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  globals.jobManagerInstance = undefined;
});

async function createRefusedWith(
  error: unknown,
): Promise<{ status: number; body: string }> {
  globals.jobManagerInstance = {
    createJobWithFilesKept: () => Promise.reject(error),
  } as unknown as JobManager;
  const handlers = CreateRoute.handlers as Record<
    string,
    (ctx: { request: Request; params: Record<string, string> }) => unknown
  >;
  const response = (await handlers.POST({
    request: new Request("http://localhost/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost" },
      body: JSON.stringify(validIntent()),
    }),
    params: {},
  })) as Response;
  return { status: response.status, body: await response.text() };
}

const reason = (token: string): string => JSON.stringify({ reason: token });

describe("POST /api/jobs maps each create error to its answer", () => {
  test.each([
    ["busy", new ExchangeBusyError("job-1"), 409, '{"id":"job-1"}'],
    ["minting", new InvitationMintBusyError(), 409, ""],
    ["saving settings", new ConfigurationSaveBusyError(), 409, ""],
    ["applying terms", new TermsApplyBusyError(), 409, ""],
    ["shutting down", new ConsoleShuttingDownError(), 503, ""],
    [
      "remote directory",
      new ZeroSetupRemoteDirectoryError(),
      400,
      reason("sftp-url-directory"),
    ],
    [
      "console-owned credential",
      new JobSftpCredentialConsoleOwnedError(),
      400,
      reason("sftp-credential-console-file"),
    ],
    [
      "key file absent",
      new MountedKeyFileRefusedError("absent"),
      400,
      reason("mounted-key-file-absent"),
    ],
    [
      "key file invalid",
      new MountedKeyFileRefusedError("invalid"),
      400,
      reason("mounted-key-file-invalid"),
    ],
    [
      "key file newer",
      new MountedKeyFileRefusedError("newer"),
      400,
      reason("mounted-key-file-newer"),
    ],
    [
      "held credential for another server",
      new HeldCredentialServerChangedError({
        host: "sftp.elsewhere.example",
        port: 2222,
        username: "county",
      }),
      400,
      JSON.stringify({
        reason: "sftp-server-changed",
        server: {
          host: "sftp.elsewhere.example",
          port: 2222,
          username: "county",
        },
      }),
    ],
    [
      "signing identity mismatch",
      new MountedSigningIdentityMismatchError(),
      400,
      reason("mounted-signing-identity-mismatch"),
    ],
    [
      "opened configuration not runnable",
      new OpenedConfigurationNotRunnableError(),
      400,
      reason("opened-configuration-not-runnable"),
    ],
    [
      "working folder files present",
      new WorkingFolderFilesRefusedError("present"),
      400,
      reason("working-folder-configuration-present"),
    ],
    [
      "working folder files from a console exchange",
      new WorkingFolderFilesRefusedError("present", true),
      400,
      reason("working-folder-console-exchange"),
    ],
    [
      "working folder unwritable",
      new WorkingFolderFilesRefusedError("unwritable"),
      500,
      reason("working-folder-unwritable"),
    ],
    [
      "coordination server changed",
      new SignalingServerChangedError(),
      400,
      reason("coordination-server-changed"),
    ],
    [
      "uncomposable intent",
      new JobIntentUncomposableError("connection.path: too long"),
      400,
      '{"error":"connection.path: too long"}',
    ],
    ["input not found", new JobInputNotFoundError(), 400, ""],
    ["no shared folder", new JobRendezvousUnavailableError(), 400, ""],
    [
      "retain required",
      new JobRendezvousRetainRequiredError(),
      400,
      reason("rendezvous-retain-required"),
    ],
    ["no sftp connection", new SftpUnavailableError(), 400, ""],
    ["no coordination server", new SignalingServerUnavailableError(), 400, ""],
    [
      "acceptance refused",
      new AcceptanceRefusedError("the CLI wrote on stderr: expired"),
      400,
      JSON.stringify({
        reason: "acceptance-refused",
        cliMessage: "the CLI wrote on stderr: expired",
        filesKept: [],
      }),
    ],
    [
      "acceptance refused over files already in the working folder",
      new AcceptanceRefusedError(
        "the CLI wrote on stderr: refusing to overwrite existing file",
        [".alcove.key"],
      ),
      400,
      JSON.stringify({
        reason: "acceptance-refused",
        cliMessage:
          "the CLI wrote on stderr: refusing to overwrite existing file",
        filesKept: [".alcove.key"],
      }),
    ],
    [
      "acceptance choices refused",
      new AcceptanceChoicesRefusedError("connection.path: too long"),
      400,
      JSON.stringify({
        reason: "acceptance-choices-refused",
        detail: "connection.path: too long",
      }),
    ],
    [
      "signing identity location",
      new SigningIdentityLocationError("names nothing"),
      400,
      "",
    ],
    ["any other error", new Error("disk full at /data/x"), 500, ""],
    ["a thrown non-error", "disk full", 500, ""],
  ] as const)("%s", async (_label, error, status, body) => {
    expect(await createRefusedWith(error)).toEqual({ status, body });
  });
});

describe("POST /api/jobs/invitation answers a refused mint as the create does", () => {
  async function mintRefusedWith(
    error: unknown,
  ): Promise<{ status: number; body: string }> {
    globals.jobManagerInstance = {
      mintInvitation: () => Promise.reject(error),
    } as unknown as JobManager;
    const handlers = InvitationRoute.handlers as Record<
      string,
      (ctx: { request: Request; params: Record<string, string> }) => unknown
    >;
    const response = (await handlers.POST({
      request: new Request("http://localhost/api/jobs/invitation", {
        method: "POST",
        headers: { "content-type": "application/json", host: "localhost" },
        body: JSON.stringify(validWebrtcInvitationRequest()),
      }),
      params: {},
    })) as Response;
    return { status: response.status, body: await response.text() };
  }

  test.each([
    [
      "console-owned credential",
      new JobSftpCredentialConsoleOwnedError(),
      reason("sftp-credential-console-file"),
    ],
    [
      "retain required",
      new JobRendezvousRetainRequiredError(),
      reason("rendezvous-retain-required"),
    ],
    [
      "a named signing key alcove.yaml names no more",
      new NamedSigningIdentityChangedError(),
      JSON.stringify({
        error:
          "The alcove.yaml in your working folder no longer names the " +
          "signing key file this page read from it. Open the configuration " +
          "again, then try again.",
      }),
    ],
    [
      "a signing identity location that names nothing",
      new SigningIdentityLocationError("names nothing"),
      "",
    ],
  ] as const)("%s", async (_label, error, body) => {
    expect(await mintRefusedWith(error)).toEqual({ status: 400, body });
  });

  test.each([
    ["minting", new InvitationMintBusyError()],
    ["saving settings", new ConfigurationSaveBusyError()],
    ["applying terms", new TermsApplyBusyError()],
  ] as const)("%s is an empty 409", async (_label, error) => {
    expect(await mintRefusedWith(error)).toEqual({ status: 409, body: "" });
  });
});

describe("a pasted credential's PUT during shutdown is an empty 503", () => {
  test.each([
    ["/api/jobs/sftp", SftpRoute, "authorSftpServer"],
    [
      "/api/jobs/config/sftp-credential",
      SftpCredentialRoute,
      "supplyServerCredential",
    ],
  ] as const)("%s", async (url, route, method) => {
    globals.jobManagerInstance = {
      [method]: () => {
        throw new ConsoleShuttingDownError();
      },
    } as unknown as JobManager;
    const handlers = route.handlers as Record<
      string,
      (ctx: { request: Request; params: Record<string, string> }) => unknown
    >;
    const response = (await handlers.PUT({
      request: new Request(`http://localhost${url}`, {
        method: "PUT",
        headers: { "content-type": "application/json", host: "localhost" },
        body: "{}",
      }),
      params: {},
    })) as Response;
    expect({
      status: response.status,
      body: await response.text(),
    }).toEqual({ status: 503, body: "" });
  });
});
