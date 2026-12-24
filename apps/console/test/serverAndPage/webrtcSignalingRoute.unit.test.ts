import { createServer } from "node:http";
import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { DISPLAY_TRUNCATION_MARKER } from "@alcove/untrusted-text/sanitizeForDisplay";
import { WEB_APP_ADDRESS_REFUSED } from "@alcove/core/webAppSignaling";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import {
  SIGNALING_ADDRESS_CREDENTIALS_REFUSED,
  SIGNALING_ADDRESS_SCHEME_REFUSED,
  SIGNALING_UNENCRYPTED_WARNING,
} from "@jobs/signalingServer";
import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";
import { consoleInvitationMintAlert } from "@console/consoleInvitationModel";

import { tempDataRoot } from "@alcove/testkit/scratchDirs";

import { route as CreateRoute } from "../../src/server/routes/index";
import { route as InvitationRoute } from "../../src/server/routes/invitation";
import { route as JobRoute } from "../../src/server/routes/$jobId/index";
import { route as WebrtcRoute } from "../../src/server/routes/webrtc";

import {
  OTHER_INVITATION_REFERENCE,
  STUB_CLI_PATH,
  TEST_INVITATION_REFERENCE,
  TEST_SIGNALING_ADDRESS,
  TEST_SIGNALING_SERVER,
  VALID_SHARED_SECRET,
  acceptStubEnv,
  acceptedConfigDocument,
  awaitChildSettled,
  inviteInputDir,
  inviteStubEnv,
  testHeldInvitations,
  validWebrtcAcceptanceIntent,
  validWebrtcIntent,
  validWebrtcInvitationRequest,
} from "../utils/jobFixtures";

import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** The relay an accepted invitation names. */
const INVITATION_RELAY = {
  turn: ["turn:relay.test:3478?transport=udp"],
  stun: ["stun:relay.test:3478"],
};

/** A relay other than {@link INVITATION_RELAY}. */
const OTHER_RELAY = { turn: ["turn:other.test"] };

/** The relay the operator sets for this console's own invitations. */
const OWN_RELAY = {
  turn: ["turns:own-relay.test:443?transport=tcp"],
  relayRegistrar: {
    url: "https://registrar.own-relay.test",
    exchangeId: "q3-linkage-7f2c",
  },
};

/** The WebSocket relay the operator sets beside {@link OWN_RELAY}. */
const OWN_WEBSOCKET_RELAY = "wss://own-relay.test/relay";

type Handler = (ctx: {
  request: Request;
  params: Record<string, string>;
}) => unknown;

const roots: Array<string> = [];
const servers: Array<() => Promise<void>> = [];

