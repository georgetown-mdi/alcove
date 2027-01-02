import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import { jobCreateIntentSchema } from "@alcove/console-job-api/intentSchemas";

import { JobManager } from "@jobs/jobManager";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as ConfigRoute } from "../../../src/server/routes/config";
import { route as CreateRoute } from "../../../src/server/routes/index";
import { route as SlotRoute } from "../../../src/server/routes/slot";

import {
  STUB_CLI_PATH,
  awaitTerminalEmitted,
  openedConfigurationRun,
  validIntent,
} from "../../utils/jobFixtures";

// The mount load's route: the shared gate, the absent-file answer, the refusal
// status, and that nothing it answers with holds a credential.

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

/** Drop the memoized manager, which holds the data root it was built with and
 * the configuration it last opened, so the next request builds one over the
 * data root then enabled. */
function forgetManager(): void {
  (
    globalThis as { jobManagerInstance?: { shutdown: () => void } }
  ).jobManagerInstance?.shutdown();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  forgetManager();
  removeScratchDirs();
});

type Handlers = Record<
  string,
  (ctx: { request: Request; params: Record<string, string> }) => unknown
>;

function handlersOf(route: { handlers: unknown }): Handlers {
  const handlers = route.handlers;
  if (typeof handlers !== "object" || handlers === null)
    throw new Error("route exposes no plain handlers object");
  return handlers as Handlers;
}

/** Enable the job API (console build + data root). Returns the data root. */
function enable(): string {
  const dataRoot = scratchDir("config-data");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  vi.stubEnv("JOB_CLI_BINARY", STUB_CLI_PATH);
  return dataRoot;
}

async function load(): Promise<Response> {
  return (await handlersOf(ConfigRoute).GET({
    // A synthetic Request sets no Host; the gate's loopback allowlist needs one.
    request: new Request("http://localhost/api/jobs/config", {
      headers: { host: "localhost" },
    }),
    params: {},
  })) as Response;
}

function writeConfiguration(dataRoot: string, document: unknown): void {
  fs.writeFileSync(
    path.join(dataRoot, "alcove.yaml"),
    stringifyYaml(document),
    "utf8",
  );
}

function savedSftpDocument(password = "@/run/secrets/sftp-password"): unknown {
  return snakeizeKeys({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.partner.example",
        username: "county",
        password,
        hostKeyFingerprint:
          "SHA256:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA",
      },
    },
    linkageTerms: getDefaultLinkageTerms("County Health"),
  });
}

