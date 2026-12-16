import fs from "node:fs";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { JobManager } from "@jobs/jobManager";
import { parseHandoff } from "@psi/managed/recurringHandoff";

import { route as HandoffRoute } from "../../../server/console/routes/$jobId/handoff";

import { STUB_CLI_PATH, tempDataRoot } from "../../utils/jobFixtures";

import type { JobHandoff } from "@jobContract/jobHandoff";

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const JOB_ID = "11111111-1111-4111-8111-111111111111";

const LAUNCHER_VARIABLES = [
  "JOB_LAUNCHER_PATH",
  "JOB_DATA_ROOT_HOST_PATH",
  "JOB_INPUT_DIR_HOST_PATH",
  "JOB_RENDEZVOUS_DIR_HOST_PATH",
  "JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH",
  "JOB_LAUNCHER_NETWORK_SHARE",
  "JOB_LAUNCHER_VOLUME_NAME",
];

const WORKING_FOLDER_HANDOFF: JobHandoff = {
  mode: "exchange",
  channel: "filedrop",
  usedKeyFile: true,
  keyFileBesideConfiguration: true,
  credentialPasted: false,
  usedSigningIdentity: false,
  pathsAsRead: { credential: false, sharedDirectory: false, signing: false },
  bindPaths: [],
  template: {
    kind: "workingFolder",
    argv: [
      "alcove",
      "exchange",
      "--log-file=exchange.log",
      "clients.csv",
      "./",
    ],
  },
};

const roots: Array<string> = [];

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  for (const variable of LAUNCHER_VARIABLES) vi.stubEnv(variable, "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  const seeded = (globalThis as { jobManagerInstance?: JobManager })
    .jobManagerInstance;
  seeded?.shutdown();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

/** Turn the API on and seed a manager whose hand-off for {@link JOB_ID} is
 * `handoff`. */
function seedConsole(handoff: JobHandoff): void {
  const dataRoot = tempDataRoot("handoff-launcher");
  roots.push(dataRoot);
  fs.mkdirSync(dataRoot, { recursive: true });
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  const manager = new JobManager({ dataRoot, binaryPath: STUB_CLI_PATH });
  vi.spyOn(manager, "getJobHandoff").mockImplementation((id) =>
    id === JOB_ID ? handoff : null,
  );
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
}

async function getHandoff(): Promise<Response> {
  const handler = (HandoffRoute.handlers as Record<string, Handler>).GET;
  return (await handler({
    request: new Request(`http://localhost/api/jobs/${JOB_ID}/handoff`, {
      headers: { host: "localhost" },
    }),
    params: { jobId: JOB_ID },
  })) as Response;
}

describe("GET /api/jobs/:jobId/handoff names the launcher", () => {
  test("adds the launcher and the folders it passed", async () => {
    seedConsole(WORKING_FOLDER_HANDOFF);
    vi.stubEnv("JOB_LAUNCHER_PATH", "/opt/alcove/start-alcove.sh");
    vi.stubEnv("JOB_DATA_ROOT_HOST_PATH", "/home/dana/work");
    vi.stubEnv("JOB_RENDEZVOUS_DIR_HOST_PATH", "/home/dana/shared");
    const handoff = parseHandoff(await (await getHandoff()).json());
    expect(handoff?.launcher).toEqual({
      platform: "posix",
      launcherPath: "/opt/alcove/start-alcove.sh",
      dataRoot: "/home/dana/work",
      rendezvousDir: "/home/dana/shared",
      networkShare: false,
    });
  });

  test("passes the Windows launcher's volume name through to the hand-off", async () => {
    seedConsole(WORKING_FOLDER_HANDOFF);
    vi.stubEnv("JOB_LAUNCHER_PATH", "C:\\alcove\\Start-Alcove.ps1");
    vi.stubEnv("JOB_DATA_ROOT_HOST_PATH", "C:\\alcove\\work");
    vi.stubEnv("JOB_RENDEZVOUS_DIR_HOST_PATH", "\\\\fs-04\\exchange\\in");
    vi.stubEnv("JOB_LAUNCHER_NETWORK_SHARE", "1");
    vi.stubEnv("JOB_LAUNCHER_VOLUME_NAME", "alcove-two");
    const handoff = parseHandoff(await (await getHandoff()).json());
    expect(handoff?.launcher).toEqual({
      platform: "windows",
      launcherPath: "C:\\alcove\\Start-Alcove.ps1",
      dataRoot: "C:\\alcove\\work",
      rendezvousDir: "\\\\fs-04\\exchange\\in",
      networkShare: true,
      volumeName: "alcove-two",
    });
  });

  test("adds nothing on a console started by hand", async () => {
    seedConsole(WORKING_FOLDER_HANDOFF);
    const body = await (await getHandoff()).json();
    expect(body).toEqual(WORKING_FOLDER_HANDOFF);
  });

  test("adds nothing to a template other than the working folder's", async () => {
    seedConsole({
      ...WORKING_FOLDER_HANDOFF,
      mode: "zeroSetup",
      template: { kind: "command", argv: ["alcove", "a.csv", "./"] },
    });
    vi.stubEnv("JOB_LAUNCHER_PATH", "/opt/alcove/start-alcove.sh");
    vi.stubEnv("JOB_DATA_ROOT_HOST_PATH", "/home/dana/work");
    const body = await (await getHandoff()).text();
    expect(body).not.toContain("/home/dana");
  });
});
