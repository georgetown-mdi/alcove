import fs from "node:fs";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { JobManager } from "@jobs/jobManager";
import { acceptKitEndpointForRendezvous } from "@console/filedropRendezvousChoice";
import { buildAcceptKit } from "@exchange/acceptKit";
import { parseHandoff } from "@psi/managed/recurringHandoff";

import { route as HandoffRoute } from "../../../server/console/routes/$jobId/handoff";
import { route as ImageRoute } from "../../../server/console/routes/image";
import { route as RendezvousRoute } from "../../../server/console/routes/rendezvous";

import { STUB_CLI_PATH, tempDataRoot } from "../../utils/jobFixtures";

import type { JobHandoff } from "@jobContract/jobHandoff";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const JOB_ID = "11111111-1111-4111-8111-111111111111";

/** Host paths no container path or folder name can contain. */
const HOST_PATHS = {
  JOB_DATA_ROOT_HOST_PATH: "/host-only/work",
  JOB_INPUT_DIR_HOST_PATH: "/host-only/input",
  JOB_RENDEZVOUS_DIR_HOST_PATH: "/host-only/share",
  JOB_SECRETS_DIR_HOST_PATH: "/host-only/secrets",
};

const WORKING_FOLDER_HANDOFF: JobHandoff = {
  mode: "exchange",
  channel: "webrtc",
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
  vi.stubEnv("JOB_IMAGE_REGISTRY", "");
  for (const variable of [
    ...Object.keys(HOST_PATHS),
    "JOB_RENDEZVOUS_OUTBOUND_DIR_HOST_PATH",
    "JOB_INPUT_DIR",
    "JOB_RENDEZVOUS_OUTBOUND_DIR",
    "JOB_SECRETS_DIR",
  ])
    vi.stubEnv(variable, "");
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

/** A directory removed after the test. */
function directory(label: string): string {
  const root = tempDataRoot(label);
  roots.push(root);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

/** Turn the API on over a data root, a shared folder, an input folder and a
 * secrets folder, and seed a manager whose hand-off for {@link JOB_ID} is
 * `handoff`. */
function seedConsole(handoff: JobHandoff): {
  dataRoot: string;
  shared: string;
} {
  const dataRoot = directory("same-machine-data");
  const shared = directory("same-machine-share");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  vi.stubEnv("JOB_RENDEZVOUS_DIR", shared);
  vi.stubEnv("JOB_INPUT_DIR", directory("same-machine-input"));
  vi.stubEnv("JOB_SECRETS_DIR", directory("same-machine-secrets"));
  const manager = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    jobRendezvousDir: shared,
  });
  vi.spyOn(manager, "getJobHandoff").mockImplementation((id) =>
    id === JOB_ID ? handoff : null,
  );
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  return { dataRoot, shared };
}

function setHostPaths(): void {
  for (const [variable, value] of Object.entries(HOST_PATHS))
    vi.stubEnv(variable, value);
}

async function get(
  route: { handlers: unknown },
  url: string,
  params: Record<string, string> = {},
): Promise<Response> {
  const handler = (route.handlers as Record<string, Handler>).GET;
  return (await handler({
    request: new Request(url, { headers: { host: "localhost" } }),
    params,
  })) as Response;
}

const getHandoff = () =>
  get(HandoffRoute, `http://localhost/api/jobs/${JOB_ID}/handoff`, {
    jobId: JOB_ID,
  });

