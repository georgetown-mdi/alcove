import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";
import { waitFor } from "@alcove/testkit/waitFor";

import {
  bootSftpCredentialScratchDir,
  restartJobApi,
  useJobManager,
} from "@jobs/index";
import { JobManager } from "@jobs/jobManager";

import {
  STUB_CLI_PATH,
  TEST_HOST_KEY_FINGERPRINT,
  TEST_INVITATION_REFERENCE,
  TEST_SIGNALING_ADDRESS,
  openedConfigurationRun,
  testHeldInvitations,
  validIntent,
  validWebrtcInvitationRequest,
} from "../../utils/jobFixtures";

import { route as ConfigCheckRoute } from "../../../src/server/routes/config/check";
import { route as ConfigRoute } from "../../../src/server/routes/config";
import { route as CreateRoute } from "../../../src/server/routes/index";
import { route as EventsRoute } from "../../../src/server/routes/$jobId/events";
import { route as HeldRoute } from "../../../src/server/routes/invitation/held";
import { route as InputsRoute } from "../../../src/server/routes/inputs/index";
import { route as InvitationRoute } from "../../../src/server/routes/invitation";
import { route as JobRoute } from "../../../src/server/routes/$jobId/index";
import { route as ProfileRoute } from "../../../src/server/routes/inputs/profile";
import { route as RelayCheckRoute } from "../../../src/server/routes/relay-check";
import { route as SftpRoute } from "../../../src/server/routes/sftp/index";
import { route as SlotRoute } from "../../../src/server/routes/slot";
import { route as WebrtcRoute } from "../../../src/server/routes/webrtc";

import type { JobRouteDefinition } from "../../../src/server/jobRoute";

// A change of the working folder shuts one job manager down and starts
// another in the same process, so a request that took the first one can
// finish after the change. The first then answers nothing it holds and
// changes nothing the second shares.

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

let first: string;
let second: string;
let credentials: string;

function forgetJobApi(): void {
  globalThis.jobManagerInstance = undefined;
  globalThis.jobSftpCredentialScratchDir = undefined;
  globalThis.jobRendezvousProvisioning = undefined;
  globalThis.jobInputDirConfig = undefined;
  globalThis.jobSecretsDirConfig = undefined;
}

beforeEach(() => {
  forgetJobApi();
  first = scratchDir("in-flight-first");
  second = scratchDir("in-flight-second");
  credentials = scratchDir("in-flight-credentials");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", first);
  vi.stubEnv("JOB_SFTP_CREDENTIAL_DIR", credentials);
  for (const name of ["JOB_INPUT_DIR", "JOB_RENDEZVOUS_DIR", "JOB_SECRETS_DIR"])
    vi.stubEnv(name, undefined);
  bootSftpCredentialScratchDir();
});

afterEach(async () => {
  await globalThis.jobManagerInstance?.shutdown();
  forgetJobApi();
  vi.unstubAllEnvs();
  removeScratchDirs();
});

/** The first folder's manager, as the one the routes reach. */
function serveFirst(
  options: Partial<ConstructorParameters<typeof JobManager>[0]> = {},
): JobManager {
  const manager = new JobManager({
    dataRoot: first,
    binaryPath: STUB_CLI_PATH,
    credentialScratchDir: globalThis.jobSftpCredentialScratchDir,
    ...options,
  });
  globalThis.jobManagerInstance = manager;
  return manager;
}

/** A manager running an exchange that stays up until signalled. */
async function serveFirstRunning(): Promise<{
  manager: JobManager;
  id: string;
}> {
  const readyFile = path.join(scratchDir("in-flight-ready"), "ready");
  const manager = serveFirst({
    childEnv: {
      STUB_FD3_EVENTS: "[]",
      STUB_DELAY_MS: "30000",
      STUB_READY_FILE: readyFile,
    },
  });
  const id = await manager.createJob(
    openedConfigurationRun(first, validIntent(), {
      sharedFolder: scratchDir("in-flight-shared"),
    }),
  );
  await waitFor(() => fs.existsSync(readyFile));
  return { manager, id };
}

function call(
  route: JobRouteDefinition,
  method: "GET" | "POST" | "PUT" | "DELETE",
  init: RequestInit & { duplex?: "half" } = {},
  params: Record<string, string> = {},
  query = "",
): Promise<Response> {
  const request = new Request(
    `http://localhost${route.path.replace("$jobId", params.jobId)}${query}`,
    {
      ...init,
      method,
      headers: { host: "localhost", "content-type": "application/json" },
    },
  );
  return Promise.resolve(route.handlers[method]!({ request, params }));
}

/** The answer to a request the server takes before a change of folder and
 * whose body arrives once the change is made, after `beforeBody`. */