describe("GET /api/jobs/config", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await load()).status).toBe(404);
  });

  test("a mount holding no configuration answers present: false", async () => {
    enable();
    const response = await load();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      configured: true,
      present: false,
      carriedThrough: [],
      warnings: [],
    });
  });

  test("a mounted configuration answers its authoring fields", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, savedSftpDocument());
    const response = await load();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      present: boolean;
      warnings: Array<string>;
      document: { server: { host: string } };
    };
    expect(body.present).toBe(true);
    expect(body.document.server.host).toBe("sftp.partner.example");
    expect(body.warnings).toEqual([]);
  });

  test("answers while a stopped exchange holds the slot, and leaves it there", async () => {
    const dataRoot = enable();
    const manager = new JobManager({
      dataRoot,
      binaryPath: STUB_CLI_PATH,
      childEnv: { STUB_FD3_EVENTS: "[]", STUB_EXIT_CODE: "69" },
    });
    globalThis.jobManagerInstance = manager;
    const id = await manager.createJob(
      openedConfigurationRun(dataRoot, validIntent(), {
        sharedFolder: scratchDir("config-shared"),
      }),
    );
    await awaitTerminalEmitted(manager.getJob(id)!);
    const slot = async (): Promise<unknown> =>
      (
        (await handlersOf(SlotRoute).GET({
          request: new Request("http://localhost/api/jobs/slot", {
            headers: { host: "localhost" },
          }),
          params: {},
        })) as Response
      ).json();
    const file = path.join(dataRoot, "alcove.yaml");
    const written = fs.readFileSync(file, "utf8");

    fs.writeFileSync(file, "connection: [");
    expect((await load()).status).toBe(400);
    expect(await slot()).toEqual({ occupied: true, id });

    fs.writeFileSync(file, `${written}# mended\n`);
    const mended = await load();
    expect(mended.status).toBe(200);
    expect(await mended.json()).toMatchObject({ present: true });
    expect(await slot()).toEqual({ occupied: true, id });
  });

  test("a credential file inside the working folder is named in the warnings", async () => {
    const dataRoot = enable();
    writeConfiguration(
      dataRoot,
      savedSftpDocument(`@${path.join(dataRoot, "sftp-password.txt")}`),
    );
    const response = await load();
    expect(response.status).toBe(200);
    expect(
      ((await response.json()) as { warnings: Array<string> }).warnings,
    ).toEqual(["connection.server.password"]);
  });

  test("no credential reference appears in the response body", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, savedSftpDocument());
    expect(await (await load()).text()).not.toContain("@/run/secrets");
  });

  test("a configuration the console cannot open is a 400 naming the setting", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, {
      connection: { channel: "filedrop", path: "/drop" },
      linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
      retian_disposition: "typo",
    });
    const response = await load();
    expect(response.status).toBe(400);
    expect((await response.json()) as { error: string }).toEqual({
      error: expect.stringContaining("retian_disposition"),
    });
  });

  test("a document nested past the parse bounds is a 400, not a throw", async () => {
    // The bound is raised by the case conversion ahead of the schema, so the
    // handler answers it as the refusal it is rather than letting the
    // framework turn it into a 500.
    const dataRoot = enable();
    let nested: Record<string, unknown> = { host: "sftp.partner.example" };
    for (let depth = 0; depth < 300; depth += 1) nested = { server: nested };
    writeConfiguration(dataRoot, { connection: nested });
    const response = await load();
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("not an Alcove exchange configuration");
    expect(body.error).not.toContain("sftp.partner.example");
  });

  test("an over-large mounted file is a 400 naming no container path", async () => {
    const dataRoot = enable();
    fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), "x".repeat(1_000_001));
    const response = await load();
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain("too large");
    expect(body.error).not.toContain(dataRoot);
  });
});