describe("the hand-off's same-machine commands", () => {
  test("name the host paths the launcher passed", async () => {
    const { dataRoot } = seedConsole(WORKING_FOLDER_HANDOFF);
    setHostPaths();
    const handoff = parseHandoff(await (await getHandoff()).json());
    const run = handoff?.sameMachine?.posix?.runCommand ?? "";
    expect(handoff?.sameMachine?.windows).toBeUndefined();
    expect(handoff?.sameMachine?.placeholders).toEqual([]);
    expect(handoff?.sameMachine?.inputFolder).toBe(true);
    expect(run).toContain(`src=/host-only/work,dst=${dataRoot}`);
    expect(run).toContain("src=/host-only/input,");
    expect(run).toContain("src=/host-only/share,");
    expect(run).toContain("src=/host-only/secrets,");
    expect(run).toContain(" docker.io/gumdi/alcove");
  });

  test("show placeholders where the launcher passed none", async () => {
    seedConsole(WORKING_FOLDER_HANDOFF);
    const body = await (await getHandoff()).text();
    expect(body).not.toContain("/host-only");
    const lines = parseHandoff(JSON.parse(body))?.sameMachine;
    expect(lines?.posix?.runCommand).toContain(
      "src=/path/to/your/working-folder,",
    );
    expect(lines?.windows?.runCommand).toContain(
      "src=C:\\path\\to\\your\\working-folder,",
    );
    expect(lines?.placeholders).toContain("/path/to/your/working-folder");
  });

  test("make the body malformed where they are not lines of text", () => {
    const lines = {
      posix: {
        runCommand: "docker run",
        cronLine: "0 2 * * * docker run",
        podmanRunCommand: "podman run",
        podmanCronLine: "0 2 * * * podman run",
      },
      placeholders: [],
      volumes: ["alcove-sync"],
      inputFolder: false,
    };
    const withCredential = {
      ...lines,
      credential: {
        settings: ["connection.server.password"],
        secretsFolder: "/run/secrets",
      },
    };
    expect(
      parseHandoff({ ...WORKING_FOLDER_HANDOFF, sameMachine: lines })
        ?.sameMachine,
    ).toEqual(lines);
    expect(
      parseHandoff({ ...WORKING_FOLDER_HANDOFF, sameMachine: withCredential })
        ?.sameMachine,
    ).toEqual(withCredential);
    for (const sameMachine of [
      { ...lines, posix: { ...lines.posix, cronLine: 1 } },
      { placeholders: [], volumes: [], inputFolder: false },
      { ...lines, placeholders: [1] },
      { ...lines, volumes: undefined },
      { ...lines, volumes: [1] },
      { ...lines, inputFolder: "yes" },
      { ...lines, credential: { settings: "connection.server.password" } },
      { ...lines, credential: { settings: [], secretsFolder: 1 } },
      null,
    ])
      expect(
        parseHandoff({ ...WORKING_FOLDER_HANDOFF, sameMachine }),
      ).toBeNull();
  });

  test("name the step a credential outside every mount needs, keeping the lines", async () => {
    seedConsole({ ...WORKING_FOLDER_HANDOFF, channel: "sftp" });
    setHostPaths();
    const manager = (globalThis as { jobManagerInstance?: JobManager })
      .jobManagerInstance!;
    vi.spyOn(manager, "getJobHandoffCredentialFiles").mockImplementation(
      (id) =>
        id === JOB_ID
          ? [{ field: "privateKey", path: "/elsewhere/id_ed25519" }]
          : [],
    );
    const lines = parseHandoff(await (await getHandoff()).json())?.sameMachine;
    expect(lines?.posix?.runCommand).toContain("src=/host-only/work,");
    expect(lines?.credential?.settings).toEqual([
      "connection.server.private_key",
    ]);
    expect(lines?.credential?.secretsFolder).toBeDefined();
  });

  test("are absent from any other template", async () => {
    seedConsole({
      ...WORKING_FOLDER_HANDOFF,
      template: {
        kind: "config",
        yaml: "version: 1\n",
        argv: WORKING_FOLDER_HANDOFF.template.argv,
      },
    });
    setHostPaths();
    const body = await (await getHandoff()).text();
    expect(body).not.toContain("sameMachine");
    expect(body).not.toContain("/host-only");
  });
});

describe("the host paths stay out of what reaches the partner", () => {
  test("the rendezvous report, the accept kit built from it, and the image report hold none", async () => {
    const { shared } = seedConsole(WORKING_FOLDER_HANDOFF);
    setHostPaths();
    vi.stubEnv("JOB_RENDEZVOUS_NAME", "agency-a-agency-b");
    const report = await (
      await get(RendezvousRoute, "http://localhost/api/jobs/rendezvous")
    ).text();
    expect(report).not.toContain("/host-only");
    expect(report).not.toContain(shared);
    const endpoint = acceptKitEndpointForRendezvous(
      JSON.parse(report) as JobRendezvousConfig,
    );
    if (endpoint === undefined) throw new Error("no accept kit endpoint");
    const sheet = buildAcceptKit({
      endpoint,
      retainFiles: false,
      locklessRendezvous: false,
    });
    expect(sheet).toContain("agency-a-agency-b");
    expect(sheet).not.toContain("/host-only");
    expect(sheet).not.toContain(shared);
    const image = await (
      await get(ImageRoute, "http://localhost/api/jobs/image")
    ).text();
    expect(image).not.toContain("/host-only");
  });
});