async function answeredAcrossChange(
  route: JobRouteDefinition,
  method: "POST" | "PUT",
  body: unknown,
  beforeBody: () => void = () => undefined,
): Promise<Response> {
  let send = (): void => undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      send = () => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
        controller.close();
      };
    },
  });
  const answer = call(route, method, { body: stream, duplex: "half" });
  await restartJobApi(second);
  beforeBody();
  send();
  return answer;
}

describe("a request whose body arrives after a change of folder", () => {
  test("to create an exchange is a 503, though the first folder's slot is occupied", async () => {
    await serveFirstRunning();

    const answer = await answeredAcrossChange(
      CreateRoute,
      "POST",
      validIntent(),
    );

    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("");
  });

  test("to mint an invitation is a 503, though the first folder's slot is occupied", async () => {
    await serveFirstRunning();

    const answer = await answeredAcrossChange(
      InvitationRoute,
      "POST",
      validWebrtcInvitationRequest(),
    );

    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("");
  });

  test("for an invitation the first folder held is a 503", async () => {
    serveFirst({ heldInvitations: testHeldInvitations() });

    const answer = await answeredAcrossChange(HeldRoute, "POST", {
      invitationReference: TEST_INVITATION_REFERENCE,
    });

    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("");
  });

  test("to set a coordination server is a 503", async () => {
    serveFirst();

    const answer = await answeredAcrossChange(WebrtcRoute, "PUT", {
      address: TEST_SIGNALING_ADDRESS,
    });

    expect(answer.status).toBe(503);
    expect(useJobManager()!.signalingServerProjection()).toBeNull();
  });

  test("to save settings leaves the credential pasted on the new folder", async () => {
    serveFirst();
    let pasted: Array<string> = [];

    const answer = await answeredAcrossChange(ConfigRoute, "POST", {}, () => {
      useJobManager()!.authorSftpServer({
        host: "sftp.example.org",
        username: "linkage",
        path: "/exchange",
        hostKeyFingerprint: TEST_HOST_KEY_FINGERPRINT,
        credential: { kind: "raw", value: "s3cret", credType: "password" },
      });
      pasted = fs.readdirSync(credentials);
    });

    expect(answer.status).toBe(503);
    expect(pasted).toHaveLength(1);
    expect(fs.readdirSync(credentials)).toEqual(pasted);
  });
});

/** A stand-in for the CLI that writes its pid and stays up, for long enough
 * that a test which fails to stop it still sees it running. */
function lingeringCli(): { binaryPath: string; pidFile: string } {
  const dir = scratchDir("in-flight-stub");
  const binaryPath = path.join(dir, "stub.cjs");
  const pidFile = path.join(dir, "pid");
  fs.writeFileSync(
    binaryPath,
    `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setTimeout(() => process.exit(1), 20_000);
`,
  );
  return { binaryPath, pidFile };
}

function processRuns(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("a change of folder while a request is being answered", () => {
  test("stops a running alcove check and waits for it", async () => {
    const { binaryPath, pidFile } = lingeringCli();
    fs.writeFileSync(path.join(first, "alcove.yaml"), "connection: {}\n");
    serveFirst({ binaryPath });
    const answer = call(ConfigCheckRoute, "GET");
    await waitFor(
      () => fs.existsSync(pidFile) && fs.readFileSync(pidFile).length > 0,
    );
    const pid = Number(fs.readFileSync(pidFile, "utf8"));

    await restartJobApi(second);

    expect(processRuns(pid)).toBe(false);
    expect((await answer).status).toBe(503);
  });

  test("gives an open event stream the stopped exchange's last event", async () => {
    const { id } = await serveFirstRunning();
    const stream = await call(EventsRoute, "GET", {}, { jobId: id });
    const events = stream.text();

    await restartJobApi(second);

    expect(await events).toContain('"cancelled":true');
  });
});

describe("while the job API is stopping", () => {
  const ID = "00000000-0000-4000-8000-000000000000";

  test.each([
    ["the slot", SlotRoute, "GET", {}, ""],
    ["a job's status", JobRoute, "GET", { jobId: ID }, ""],
    ["a delete", JobRoute, "DELETE", { jobId: ID }, ""],
    ["the SFTP connection", SftpRoute, "GET", {}, ""],
    ["forgetting the SFTP connection", SftpRoute, "DELETE", {}, ""],
    ["the coordination server", WebrtcRoute, "GET", {}, ""],
    ["the configuration", ConfigRoute, "GET", {}, ""],
    ["the relay check offer", RelayCheckRoute, "GET", {}, ""],
    ["the input listing", InputsRoute, "GET", {}, ""],
    ["an input's profile", ProfileRoute, "GET", {}, "?name=a.csv"],
  ] as const)("%s is a 503", async (_name, route, method, params, query) => {
    await serveFirst().shutdown();

    const answer = await call(route, method, {}, params, query);

    expect(answer.status).toBe(503);
    expect(await answer.text()).toBe("");
  });
});