async function handBack(body: unknown): Promise<Response> {
  return (await handlersOf(ConfigRoute).PUT({
    request: new Request("http://localhost/api/jobs/config", {
      method: "PUT",
      headers: { host: "localhost", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: {},
  })) as Response;
}

/** Obviously fake credential values, one per place a webrtc connection holds
 * one, so a search of a response body can find any that leaked. */
const WEBRTC_CREDENTIALS = {
  brokerKey: "fake-broker-key-for-tests",
  turnCredential: "fake-turn-credential-for-tests",
  provisionPassword: "fake-provision-password-for-tests",
  providerOptionPath: "@/run/secrets/fake-provider-option",
};

/** A webrtc document stating every credential a webrtc connection holds. */
function webrtcDocuments(): Array<unknown> {
  const shared = {
    linkage_terms: snakeizeKeys(getDefaultLinkageTerms("County Health")),
    csv_delimiter: "|",
  };
  const server = {
    host: "broker.example",
    key: WEBRTC_CREDENTIALS.brokerKey,
    provision: {
      host: "provision.example",
      auth: {
        username: "county",
        password: WEBRTC_CREDENTIALS.provisionPassword,
      },
    },
  };
  return [
    {
      connection: {
        channel: "webrtc",
        role: "inviter",
        server,
        turn: [
          {
            url: "turn:turn.example.org:3478",
            username: "county",
            credential: WEBRTC_CREDENTIALS.turnCredential,
          },
        ],
        provider_options: {
          config_file: WEBRTC_CREDENTIALS.providerOptionPath,
        },
      },
      ...shared,
    },
  ];
}

function expectNoWebrtcCredential(text: string): void {
  for (const credential of Object.values(WEBRTC_CREDENTIALS))
    expect(text).not.toContain(credential);
}

describe("the webrtc connection's credentials never reach the browser", () => {
  test("the load answers none of them", async () => {
    for (const document of webrtcDocuments()) {
      const dataRoot = enable();
      writeConfiguration(dataRoot, document);
      const response = await load();
      expect(response.status).toBe(200);
      expectNoWebrtcCredential(await response.text());
    }
  });

  test("the hand-back answers none of them", async () => {
    for (const document of webrtcDocuments()) {
      forgetManager();
      const dataRoot = enable();
      writeConfiguration(dataRoot, document);
      await load();
      const response = await handBack({
        linkageTerms: getDefaultLinkageTerms("County Health West"),
        csvDelimiter: ";",
        signing: { mode: "none" },
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ written: true });
      expectNoWebrtcCredential(text);
    }
  });
});

describe("PUT /api/jobs/config", () => {
  const settings = {
    linkageTerms: getDefaultLinkageTerms("County Health"),
    signing: { mode: "none" },
  };

  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await handBack(settings)).status).toBe(404);
  });

  test("is 409 while a save runs", async () => {
    enable();
    vi.spyOn(
      JobManager.prototype,
      "handBackOpenedConfiguration",
    ).mockResolvedValue({ kind: "busy" });
    expect((await handBack(settings)).status).toBe(409);
  });

  test("a refused edit leads with the console's line and adds why", async () => {
    enable();
    vi.spyOn(
      JobManager.prototype,
      "handBackOpenedConfiguration",
    ).mockResolvedValue({
      kind: "edit-refused",
      detail: "signing.identity_file names no identity",
    });
    const response = await handBack(settings);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Your changes were not saved to alcove.yaml.",
      detail: "signing.identity_file names no identity",
    });
  });

  test("admits a save that states no terms, and passes it on without any", async () => {
    enable();
    const save = vi
      .spyOn(JobManager.prototype, "handBackOpenedConfiguration")
      .mockResolvedValue({ kind: "saved", warnings: [] });
    const response = await handBack({
      csvDelimiter: ";",
      signing: { mode: "none" },
    });
    expect(response.status).toBe(200);
    expect(save).toHaveBeenCalledWith({
      csvDelimiter: ";",
      signing: { mode: "none" },
    });
  });

  test("admits a signed save that states no terms, and so no name", async () => {
    enable();
    const save = vi
      .spyOn(JobManager.prototype, "handBackOpenedConfiguration")
      .mockResolvedValue({ kind: "saved", warnings: [] });
    const body = { csvDelimiter: ";", signing: { mode: "certificate" } };
    expect((await handBack(body)).status).toBe(200);
    expect(save).toHaveBeenCalledWith(body);
  });

  test("refuses a signed save whose terms name no party, running nothing", async () => {
    enable();
    const save = vi.spyOn(JobManager.prototype, "handBackOpenedConfiguration");
    const { identity: _identity, ...unnamed } =
      getDefaultLinkageTerms("County Health");
    for (const linkageTerms of [unnamed, { ...unnamed, identity: "   " }]) {
      const response = await handBack({
        linkageTerms,
        signing: { mode: "certificate" },
      });
      expect(response.status).toBe(400);
    }
    expect(save).not.toHaveBeenCalled();
  });

  test("refuses metadata or cleaning without terms, running nothing", async () => {
    enable();
    const save = vi.spyOn(JobManager.prototype, "handBackOpenedConfiguration");
    for (const extra of [{ metadata: [] }, { standardization: [] }]) {
      expect(
        (await handBack({ signing: { mode: "none" }, ...extra })).status,
      ).toBe(400);
    }
    expect(save).not.toHaveBeenCalled();
  });

  test("an identity location naming nothing in the secrets mount is a 400", async () => {
    const dataRoot = enable();
    vi.stubEnv("JOB_SECRETS_DIR", scratchDir("secrets"));
    writeConfiguration(dataRoot, webrtcDocuments()[0]);
    await load();
    const response = await handBack({
      ...settings,
      signing: {
        mode: "certificate",
        identityLocation: { mount: "secrets", subPath: ["absent.json"] },
      },
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain(
      "could not find the signing key file",
    );
  });

  test("admits no connection from the browser", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, webrtcDocuments()[0]);
    const before = fs.readFileSync(path.join(dataRoot, "alcove.yaml"));
    const response = await handBack({
      ...settings,
      connection: { channel: "webrtc", server: { host: "elsewhere" } },
    });
    expect(response.status).toBe(400);
    expect(fs.readFileSync(path.join(dataRoot, "alcove.yaml"))).toEqual(before);
  });

  test("refuses a configuration the console runs itself", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, savedSftpDocument());
    await load();
    const response = await handBack(settings);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain(
      "does not exchange over WebRTC",
    );
  });

  test("refuses a mount whose configuration was never opened", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, webrtcDocuments()[0]);
    const before = fs.readFileSync(path.join(dataRoot, "alcove.yaml"));
    const response = await handBack(settings);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string; reason: string };
    expect(body.error).toContain('Choose "Go back to editing"');
    expect(body.reason).toBe("configuration-changed");
    expect(fs.readFileSync(path.join(dataRoot, "alcove.yaml"))).toEqual(before);
  });

  test("refuses a file changed since it was opened, leaving it as it is", async () => {
    // A run in place records a partner's fingerprint into the file; a save
    // of the steps as they were opened would write over it.
    const dataRoot = enable();
    writeConfiguration(dataRoot, webrtcDocuments()[0]);
    await load();
    fs.appendFileSync(path.join(dataRoot, "alcove.yaml"), "# changed\n");
    const before = fs.readFileSync(path.join(dataRoot, "alcove.yaml"));
    const response = await handBack(settings);
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain(
      "changed since you opened it",
    );
    expect(fs.readFileSync(path.join(dataRoot, "alcove.yaml"))).toEqual(before);
    fs.rmSync(path.join(dataRoot, "alcove.yaml"));
    expect((await handBack(settings)).status).toBe(400);
  });

  test("a written file the console could not open again answers written, with the refusal", async () => {
    enable();
    vi.spyOn(
      JobManager.prototype,
      "handBackOpenedConfiguration",
    ).mockResolvedValue({
      kind: "saved",
      warnings: [],
      reopenRefusal: "Check the file, then open it again.",
    });
    const response = await handBack(settings);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      written: true,
      reopenRefusal: "Check the file, then open it again.",
    });
  });
});