beforeEach(() => {
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  const seeded = (globalThis as { jobManagerInstance?: JobManager })
    .jobManagerInstance;
  await seeded?.shutdown();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
  for (const close of servers.splice(0)) await close();
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

/** Seed the global manager the routes use, pointed at the stub CLI, which by
 * default waits without reaching a handshake. */
function seedManager(
  childEnv: Record<string, string> = {
    STUB_FD3_EVENTS: JSON.stringify([]),
    STUB_DELAY_MS: "5000",
  },
  jobInputDir?: string,
): { manager: JobManager; root: string } {
  const root = tempDataRoot("routes-webrtc");
  roots.push(root);
  fs.mkdirSync(root, { recursive: true });
  vi.stubEnv("JOB_DATA_ROOT", root);
  const manager = new JobManager({
    dataRoot: root,
    binaryPath: STUB_CLI_PATH,
    heldInvitations: testHeldInvitations(),
    childEnv,
    ...(jobInputDir !== undefined ? { jobInputDir } : {}),
  });
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    manager;
  return { manager, root };
}

function handler(
  route: { handlers: unknown },
  method: "GET" | "PUT" | "DELETE" | "POST",
): Handler {
  return (route.handlers as Record<string, Handler>)[method];
}

function request(url: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost");
  return new Request(url, { ...init, headers });
}

async function putWebrtc(body: unknown): Promise<Response> {
  return (await handler(
    WebrtcRoute,
    "PUT",
  )({
    request: request("http://localhost/api/jobs/webrtc", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: {},
  })) as Response;
}

async function getWebrtc(): Promise<unknown> {
  const response = (await handler(
    WebrtcRoute,
    "GET",
  )({
    request: request("http://localhost/api/jobs/webrtc"),
    params: {},
  })) as Response;
  return response.json();
}

async function deleteWebrtc(): Promise<Response> {
  return (await handler(
    WebrtcRoute,
    "DELETE",
  )({
    request: request("http://localhost/api/jobs/webrtc", { method: "DELETE" }),
    params: {},
  })) as Response;
}

async function postJob(body: unknown): Promise<Response> {
  return (await handler(
    CreateRoute,
    "POST",
  )({
    request: request("http://localhost/api/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: {},
  })) as Response;
}

async function postInvitation(body: unknown): Promise<Response> {
  return (await handler(
    InvitationRoute,
    "POST",
  )({
    request: request("http://localhost/api/jobs/invitation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: {},
  })) as Response;
}

/** Seed a manager whose stub CLI mints an invitation over the mounted input
 * the request names. */
async function seedMinting(
  env?: Record<string, string>,
): Promise<{ manager: JobManager; root: string }> {
  const inputs = inviteInputDir((label) => {
    const dir = tempDataRoot(label);
    roots.push(dir);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  });
  return seedManager(env ?? (await inviteStubEnv()), inputs);
}

/** Seed a manager whose stub CLI accepts an invitation, writing the files
 * `accepted` describes, over the mounted input, then runs as `childEnv`
 * says: by default waiting without reaching a handshake. */
/** The stub environment of an accepted run that holds the slot. */
const ACCEPTED_RUN_ENV = {
  STUB_FD3_EVENTS: JSON.stringify([]),
  STUB_DELAY_MS: "5000",
};

/** A path in a directory of its own for the stub's `config set` record. */
function configSetRecordPath(): string {
  const dir = tempDataRoot("config-set-record");
  roots.push(dir);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "set.json");
}

/** The argv the stub's last `config set` ran with, after the binary. */
function configSetArgvIn(record: string): Array<string> {
  return (
    JSON.parse(fs.readFileSync(record, "utf8")) as { argv: Array<string> }
  ).argv;
}

function seedAccepting(
  accepted: Parameters<typeof acceptStubEnv>[0] = {},
  childEnv: Record<string, string> = ACCEPTED_RUN_ENV,
): { manager: JobManager; root: string } {
  const inputs = inviteInputDir((label) => {
    const dir = tempDataRoot(label);
    roots.push(dir);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  });
  return seedManager({ ...acceptStubEnv(accepted), ...childEnv }, inputs);
}

/** A loopback web app answering every request with `answer`; resolves to its
 * address. */
async function webApp(
  answer: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<string> {
  const server = createServer(answer);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  servers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

function publishing(signalingServer: string) {
  return (_request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ signaling_server: signalingServer }));
  };
}

describe("PUT/GET/DELETE /api/jobs/webrtc (the coordination server)", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await putWebrtc({ address: "wss://peers.test/psi" })).status).toBe(
      404,
    );
  });

  test("authors a wss:// server that GET then reports", async () => {
    seedManager();
    expect(await getWebrtc()).toEqual({ configured: false });
    const put = await putWebrtc({ address: " wss://peers.test:8443/psi " });
    const expected = {
      configured: true,
      host: "peers.test",
      port: 8443,
      path: "/psi/",
      secure: true,
      warnings: [],
    };
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual(expected);
    expect(await getWebrtc()).toEqual(expected);

    expect((await deleteWebrtc()).status).toBe(204);
    expect(await getWebrtc()).toEqual({ configured: false });
  });

  test("admits a ws:// server with the unencrypted warning", async () => {
    seedManager();
    const put = await putWebrtc({ address: "ws://127.0.0.1:9000/api/" });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({
      host: "127.0.0.1",
      port: 9000,
      secure: false,
      warnings: [SIGNALING_UNENCRYPTED_WARNING],
    });
  });

  test("refuses credentials in the address without echoing them", async () => {
    seedManager();
    for (const address of [
      "wss://operator:hunter2@peers.test/psi",
      "https://operator:hunter2@app.test/",
    ]) {
      const put = await putWebrtc({ address });
      expect(put.status).toBe(400);
      const text = await put.text();
      expect(text).not.toContain("hunter2");
      expect(JSON.parse(text)).toEqual({
        error: SIGNALING_ADDRESS_CREDENTIALS_REFUSED,
      });
    }
    expect(await getWebrtc()).toEqual({ configured: false });
  });

  test.each([
    [
      "another scheme",
      "sftp://peers.test/psi",
      SIGNALING_ADDRESS_SCHEME_REFUSED,
    ],
    ["no URL", "peers.test/psi", SIGNALING_ADDRESS_SCHEME_REFUSED],
    ["a query", "wss://peers.test/psi?key=x", /no query, fragment/],
    ["a percent-escape", "wss://peers.test/p%2Fsi", /percent-escape/],
    ["port 0", "wss://peers.test:0/psi", /port 0/],
    ["a web app path", "https://app.test/accept", WEB_APP_ADDRESS_REFUSED],
    ["a web app fragment", "https://app.test/#token", WEB_APP_ADDRESS_REFUSED],
  ])("refuses %s, keeping the authored server", async (_, address, error) => {
    seedManager();
    await putWebrtc({ address: "wss://kept.test/psi" });
    const put = await putWebrtc({ address });
    expect(put.status).toBe(400);
    const body = (await put.json()) as { error: string };
    if (typeof error === "string") expect(body.error).toBe(error);
    else expect(body.error).toMatch(error);
    expect(await getWebrtc()).toMatchObject({ host: "kept.test" });
  });

  test("refuses a body that is not exactly { address }", async () => {
    seedManager();
    for (const body of [
      { address: "wss://peers.test/psi", host: "elsewhere.test" },
      { host: "peers.test" },
      { address: "wss://peers.test/" + "a".repeat(2048) },
    ])
      expect((await putWebrtc(body)).status).toBe(400);
  });

  test("holds an accepted invitation's relay beside the server, and a later PUT without one drops it", async () => {
    seedManager();
    const put = await putWebrtc({
      address: "wss://peers.test/psi",
      invitationRelay: INVITATION_RELAY,
    });
    expect(put.status).toBe(200);
    expect(await getWebrtc()).toMatchObject({
      host: "peers.test",
      invitationRelay: INVITATION_RELAY,
    });
    expect((await putWebrtc({ address: "wss://peers.test/psi" })).status).toBe(
      200,
    );
    expect(await getWebrtc()).not.toHaveProperty("invitationRelay");
  });

  test("holds the console's own relay beside the server, and a later PUT without one drops it", async () => {
    seedManager();
    const put = await putWebrtc({
      address: "wss://peers.test/psi",
      ownRelay: OWN_RELAY,
    });
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ ownRelay: OWN_RELAY });
    expect(await getWebrtc()).toMatchObject({
      host: "peers.test",
      ownRelay: OWN_RELAY,
    });
    expect((await putWebrtc({ address: "wss://peers.test/psi" })).status).toBe(
      200,
    );
    expect(await getWebrtc()).not.toHaveProperty("ownRelay");
  });

  test.each([
    ["beside turn urls and a registrar", { ...OWN_RELAY }],
    ["alone", {}],
  ])("holds the console's own WebSocket relay %s", async (_, beside) => {
    seedManager();
    const ownRelay = { ...beside, websocket: OWN_WEBSOCKET_RELAY };
    const put = await putWebrtc({
      address: "wss://peers.test/psi",
      ownRelay: { ...ownRelay, websocket: `  ${OWN_WEBSOCKET_RELAY} ` },
    });
    expect(put.status).toBe(200);
    expect(await getWebrtc()).toMatchObject({ ownRelay });
  });

  test("admits each turn url scheme and transport core's rule admits", async () => {
    seedManager();
    const turn = [
      "turn:relay.test",
      "turn:relay.test:3478?transport=udp",
      "turns:relay.test:443?transport=tcp",
      "  turns:padded.test:5349  ",
    ];
    expect(
      (await putWebrtc({ address: "wss://peers.test/psi", ownRelay: { turn } }))
        .status,
    ).toBe(200);
    expect(await getWebrtc()).toMatchObject({
      ownRelay: {
        turn: [
          "turn:relay.test",
          "turn:relay.test:3478?transport=udp",
          "turns:relay.test:443?transport=tcp",
          "turns:padded.test:5349",
        ],
      },
    });
  });

  test.each([
    ["a url that is not turn:", { turn: ["stun:relay.test:3478"] }, /turn:/],
    ["an https url", { turn: ["https://relay.test/"] }, /turn:/],
    [
      "a user before the host",
      { turn: ["turn:user:pass@relay.test"] },
      /names a user before its host/,
    ],
    [
      "a credential in the query",
      { turn: ["turn:relay.test?password=secret"] },
      /no query parameter other than transport/,
    ],
    [
      "udp on a turns: url",
      { turn: ["turns:relay.test?transport=udp"] },
      /tcp/,
    ],
    [
      "an entry holding a credential",
      {
        turn: [{ url: "turn:relay.test", username: "u", credential: "secret" }],
      },
      /The relay is refused/,
    ],
    [
      "a credential beside the urls",
      { ...OWN_RELAY, credential: "secret" },
      /has no key credential/,
    ],
    ["an empty list", { turn: [] }, /names no turn url/],
    ["no url at all", {}, /names no turn or websocket url/],
    [
      "a websocket url that is not wss://",
      { websocket: "ws://own-relay.test/relay" },
      /websocket url must be a wss:\/\//,
    ],
    [
      "a websocket url naming a user",
      { websocket: "wss://county:secret@own-relay.test/relay" },
      /websocket url names a user/,
    ],
    [
      "a registrar beside a websocket url alone",
      {
        websocket: "wss://own-relay.test/relay",
        relayRegistrar: OWN_RELAY.relayRegistrar,
      },
      /registrar .* requires a turn url/,
    ],
    [
      "more urls than an invitation names",
      { turn: Array.from({ length: 9 }, (_, i) => `turn:r${i}.test`) },
      /more than 8/,
    ],
    [
      "a registrar that is not https",
      {
        turn: ["turn:relay.test"],
        relayRegistrar: { url: "http://reg.test", exchangeId: "x1" },
      },
      /relay_registrar\.url must be an https/,
    ],
  ])(
    "refuses an own relay with %s, naming the rule and not the url",
    async (_, ownRelay, rule) => {
      seedManager();
      const response = await putWebrtc({
        address: "wss://peers.test/psi",
        ownRelay,
      });
      expect(response.status).toBe(400);
      const { error } = (await response.json()) as { error: string };
      expect(error).toMatch(rule);
      expect(error).not.toContain("secret");
      expect(error).not.toContain("pass@");
      expect(await getWebrtc()).toEqual({ configured: false });
    },
  );

  test.each([
    ["an empty relay", {}],
    ["a relay credential", { ...INVITATION_RELAY, username: "u" }],
    ["a url that is not turn:", { turn: ["https://relay.test/"] }],
    ["an empty list", { turn: [] }],
  ])("refuses an invitation relay with %s", async (_, invitationRelay) => {
    seedManager();
    expect(
      (await putWebrtc({ address: "wss://peers.test/psi", invitationRelay }))
        .status,
    ).toBe(400);
    expect(await getWebrtc()).toEqual({ configured: false });
  });

  test("resolves a web app address through the server it publishes", async () => {
    seedManager();
    const app = await webApp(publishing("ws://signal.test:9000/api"));
    const put = await putWebrtc({ address: app });
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({
      configured: true,
      host: "signal.test",
      port: 9000,
      path: "/api/",
      secure: false,
      webAppOrigin: new URL(app).origin,
      warnings: [SIGNALING_UNENCRYPTED_WARNING],
    });
  });

  test("a web app that publishes no server is a 400 saying what to type", async () => {
    seedManager();
    const app = await webApp((_request, response) => {
      response.writeHead(404);
      response.end();
    });
    const put = await putWebrtc({ address: app });
    expect(put.status).toBe(400);
    const { error } = (await put.json()) as { error: string };
    expect(error).toContain("does not publish");
    expect(error).toMatch(
      /Type the coordination server's own wss:\/\/ address/,
    );
  });

  test("a web app that cannot be reached is a 502", async () => {
    seedManager();
    const app = await webApp(publishing("ws://signal.test/api/"));
    await servers.pop()!();
    const put = await putWebrtc({ address: app });
    expect(put.status).toBe(502);
    const { error } = (await put.json()) as { error: string };
    expect(error).toMatch(/^could not read the coordination server address/);
    expect(error).toMatch(
      /Type the coordination server's own wss:\/\/ address/,
    );
  });

  /** A web app that answers only when the returned `answer` is called. */
  async function heldWebApp(): Promise<{
    app: string;
    answered: () => Promise<() => void>;
  }> {
    let answer: (() => void) | undefined;
    const app = await webApp((_request, response) => {
      answer = () => publishing("ws://signal.test/api/")(_request, response);
    });
    return {
      app,
      answered: async () => {
        await vi.waitFor(() => expect(answer).toBeDefined());
        return answer!;
      },
    };
  }

  test("a refused PUT during the web app's read leaves the PUT to finish", async () => {
    seedManager();
    const { app, answered } = await heldWebApp();
    const put = putWebrtc({ address: app });
    const answer = await answered();
    expect((await putWebrtc({ address: "sftp://peers.test/" })).status).toBe(
      400,
    );
    answer();
    expect((await put).status).toBe(200);
    expect(await getWebrtc()).toMatchObject({
      host: "signal.test",
      webAppOrigin: new URL(app).origin,
    });
  });

  test("a later PUT during the web app's read wins over the PUT", async () => {
    seedManager();
    const { app, answered } = await heldWebApp();
    const put = putWebrtc({ address: app });
    const answer = await answered();
    expect((await putWebrtc({ address: "wss://later.test/psi" })).status).toBe(
      200,
    );
    answer();
    expect((await put).status).toBe(409);
    expect(await getWebrtc()).toMatchObject({ host: "later.test" });
  });

  test("a DELETE during the web app's read wins over the PUT", async () => {
    seedManager();
    let answer: (() => void) | undefined;
    const app = await webApp((_request, response) => {
      answer = () => publishing("ws://signal.test/api/")(_request, response);
    });
    const put = putWebrtc({ address: app });
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect((await deleteWebrtc()).status).toBe(204);
    answer!();
    expect((await put).status).toBe(409);
    expect(await getWebrtc()).toEqual({ configured: false });
  });
});