/** A webrtc document, signing receipts where `signing` is given, whose terms
 * name `identity` or no party. */
function receiptsDocument(
  identity: string | undefined,
  signing?: Record<string, string>,
): unknown {
  const { identity: _identity, ...terms } =
    getDefaultLinkageTerms("County Health");
  return {
    connection: {
      channel: "webrtc",
      role: "inviter",
      server: { host: "broker.example" },
    },
    linkage_terms: snakeizeKeys(
      identity === undefined ? terms : { ...terms, identity },
    ),
    ...(signing !== undefined ? { signing } : {}),
  };
}

const SIGNING = {
  mode: "certificate",
  identity_file: "/run/secrets/signing-identity.json",
  partner_fingerprint: "CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCA",
};

/** Write `document` into a new data root and open it. */
async function openDocument(document: unknown): Promise<() => unknown> {
  const dataRoot = enable();
  writeConfiguration(dataRoot, document);
  expect((await load()).status).toBe(200);
  return () =>
    parseYaml(fs.readFileSync(path.join(dataRoot, "alcove.yaml"), "utf8"));
}

describe("saving an opened configuration that signs receipts", () => {
  test("keeps the file's terms, name and signing settings", async () => {
    const document = receiptsDocument("County Health", SIGNING);
    const read = await openDocument(document);
    const response = await handBack({
      csvDelimiter: ";",
      signing: { mode: "certificate" },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ written: true });
    expect(read()).toEqual({
      ...(document as Record<string, unknown>),
      csv_delimiter: ";",
    });
  });

  test("turns receipts on, off and on again, leaving the terms", async () => {
    const document = receiptsDocument("County Health") as {
      linkage_terms: unknown;
    };
    const read = await openDocument(document);
    for (const mode of ["certificate", "none", "certificate"]) {
      expect((await handBack({ signing: { mode } })).status).toBe(200);
      expect(read()).toMatchObject({ signing: { mode } });
      expect((read() as typeof document).linkage_terms).toEqual(
        document.linkage_terms,
      );
    }
  });

  test("saves a file naming no party, whose run is refused before it starts", async () => {
    const document = receiptsDocument(undefined, SIGNING);
    const read = await openDocument(document);
    expect(
      (
        await handBack({
          csvDelimiter: ";",
          signing: { mode: "certificate" },
        })
      ).status,
    ).toBe(200);
    expect(read()).toEqual({
      ...(document as Record<string, unknown>),
      csv_delimiter: ";",
    });

    const { identity: _identity, ...unnamed } =
      getDefaultLinkageTerms("County Health");
    const run = {
      channel: "webrtc",
      side: "inviter",
      mountedConfigurationOpened: true,
      linkageTerms: unnamed,
      signing: { mode: "certificate" },
      inputFile: { name: "clients.csv" },
    };
    const create = vi.spyOn(JobManager.prototype, "createJobWithFilesKept");
    const response = (await handlersOf(CreateRoute).POST({
      request: new Request("http://localhost/api/jobs", {
        method: "POST",
        headers: { host: "localhost", "content-type": "application/json" },
        body: JSON.stringify(run),
      }),
      params: {},
    })) as Response;
    expect(response.status).toBe(400);
    expect(create).not.toHaveBeenCalled();
    expect(
      jobCreateIntentSchema.safeParse({
        ...run,
        linkageTerms: getDefaultLinkageTerms("County Health"),
      }).success,
    ).toBe(true);
  });
});

async function saveSettings(body: unknown): Promise<Response> {
  return (await handlersOf(ConfigRoute).POST({
    request: new Request("http://localhost/api/jobs/config", {
      method: "POST",
      headers: { host: "localhost", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    params: {},
  })) as Response;
}

describe("POST /api/jobs/config", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await saveSettings({ pollIntervalMs: 100 })).status).toBe(404);
  });

  test("admits only the own settings and terms it names: a path, a credential, or metadata without terms is a 400", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, savedSftpDocument());
    await load();
    const before = fs.readFileSync(path.join(dataRoot, "alcove.yaml"));
    for (const body of [
      { path: "/elsewhere" },
      { password: "fake-password-for-tests" },
      { metadata: [] },
      { standardization: [] },
      { sweepExchangeFiles: true },
    ]) {
      const response = await saveSettings(body);
      expect(response.status).toBe(400);
    }
    expect(fs.readFileSync(path.join(dataRoot, "alcove.yaml"))).toEqual(before);
  });

  test("refuses a mount whose configuration was never opened, for opening it again", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, savedSftpDocument());
    const response = await saveSettings({ pollIntervalMs: 100 });
    expect(response.status).toBe(400);
    const body = (await response.json()) as { error: string; reason: string };
    expect(body.error).toContain('Choose "Go back to editing"');
    expect(body.reason).toBe("configuration-changed");
  });

  test("answers unchanged where the steps changed nothing", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, savedSftpDocument());
    await load();
    const response = await saveSettings({});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ written: true, unchanged: true });
  });

  test("a refused edit leads with the console's line and adds why", async () => {
    enable();
    vi.spyOn(
      JobManager.prototype,
      "saveOpenedConfigurationSettings",
    ).mockResolvedValue({
      kind: "edit-refused",
      detail: "connection.options.peer_timeout_ms takes whole seconds",
    });
    const response = await saveSettings({ peerTimeoutMs: 2500 });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Your changes were not saved to alcove.yaml.",
      detail: "connection.options.peer_timeout_ms takes whole seconds",
    });
  });

  test("a save answers what the edit warned of", async () => {
    enable();
    vi.spyOn(
      JobManager.prototype,
      "saveOpenedConfigurationSettings",
    ).mockResolvedValue({
      kind: "saved",
      warnings: ["the identity file is outside the configuration's folder"],
    });
    const response = await saveSettings({ pollIntervalMs: 100 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      written: true,
      warnings: ["the identity file is outside the configuration's folder"],
    });
  });

  test("a save already running is a 409", async () => {
    enable();
    vi.spyOn(
      JobManager.prototype,
      "saveOpenedConfigurationSettings",
    ).mockResolvedValue({ kind: "busy" });
    expect((await saveSettings({ pollIntervalMs: 100 })).status).toBe(409);
  });

  test("passes the terms the steps state to the save", async () => {
    enable();
    const save = vi
      .spyOn(JobManager.prototype, "saveOpenedConfigurationSettings")
      .mockResolvedValue({ kind: "saved", warnings: [] });
    const linkageTerms = getDefaultLinkageTerms("County Health");
    const response = await saveSettings({ pollIntervalMs: 100, linkageTerms });
    expect(response.status).toBe(200);
    expect(save).toHaveBeenCalledWith({ pollIntervalMs: 100, linkageTerms });
  });

  test("refuses an opened webrtc configuration, leaving the file as it is", async () => {
    const dataRoot = enable();
    writeConfiguration(dataRoot, webrtcDocuments()[0]);
    await load();
    const before = fs.readFileSync(path.join(dataRoot, "alcove.yaml"));
    const response = await saveSettings({ pollIntervalMs: 100 });
    expect(response.status).toBe(400);
    expect(((await response.json()) as { error: string }).error).toContain(
      "does not exchange over SFTP or a shared folder",
    );
    expect(fs.readFileSync(path.join(dataRoot, "alcove.yaml"))).toEqual(before);
  });

  test("a written file the console could not open again answers written, with the refusal", async () => {
    enable();
    vi.spyOn(
      JobManager.prototype,
      "saveOpenedConfigurationSettings",
    ).mockResolvedValue({
      kind: "saved",
      warnings: [],
      reopenRefusal: "Check the file, then open it again.",
    });
    const response = await saveSettings({ pollIntervalMs: 100 });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      written: true,
      reopenRefusal: "Check the file, then open it again.",
    });
  });
});