describe("POST /api/jobs on the webrtc channel", () => {
  test("an acceptance with no coordination server authored is an empty 400 leaving nothing on disk", async () => {
    const { manager, root } = seedAccepting();
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("");
    expect(fs.readdirSync(root)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test.each([
    ["another server", { host: "elsewhere.test", path: "/psi/" }],
    ["another port", { host: "peers.test", port: 8443, path: "/psi/" }],
    ["another path", { host: "peers.test", path: "/" }],
  ])(
    "refuses an invitation naming %s, leaving nothing on disk",
    async (_, server) => {
      const { manager, root } = seedAccepting({ server });
      await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
      const response = await postJob(validWebrtcAcceptanceIntent());
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        reason: "coordination-server-changed",
      });
      expect(fs.readdirSync(root)).toEqual([]);
      expect(manager.occupiedSlotId()).toBeNull();
    },
  );

  test("runs over the alcove.yaml alcove accept wrote, dialing the authored server as the acceptor", async () => {
    const { manager, root } = seedAccepting();
    await manager.authorSignalingServer({ address: "wss://peers.test/psi" });
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    const composed = parseYaml(
      fs.readFileSync(`${root}/alcove.yaml`, "utf8"),
    ) as { connection: Record<string, unknown> };
    expect(composed.connection).toEqual({
      channel: "webrtc",
      server: { host: "peers.test", path: "/psi/" },
      role: "acceptor",
    });

    const handoff = manager.getJobHandoff(id);
    expect(handoff?.channel).toBe("webrtc");
    expect(handoff?.template.argv.slice(0, 2)).toEqual(["alcove", "exchange"]);
    expect(handoff?.template.kind).toBe("workingFolder");
    expect(handoff?.template).not.toHaveProperty("yaml");
  });

  test("runs an acceptance naming the relay the console holds", async () => {
    const { manager, root } = seedAccepting({ relay: INVITATION_RELAY });
    await manager.authorSignalingServer({
      address: TEST_SIGNALING_ADDRESS,
      invitationRelay: INVITATION_RELAY,
    });
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(response.status).toBe(201);
    const composed = parseYaml(
      fs.readFileSync(`${root}/alcove.yaml`, "utf8"),
    ) as { connection: Record<string, unknown> };
    expect(composed.connection).toEqual({
      channel: "webrtc",
      server: { host: "peers.test", path: "/psi/" },
      role: "acceptor",
      invitation_relay: INVITATION_RELAY,
    });
  });

  test("sets the allowed relays its review committed in the accepted alcove.yaml with alcove config set", async () => {
    const record = configSetRecordPath();
    const { manager, root } = seedAccepting(
      { relay: INVITATION_RELAY },
      { ...ACCEPTED_RUN_ENV, STUB_CONFIG_SET_RECORD_FILE: record },
    );
    await manager.authorSignalingServer({
      address: TEST_SIGNALING_ADDRESS,
      invitationRelay: INVITATION_RELAY,
    });
    const response = await postJob(
      validWebrtcAcceptanceIntent({ allowedRelays: ["Relay.Test:3478"] }),
    );
    expect(response.status).toBe(201);
    expect(configSetArgvIn(record)).toEqual([
      "config",
      "set",
      `--config-file=${path.join(root, JOB_FILE_NAMES.config)}`,
      "connection.allowed_relays=relay.test:3478",
    ]);
  });

  test("refuses an allowed relay holding a comma before any child runs", async () => {
    const record = configSetRecordPath();
    const { manager, root } = seedAccepting(
      { relay: INVITATION_RELAY },
      { ...ACCEPTED_RUN_ENV, STUB_CONFIG_SET_RECORD_FILE: record },
    );
    await manager.authorSignalingServer({
      address: TEST_SIGNALING_ADDRESS,
      invitationRelay: INVITATION_RELAY,
    });
    const response = await postJob(
      validWebrtcAcceptanceIntent({
        allowedRelays: ["a.example,b.example:3478"],
      }),
    );
    expect(response.status).toBe(400);
    expect(fs.existsSync(record)).toBe(false);
    expect(fs.readdirSync(root)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("an alcove accept that exits non-zero leaves nothing in the working folder and answers its message", async () => {
    const { manager, root } = seedAccepting(
      {},
      {
        STUB_ACCEPT_EXIT_CODE: "65",
        STUB_ACCEPT_STDERR:
          "error: the invitation \u001b[31mexpired\u001b[0m on 2026-07-01\n",
      },
    );
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      reason: string;
      cliMessage: string;
      filesLeft: Array<string>;
    };
    expect(body.reason).toBe("acceptance-refused");
    expect(body.filesLeft).toEqual([]);
    expect(body.cliMessage).toMatch(/^the CLI last wrote on stderr: /);
    expect(body.cliMessage).toContain("on 2026-07-01");
    expect(body.cliMessage).not.toContain("\u001b");
    expect(fs.readdirSync(root)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("an alcove accept that exits non-zero with nothing on stderr answers no message", async () => {
    const { manager, root } = seedAccepting(
      {},
      { STUB_ACCEPT_EXIT_CODE: "70" },
    );
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(await response.json()).toEqual({
      reason: "acceptance-refused",
      cliMessage: null,
      filesLeft: [],
      filesKept: [],
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("refuses allowed relays beside a run of the opened configuration, leaving nothing on disk", async () => {
    const { manager, root } = seedManager();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const { sharedSecret: _secret, ...opened } = validWebrtcIntent({
      side: "acceptor",
      mountedConfigurationOpened: true,
      allowedRelays: ["relay.test"],
    });
    const response = await postJob(opened);
    expect(response.status).toBe(400);
    // The schema's refusal, an empty body, before the opened file is read.
    expect(await response.text()).toBe("");
    expect(fs.readdirSync(root)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("an invitation states the console's own relay as url-only turn entries and its registrar", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({
      address: TEST_SIGNALING_ADDRESS,
      ownRelay: OWN_RELAY,
    });
    const response = await postInvitation(
      validWebrtcInvitationRequest({
        signalingServer: {
          ...TEST_SIGNALING_SERVER,
          relay: { turn: OWN_RELAY.turn },
        },
      }),
    );
    expect(response.status).toBe(201);
    const composed = parseYaml(
      fs.readFileSync(`${root}/alcove.yaml`, "utf8"),
    ) as { connection: Record<string, unknown> };
    expect(composed.connection).toEqual({
      channel: "webrtc",
      server: { host: "peers.test", path: "/psi/" },
      role: "inviter",
      turn: [{ url: "turns:own-relay.test:443?transport=tcp" }],
      relay_registrar: {
        url: "https://registrar.own-relay.test",
        exchange_id: "q3-linkage-7f2c",
      },
    });
  });

  test("an invitation states the console's own WebSocket relay as websocket_relay, beside its turn entries and registrar", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({
      address: TEST_SIGNALING_ADDRESS,
      ownRelay: { ...OWN_RELAY, websocket: OWN_WEBSOCKET_RELAY },
    });
    const response = await postInvitation(
      validWebrtcInvitationRequest({
        signalingServer: {
          ...TEST_SIGNALING_SERVER,
          relay: {
            turn: OWN_RELAY.turn,
            websocket: OWN_WEBSOCKET_RELAY,
            websocketExchangeId: OWN_RELAY.relayRegistrar.exchangeId,
          },
        },
      }),
    );
    expect(response.status).toBe(201);
    const composed = parseYaml(
      fs.readFileSync(`${root}/alcove.yaml`, "utf8"),
    ) as { connection: Record<string, unknown> };
    expect(composed.connection).toEqual({
      channel: "webrtc",
      server: { host: "peers.test", path: "/psi/" },
      role: "inviter",
      turn: [{ url: "turns:own-relay.test:443?transport=tcp" }],
      relay_registrar: {
        url: "https://registrar.own-relay.test",
        exchange_id: "q3-linkage-7f2c",
      },
      websocket_relay: OWN_WEBSOCKET_RELAY,
    });
  });

  test("an invitation states a WebSocket relay alone as websocket_relay and no turn entry", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({
      address: TEST_SIGNALING_ADDRESS,
      ownRelay: { websocket: OWN_WEBSOCKET_RELAY },
    });
    const response = await postInvitation(
      validWebrtcInvitationRequest({
        signalingServer: {
          ...TEST_SIGNALING_SERVER,
          relay: { websocket: OWN_WEBSOCKET_RELAY },
        },
      }),
    );
    expect(response.status).toBe(201);
    const composed = parseYaml(
      fs.readFileSync(`${root}/alcove.yaml`, "utf8"),
    ) as { connection: Record<string, unknown> };
    expect(composed.connection).toEqual({
      channel: "webrtc",
      server: { host: "peers.test", path: "/psi/" },
      role: "inviter",
      websocket_relay: OWN_WEBSOCKET_RELAY,
    });
  });

  test.each([
    ["names only its turn urls", { turn: OWN_RELAY.turn }],
    [
      "names its WebSocket relay with no exchange id",
      { turn: OWN_RELAY.turn, websocket: OWN_WEBSOCKET_RELAY },
    ],
    [
      "names another WebSocket relay",
      {
        turn: OWN_RELAY.turn,
        websocket: "wss://other.test/relay",
        websocketExchangeId: OWN_RELAY.relayRegistrar.exchangeId,
      },
    ],
  ] as const)(
    "refuses an invitation beside a WebSocket relay whose request %s, leaving nothing on disk",
    async (_, relay) => {
      const { manager, root } = await seedMinting();
      await manager.authorSignalingServer({
        address: TEST_SIGNALING_ADDRESS,
        ownRelay: { ...OWN_RELAY, websocket: OWN_WEBSOCKET_RELAY },
      });
      const response = await postInvitation(
        validWebrtcInvitationRequest({
          signalingServer: { ...TEST_SIGNALING_SERVER, relay },
        }),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        reason: "coordination-server-changed",
      });
      expect(fs.readdirSync(root)).toEqual([]);
    },
  );

  test("adds no own relay to an acceptance's alcove.yaml", async () => {
    const { manager, root } = seedAccepting();
    await manager.authorSignalingServer({
      address: TEST_SIGNALING_ADDRESS,
      ownRelay: OWN_RELAY,
    });
    expect((await postJob(validWebrtcAcceptanceIntent())).status).toBe(201);
    const composed = parseYaml(
      fs.readFileSync(`${root}/alcove.yaml`, "utf8"),
    ) as { connection: Record<string, unknown> };
    expect(composed.connection).not.toHaveProperty("turn");
    expect(composed.connection).not.toHaveProperty("relay_registrar");
  });

  test.each([
    ["names no relay while one is set", undefined],
    ["names another relay", OTHER_RELAY],
    ["names the relay's registrar too", OWN_RELAY],
  ] as const)(
    "refuses an invitation whose request %s, leaving nothing on disk",
    async (_, relay) => {
      const { manager, root } = await seedMinting();
      await manager.authorSignalingServer({
        address: TEST_SIGNALING_ADDRESS,
        ownRelay: OWN_RELAY,
      });
      const response = await postInvitation(
        validWebrtcInvitationRequest({
          signalingServer: {
            ...TEST_SIGNALING_SERVER,
            ...(relay !== undefined ? { relay } : {}),
          },
        }),
      );
      expect(response.status).toBe(400);
      expect(fs.readdirSync(root)).toEqual([]);
    },
  );

  test("composes no relay for an invitation while the console holds an accepted one", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({
      address: TEST_SIGNALING_ADDRESS,
      invitationRelay: INVITATION_RELAY,
    });
    expect((await postInvitation(validWebrtcInvitationRequest())).status).toBe(
      201,
    );
    const composed = parseYaml(
      fs.readFileSync(`${root}/alcove.yaml`, "utf8"),
    ) as { connection: Record<string, unknown> };
    expect(composed.connection).not.toHaveProperty("invitation_relay");
  });

  test.each([
    ["names no relay while one is held", undefined, true],
    ["names another relay", OTHER_RELAY, true],
    ["names a relay while none is held", INVITATION_RELAY, false],
  ] as const)(
    "refuses an acceptance whose invitation %s, leaving nothing on disk",
    async (_, relay, held) => {
      const { manager, root } = seedAccepting(
        relay !== undefined ? { relay } : {},
      );
      await manager.authorSignalingServer({
        address: TEST_SIGNALING_ADDRESS,
        ...(held ? { invitationRelay: INVITATION_RELAY } : {}),
      });
      const response = await postJob(validWebrtcAcceptanceIntent());
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        reason: "coordination-server-changed",
      });
      expect(fs.readdirSync(root)).toEqual([]);
    },
  );

  test("a run of an opened configuration stating a relay runs it in place", async () => {
    const { manager, root } = seedManager();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const relayed = stringifyYaml({
      connection: {
        channel: "webrtc",
        role: "inviter",
        server: { host: "elsewhere.test", path: "/psi/" },
        turn: [{ url: "turns:relay.example.org:5349" }],
        relay_registrar: {
          url: "https://registrar.example.org",
          exchange_id: "q3-linkage-7f2c",
        },
        allowed_relays: ["turn.example.org"],
      },
      linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
    });
    fs.writeFileSync(
      path.join(root, JOB_FILE_NAMES.key),
      JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    );
    fs.writeFileSync(path.join(root, JOB_FILE_NAMES.config), relayed);
    const admitted = await postJob(
      validWebrtcIntent({
        sharedSecret: undefined,
        mountedConfigurationOpened: true,
      }),
    );
    expect(admitted.status).toBe(201);
    expect(
      fs.readFileSync(path.join(root, JOB_FILE_NAMES.config), "utf8"),
    ).toBe(relayed);
  });

  test("a run of an opened configuration on another channel is refused with its token", async () => {
    const { manager, root } = seedManager();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    fs.writeFileSync(
      path.join(root, JOB_FILE_NAMES.key),
      JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    );
    fs.writeFileSync(
      path.join(root, JOB_FILE_NAMES.config),
      stringifyYaml({
        connection: { channel: "filedrop", path: "/data/rendezvous" },
        linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
      }),
    );
    const refused = await postJob(
      validWebrtcIntent({
        sharedSecret: undefined,
        mountedConfigurationOpened: true,
      }),
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      reason: "opened-configuration-not-runnable",
    });
  });

  test("takes the scheme's default port and a path without its slash as the held server's", async () => {
    const { manager } = seedAccepting({
      server: { host: "peers.test", port: 443, path: "/psi" },
    });
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(response.status).toBe(201);
  });

  test("sets secure: false for a ws:// server, which an invitation does not state, with alcove config set", async () => {
    const record = configSetRecordPath();
    const { manager, root } = seedAccepting(
      { server: { host: "127.0.0.1", port: 9000, path: "/" } },
      { ...ACCEPTED_RUN_ENV, STUB_CONFIG_SET_RECORD_FILE: record },
    );
    await manager.authorSignalingServer({ address: "ws://127.0.0.1:9000/" });
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(response.status).toBe(201);
    expect(configSetArgvIn(record)).toEqual([
      "config",
      "set",
      `--config-file=${path.join(root, JOB_FILE_NAMES.config)}`,
      "connection.server.secure=false",
    ]);
  });

  test.each([
    ["a server key", { server: { host: "elsewhere.test" } }],
    ["a stun key", { stun: ["stun:stun.test:3478"] }],
    ["no side", { side: undefined }],
    ["a file-sync option", { options: { pollIntervalMs: 1000 } }],
    [
      "a run of the opened configuration",
      { sharedSecret: undefined, mountedConfigurationOpened: true },
    ],
  ])("refuses an intent with %s", async (_, overrides) => {
    const { manager, root } = seedManager();
    await manager.authorSignalingServer({ address: "wss://peers.test/psi" });
    // A usable key file beside the configuration, so only the intent refuses.
    fs.writeFileSync(
      path.join(root, JOB_FILE_NAMES.key),
      JSON.stringify({ sharedSecret: VALID_SHARED_SECRET }),
    );
    const response = await postJob({ ...validWebrtcIntent(), ...overrides });
    expect(response.status).toBe(400);
    expect(fs.readdirSync(root)).toEqual([JOB_FILE_NAMES.key]);
  });

  test.each([
    ["a shared secret", { sharedSecret: VALID_SHARED_SECRET }],
    [
      "linkage terms",
      { linkageTerms: getDefaultLinkageTerms("Accepting Org") },
    ],
    ["inline input", { inputCsv: "ssn\n1\n" }],
    ["no input file", { inputFile: undefined }],
    ["an inviter's side", { side: "inviter" }],
    ["a coordination server", { signalingServer: TEST_SIGNALING_SERVER }],
    [
      "a reference not of a review's form",
      { invitationReference: "an invitation" },
    ],
    ["a run of the opened configuration", { mountedConfigurationOpened: true }],
  ])(
    "refuses an acceptance with %s before alcove accept runs",
    async (_, overrides) => {
      const { manager, root } = seedAccepting();
      await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
      const response = await postJob({
        ...validWebrtcAcceptanceIntent(),
        ...overrides,
      });
      expect(response.status).toBe(400);
      expect(await response.text()).toBe("");
      expect(fs.readdirSync(root)).toEqual([]);
    },
  );

  test("refuses an acceptor's run that states no invitation", async () => {
    const { manager, root } = seedAccepting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postJob(validWebrtcIntent({ side: "acceptor" }));
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("");
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("refuses an acceptance naming no invitation the console holds", async () => {
    const { manager, root } = seedAccepting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postJob(
      validWebrtcAcceptanceIntent({
        invitationReference: "00000000-0000-4000-8000-0000000000ff",
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ reason: "invitation-not-held" });
    expect(fs.readdirSync(root)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });
});

describe("POST /api/jobs on the webrtc channel and the working folder's files", () => {
  test("writes alcove.yaml and .alcove.key into the working folder when the run starts", async () => {
    const { manager, root } = seedAccepting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(response.status).toBe(201);
    const { id } = (await response.json()) as { id: string };
    expect(fs.readdirSync(root).sort()).toEqual(
      [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key, id].sort(),
    );
    expect(
      JSON.parse(fs.readFileSync(path.join(root, JOB_FILE_NAMES.key), "utf8")),
    ).toEqual({ sharedSecret: VALID_SHARED_SECRET });
    // As alcove accept wrote it, guidance comments included.
    expect(
      fs.readFileSync(path.join(root, JOB_FILE_NAMES.config), "utf8"),
    ).toMatch(/^#/m);
    expect(fs.readdirSync(path.join(root, id))).not.toContain(
      JOB_FILE_NAMES.key,
    );
    expect(manager.getJobHandoff(id)?.keyFileBesideConfiguration).toBe(true);
  });

  test("answers alcove accept's refusal over a .alcove.key already there alone, naming it as kept and leaving it", async () => {
    const { manager, root } = seedAccepting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    fs.writeFileSync(
      path.join(root, JOB_FILE_NAMES.key),
      "another exchange's file\n",
    );
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      reason: "acceptance-refused",
      filesLeft: [],
      filesKept: [JOB_FILE_NAMES.key],
    });
    expect(body.cliMessage).toContain("refusing to overwrite existing file");
    expect(fs.readdirSync(root)).toEqual([JOB_FILE_NAMES.key]);
    expect(fs.readFileSync(path.join(root, JOB_FILE_NAMES.key), "utf8")).toBe(
      "another exchange's file\n",
    );
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("starts the run over an alcove.yaml already there alone, which alcove accept keeps", async () => {
    const { manager, root } = seedAccepting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const kept = `${acceptedConfigDocument()}# the operator's note\n`;
    fs.writeFileSync(path.join(root, JOB_FILE_NAMES.config), kept);
    const response = await postJob(validWebrtcAcceptanceIntent());
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      filesKept: [JOB_FILE_NAMES.config],
    });
    expect(
      fs.readFileSync(path.join(root, JOB_FILE_NAMES.config), "utf8"),
    ).toBe(kept);
    expect(
      JSON.parse(fs.readFileSync(path.join(root, JOB_FILE_NAMES.key), "utf8")),
    ).toEqual({ sharedSecret: VALID_SHARED_SECRET });
  });

  test("runs alcove accept over the files an earlier exchange on this console left, keeping them with what the take wrote", async ({
    signal,
  }) => {
    const { manager, root } = seedAccepting(
      {},
      {
        STUB_KEY_FILE: JSON.stringify({ sharedSecret: "C".repeat(42) + "A" }),
        STUB_FD3_EVENTS: JSON.stringify([
          {
            v: 1,
            type: "stage",
            id: "confirming protocol",
            label: "Confirming",
          },
          { v: 1, type: "error", category: "exchange", message: "dropped" },
        ]),
        STUB_EXIT_CODE: "69",
      },
    );
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const first = await postJob(validWebrtcAcceptanceIntent());
    const { id } = (await first.json()) as { id: string };
    await awaitChildSettled(
      () => manager.getJob(id)?.terminal !== null,
      signal,
    );
    await manager.deleteJob(id);
    await awaitChildSettled(() => manager.occupiedSlotId() === null, signal);
    expect(fs.existsSync(path.join(root, JOB_FILE_NAMES.key))).toBe(true);
    const config = parseYaml(
      fs.readFileSync(path.join(root, JOB_FILE_NAMES.config), "utf8"),
    ) as Record<string, unknown>;

    const fresh = await postJob(
      validWebrtcAcceptanceIntent({
        invitationReference: OTHER_INVITATION_REFERENCE,
      }),
    );
    expect(fresh.status).toBe(201);
    expect(
      parseYaml(
        fs.readFileSync(path.join(root, JOB_FILE_NAMES.config), "utf8"),
      ),
    ).toEqual({
      ...config,
      expected_partner_deduplicate:
        config.expected_partner_deduplicate ?? false,
    });
  });

  test.skipIf(process.getuid?.() === 0)(
    "a working folder alcove accept cannot write is its refusal, leaving nothing behind",
    async () => {
      const { manager, root } = seedAccepting();
      await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
      fs.chmodSync(root, 0o500);
      try {
        const response = await postJob(validWebrtcAcceptanceIntent());
        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          reason: "acceptance-refused",
          filesLeft: [],
        });
        expect(fs.readdirSync(root)).toEqual([]);
        expect(manager.occupiedSlotId()).toBeNull();
      } finally {
        fs.chmodSync(root, 0o700);
      }
    },
  );

  test("a run discarded while it waits takes its unchanged files, so a retry writes them again", async ({
    signal,
  }) => {
    const { manager, root } = seedAccepting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const first = await postJob(validWebrtcAcceptanceIntent());
    const { id } = (await first.json()) as { id: string };
    expect(manager.heldInvitation(TEST_INVITATION_REFERENCE)).toEqual({
      status: "not-held",
    });
    await manager.deleteJob(id);
    await awaitChildSettled(() => manager.occupiedSlotId() === null, signal);
    expect(fs.readdirSync(root)).toEqual([]);
    expect(manager.heldInvitation(TEST_INVITATION_REFERENCE)).toMatchObject({
      status: "read",
      invitationReference: TEST_INVITATION_REFERENCE,
    });
    const retry = await postJob(validWebrtcAcceptanceIntent());
    expect(retry.status).toBe(201);
    const { id: retryId, filesKept } = (await retry.json()) as {
      id: string;
      filesKept: unknown;
    };
    expect(filesKept).toEqual([]);
    expect(fs.readdirSync(root).sort()).toEqual(
      [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key, retryId].sort(),
    );
  });
});

describe("POST /api/jobs/invitation (an alcove invite mint)", () => {
  /** A secret other than the one {@link inviteStubEnv} mints by default. */
  const OTHER_SHARED_SECRET = `${"B".repeat(42)}A`;

  async function minted(): Promise<{ token: string }> {
    const response = await postInvitation(validWebrtcInvitationRequest());
    expect(response.status).toBe(201);
    return (await response.json()) as { token: string };
  }

  /** A webrtc inviter's run stating `sharedSecret`, the minted token's by
   * default. */
  function inviterRun(sharedSecret = VALID_SHARED_SECRET) {
    return validWebrtcIntent({ side: "inviter", sharedSecret });
  }

  test("answers the token alcove invite printed, beside the key file it wrote over the console's alcove.yaml", async () => {
    const env = await inviteStubEnv();
    const { manager, root } = await seedMinting(env);
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const body = await minted();
    expect(body).toEqual({ token: env.STUB_INVITE_TOKEN, filesKept: [] });
    expect(fs.readdirSync(root).sort()).toEqual(
      [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key].sort(),
    );
    expect(fs.readFileSync(path.join(root, JOB_FILE_NAMES.key), "utf8")).toBe(
      env.STUB_INVITE_KEY,
    );
    const config = fs.readFileSync(
      path.join(root, JOB_FILE_NAMES.config),
      "utf8",
    );
    expect(config).toMatch(/^#/m);
    expect(
      (parseYaml(config) as { connection: Record<string, unknown> }).connection,
    ).toEqual({
      channel: "webrtc",
      server: { host: "peers.test", path: "/psi/" },
      role: "inviter",
    });
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("the run stating the token's secret, and its retry after a discard, run over the minted files", async ({
    signal,
  }) => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    await minted();
    const config = fs.readFileSync(path.join(root, JOB_FILE_NAMES.config));
    const first = await postJob(inviterRun());
    expect(first.status).toBe(201);
    const { id } = (await first.json()) as { id: string };
    await awaitChildSettled(
      () => manager.getJob(id)?.terminal !== null,
      signal,
    );
    await manager.deleteJob(id);
    await awaitChildSettled(() => manager.occupiedSlotId() === null, signal);
    expect(fs.readFileSync(path.join(root, JOB_FILE_NAMES.config))).toEqual(
      config,
    );
    const retry = await postJob(inviterRun());
    expect(retry.status).toBe(201);
  });

  test("a run stating another secret is refused over the minted files, which stay as they are", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    await minted();
    const key = fs.readFileSync(path.join(root, JOB_FILE_NAMES.key));
    const refused = await postJob(inviterRun(OTHER_SHARED_SECRET));
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({
      reason: "working-folder-console-exchange",
    });
    expect(fs.readFileSync(path.join(root, JOB_FILE_NAMES.key))).toEqual(key);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("a later mint over the earlier one's files is alcove invite's refusal, which leaves them, and the earlier invitation still runs", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    await minted();
    const config = fs.readFileSync(path.join(root, JOB_FILE_NAMES.config));
    const key = fs.readFileSync(path.join(root, JOB_FILE_NAMES.key));
    const later = await postInvitation(validWebrtcInvitationRequest());
    expect(later.status).toBe(400);
    const body = (await later.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      reason: "invitation-refused",
      filesLeft: [],
      filesKept: [JOB_FILE_NAMES.config, JOB_FILE_NAMES.key],
    });
    expect(body.cliMessage).toContain("refusing to overwrite existing file");
    expect(fs.readFileSync(path.join(root, JOB_FILE_NAMES.config))).toEqual(
      config,
    );
    expect(fs.readFileSync(path.join(root, JOB_FILE_NAMES.key))).toEqual(key);
    expect((await postJob(inviterRun())).status).toBe(201);
  });

  test("a mint over an alcove.yaml already there alone answers the token and names that file as kept, leaving it as it is", async () => {
    const env = await inviteStubEnv();
    const { manager, root } = await seedMinting(env);
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const kept = `${acceptedConfigDocument()}# the operator's note\n`;
    fs.writeFileSync(path.join(root, JOB_FILE_NAMES.config), kept);
    const response = await postInvitation(validWebrtcInvitationRequest());
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      token: env.STUB_INVITE_TOKEN,
      filesKept: [JOB_FILE_NAMES.config],
      locklessRendezvous: false,
    });
    expect(
      fs.readFileSync(path.join(root, JOB_FILE_NAMES.config), "utf8"),
    ).toBe(kept);
  });

  test("a mint over a .alcove.key already there alone is alcove invite's refusal, which removes only the alcove.yaml the console wrote", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    fs.writeFileSync(path.join(root, JOB_FILE_NAMES.key), "theirs\n");
    const response = await postInvitation(validWebrtcInvitationRequest());
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      reason: "invitation-refused",
      filesLeft: [],
      filesKept: [JOB_FILE_NAMES.key],
    });
    expect(fs.readdirSync(root)).toEqual([JOB_FILE_NAMES.key]);
    expect(fs.readFileSync(path.join(root, JOB_FILE_NAMES.key), "utf8")).toBe(
      "theirs\n",
    );
  });

  test("an inviter's run with no minted files is refused, and writes none", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postJob(inviterRun());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "working-folder-invitation-absent",
    });
    expect(fs.readdirSync(root)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("an inviter's run whose minted files were moved out is refused, and writes none", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    await minted();
    fs.rmSync(path.join(root, JOB_FILE_NAMES.config));
    fs.rmSync(path.join(root, JOB_FILE_NAMES.key));
    const response = await postJob(inviterRun());
    expect(await response.json()).toEqual({
      reason: "working-folder-invitation-absent",
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("after a restart, an inviter's run over the minted files is refused as the folder's files, which stay", async () => {
    const env = await inviteStubEnv();
    const { manager, root } = await seedMinting(env);
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    await minted();
    await manager.shutdown();
    const restarted = new JobManager({
      dataRoot: root,
      binaryPath: STUB_CLI_PATH,
      heldInvitations: testHeldInvitations(),
      childEnv: env,
    });
    (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
      restarted;
    await restarted.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postJob(inviterRun());
    expect(await response.json()).toEqual({
      reason: "working-folder-configuration-present",
    });
    expect(fs.readFileSync(path.join(root, JOB_FILE_NAMES.key), "utf8")).toBe(
      env.STUB_INVITE_KEY,
    );
  });

  test("refuses a mint whose request names no coordination server before alcove invite runs", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const { signalingServer: _signalingServer, ...unnamed } =
      validWebrtcInvitationRequest();
    const response = await postInvitation(unnamed);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "coordination-server-changed",
    });
    // alcove invite writes .alcove.key, and the console writes alcove.yaml
    // only just before it runs.
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("a mint over an alcove.yaml with no .alcove.key, as an opened configuration offers, runs alcove invite over that file unchanged, and the invitation's run uses it", async () => {
    const argvFile = path.join(
      path.dirname(configSetRecordPath()),
      "invite.json",
    );
    const { manager, root } = await seedMinting({
      ...(await inviteStubEnv()),
      STUB_ARGV_FILE: argvFile,
    });
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    await minted();
    const opened = `${fs.readFileSync(path.join(root, JOB_FILE_NAMES.config), "utf8")}# the operator's own settings\n`;
    fs.rmSync(path.join(root, JOB_FILE_NAMES.key));
    fs.rmSync(path.join(root, JOB_FILE_NAMES.config));
    fs.writeFileSync(path.join(root, JOB_FILE_NAMES.config), opened);

    const body = await minted();
    expect(body.token).toBeTruthy();
    const argv = JSON.parse(fs.readFileSync(argvFile, "utf8")) as Array<string>;
    expect(argv).toContain("invite");
    expect(argv).toContain(
      `--config-file=${path.join(root, JOB_FILE_NAMES.config)}`,
    );
    expect(
      fs.readFileSync(path.join(root, JOB_FILE_NAMES.config), "utf8"),
    ).toBe(opened);
    expect(fs.existsSync(path.join(root, JOB_FILE_NAMES.key))).toBe(true);
    expect((await postJob(inviterRun())).status).toBe(201);
  });

  test("refuses an invitation naming the accepted invitation's relay", async () => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({
      address: TEST_SIGNALING_ADDRESS,
      invitationRelay: INVITATION_RELAY,
    });
    const response = await postInvitation(
      validWebrtcInvitationRequest({
        signalingServer: { ...TEST_SIGNALING_SERVER, relay: INVITATION_RELAY },
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      reason: "coordination-server-changed",
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("an alcove invite that exits non-zero leaves nothing in the working folder and answers its message, control characters replaced", async () => {
    // The key is written before the exit, so the cleanup is what removes it.
    const { manager, root } = await seedMinting({
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "64",
      STUB_STDERR:
        "info: reading input\nerror: the terms \u001b[31mneed\u001b[0m an ssn column\n",
    });
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postInvitation(validWebrtcInvitationRequest());
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      reason: string;
      cliMessage: string;
      filesLeft: Array<string>;
    };
    expect(body.reason).toBe("invitation-refused");
    expect(body.filesLeft).toEqual([]);
    expect(body.cliMessage).toMatch(/^the CLI last wrote on stderr: /);
    expect(body.cliMessage).toContain("an ssn column");
    expect(body.cliMessage).not.toContain("\u001b");
    expect(fs.readdirSync(root)).toEqual([]);
    expect(manager.occupiedSlotId()).toBeNull();
  });

  test("a refused mint's long stderr reaches the alert with its reason line whole and nothing cut after it", async () => {
    const reason =
      "error: the terms need an ssn column, which the input file does not have";
    const { manager } = await seedMinting({
      ...(await inviteStubEnv()),
      STUB_EXIT_CODE: "64",
      STUB_STDERR: `${"info: reading input\n".repeat(2000)}${reason}\n`,
    });
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postInvitation(validWebrtcInvitationRequest());
    const body = (await response.json()) as { cliMessage: string };
    const { message } = consoleInvitationMintAlert({
      kind: "cli-refused",
      cliMessage: body.cliMessage,
      filesLeft: [],
      filesKept: [],
    });
    const afterReason = message.slice(message.indexOf(reason) + reason.length);
    expect(message).toContain(reason);
    expect(afterReason).not.toContain(DISPLAY_TRUNCATION_MARKER);
  });

  test("an alcove invite that exits non-zero with nothing on stderr answers no message", async () => {
    const { manager, root } = await seedMinting({ STUB_EXIT_CODE: "70" });
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postInvitation(validWebrtcInvitationRequest());
    expect(await response.json()).toEqual({
      reason: "invitation-refused",
      cliMessage: null,
      filesLeft: [],
      filesKept: [],
    });
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test("a token whose secret is not the key file's mints nothing", async () => {
    const { manager, root } = await seedMinting({
      ...(await inviteStubEnv()),
      STUB_INVITE_KEY: JSON.stringify({ sharedSecret: OTHER_SHARED_SECRET }),
    });
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postInvitation(validWebrtcInvitationRequest());
    expect(response.status).toBe(500);
    expect(await response.text()).toBe("");
    expect(fs.readdirSync(root)).toEqual([]);
  });

  test.each([
    ["a shared secret", { sharedSecret: VALID_SHARED_SECRET }],
    ["inline input", { inputCsv: "ssn\n1\n" }],
    ["an acceptor's side", { side: "acceptor" }],
    ["no lifetime", { lifetimeSeconds: undefined }],
    ["a lifetime past a year", { lifetimeSeconds: 366 * 24 * 60 * 60 }],
    ["a fractional lifetime", { lifetimeSeconds: 1.5 }],
  ])("refuses a request with %s before anything runs", async (_, overrides) => {
    const { manager, root } = await seedMinting();
    await manager.authorSignalingServer({ address: TEST_SIGNALING_ADDRESS });
    const response = await postInvitation({
      ...validWebrtcInvitationRequest(),
      ...overrides,
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toBe("");
    expect(fs.readdirSync(root)).toEqual([]);
  });
});

describe("DELETE /api/jobs/:jobId on the webrtc channel", () => {
  test("keeps the authored coordination server for the next create", async () => {
    seedAccepting();
    expect((await putWebrtc({ address: "wss://peers.test/psi" })).status).toBe(
      200,
    );
    const created = await postJob(validWebrtcAcceptanceIntent());
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    expect(await getWebrtc()).toMatchObject({ configured: true });

    const deleted = (await handler(
      JobRoute,
      "DELETE",
    )({
      request: request(`http://localhost/api/jobs/${id}`, {
        method: "DELETE",
      }),
      params: { jobId: id },
    })) as Response;
    expect(deleted.status).toBe(204);
    expect(await getWebrtc()).toMatchObject({
      configured: true,
      host: "peers.test",
    });
  });
});