describe("a save's other settings", () => {
  const TYPED = "typed-value";
  const unlistedNames = [
    "__proto__",
    "constructor.prototype",
    "authentication.shared_secret",
    "connection.pathx",
  ];
  const values: Array<unknown> = [TYPED, null, [TYPED], { [TYPED]: TYPED }];

  test.each(
    unlistedNames.flatMap((name) => values.map((value) => ({ name, value }))),
  )(
    "$name set to $value is refused on both saves, unrepeated, with nothing written",
    async ({ name, value }) => {
      const dataRoot = enable();
      const [webrtcDocument] = webrtcDocuments();
      for (const { document, save, body } of [
        { document: savedSftpDocument(), save: saveSettings, body: {} },
        {
          document: webrtcDocument,
          save: handBack,
          body: { signing: { mode: "none" } },
        },
      ]) {
        writeConfiguration(dataRoot, document);
        expect((await load()).status).toBe(200);
        const before = fs.readFileSync(path.join(dataRoot, "alcove.yaml"));
        const response = await save({
          ...body,
          otherSettings: Object.fromEntries([
            ["retention_disposition", "Filed."],
            [name, value],
          ]),
        });
        expect(response.status).toBe(400);
        const text = await response.text();
        expect(text).toContain("setting");
        expect(text).not.toContain(name);
        expect(text).not.toContain(TYPED);
        expect(fs.readFileSync(path.join(dataRoot, "alcove.yaml"))).toEqual(
          before,
        );
      }
    },
  );
});
