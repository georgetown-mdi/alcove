import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { stringify as stringifyYaml } from "yaml";

import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { JOB_FILE_NAMES } from "@alcove/console-job-api/intentSchemas";
import { JobManager } from "@jobs/jobManager";

import { STUB_CLI_PATH, validLinkageTerms } from "../../utils/jobFixtures";

import { route as ConfigValuesRoute } from "../../../src/server/routes/config/values";

import type { ConfigShowSetting } from "@alcove/cli-contract";

// The working folder's configuration as the page lists it. The console reads
// the file itself, and no credential's value is in the answer, in a refusal of
// the file, or in a log line.

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

const LINKAGE_TERMS = snakeizeKeys(validLinkageTerms());

const SFTP = {
  connection: {
    channel: "sftp",
    server: { host: "kept.example", username: "linkage", path: "/exchange" },
  },
  linkage_terms: LINKAGE_TERMS,
};
const WEBRTC = {
  connection: { channel: "webrtc", server: { host: "peers.example" } },
  linkage_terms: LINKAGE_TERMS,
};

let dataRoot: string;
let argvFile: string;
let configPath: string;
let logged: Array<string>;

beforeEach(() => {
  dataRoot = scratchDir("config-values-data");
  configPath = path.join(dataRoot, JOB_FILE_NAMES.config);
  argvFile = path.join(scratchDir("config-values-argv"), "argv.json");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  globalThis.jobManagerInstance = new JobManager({
    dataRoot,
    binaryPath: STUB_CLI_PATH,
    childEnv: { STUB_ARGV_FILE: argvFile },
  });
  logged = [];
  for (const level of ["debug", "info", "log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...parts: Array<unknown>) => {
      logged.push(parts.map(String).join(" "));
    });
  for (const stream of [process.stdout, process.stderr])
    vi.spyOn(stream, "write").mockImplementation((chunk) => {
      logged.push(String(chunk));
      return true;
    });
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await globalThis.jobManagerInstance?.shutdown();
  globalThis.jobManagerInstance = undefined;
  removeScratchDirs();
});

function keep(configuration: object): void {
  fs.writeFileSync(configPath, stringifyYaml(configuration));
}

async function values(): Promise<Response> {
  const { handlers, path: routePath } = ConfigValuesRoute;
  return handlers.GET!({
    request: new Request(`http://localhost${routePath}`, {
      headers: { host: "localhost" },
    }),
    params: {},
  });
}

async function settingsShown(): Promise<Array<ConfigShowSetting>> {
  const response = await values();
  expect(response.status).toBe(200);
  const body = (await response.json()) as {
    present: boolean;
    settings: Array<ConfigShowSetting>;
  };
  expect(body.present).toBe(true);
  return body.settings;
}

async function refusalDetail(): Promise<string> {
  const response = await values();
  expect(response.status).toBe(400);
  const { error, detail } = (await response.json()) as {
    error: string;
    detail: string;
  };
  expect(error).toBe(
    "The console could not read the alcove.yaml in your working folder.",
  );
  return detail;
}

describe("GET /api/jobs/config/values", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await values()).status).toBe(404);
  });

  test("is 503 once the console has begun to stop", async () => {
    keep(SFTP);
    await globalThis.jobManagerInstance!.shutdown();
    expect((await values()).status).toBe(503);
  });

  test("answers present: false where the folder holds no alcove.yaml", async () => {
    const response = await values();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ present: false, filesKept: [] });
  });

  test("names the exchange files in the folder, whatever it answers of the settings", async () => {
    const filesKept = async () =>
      ((await (await values()).json()) as { filesKept: Array<string> })
        .filesKept;
    fs.writeFileSync(path.join(dataRoot, ".alcove.key"), "k");
    expect(await filesKept()).toEqual([".alcove.key"]);
    keep(SFTP);
    expect(await filesKept()).toEqual(["alcove.yaml", ".alcove.key"]);
    fs.writeFileSync(configPath, "connection: [unclosed\n");
    expect((await values()).status).toBe(400);
    expect(await filesKept()).toEqual(["alcove.yaml", ".alcove.key"]);
  });

  test("lists each setting with its value, where that comes from and its problems, and starts no command", async () => {
    keep({
      ...SFTP,
      connection: {
        ...SFTP.connection,
        server: { ...SFTP.connection.server, username: "REPLACE_WITH_NAME" },
      },
      csv_delimiter: "tab",
    });
    const settings = await settingsShown();
    const byKey = (key: string) =>
      settings.find((setting) => setting.key === key);
    expect(byKey("connection.server.host")).toEqual({
      key: "connection.server.host",
      source: "file",
      value: "kept.example",
    });
    expect(byKey("connection.server.username")).toEqual({
      key: "connection.server.username",
      source: "file",
      value: "REPLACE_WITH_NAME",
      problems: ["placeholder"],
    });
    expect(byKey("connection.server.password")).toEqual({
      key: "connection.server.password",
      source: "default",
      secret: "absent",
    });
    expect(byKey("connection.options.peer_id")).toEqual({
      key: "connection.options.peer_id",
      source: "default",
    });
    expect(byKey("csv_delimiter")).toEqual({
      key: "csv_delimiter",
      source: "file",
      value: "\t",
    });
    expect(fs.existsSync(argvFile)).toBe(false);
  });

  test.each<[string, () => void, RegExp]>([
    [
      "that is not YAML",
      () => fs.writeFileSync(configPath, "connection: [unclosed\n"),
      /^config file alcove\.yaml could not be parsed as YAML: .* at line 2/,
    ],
    [
      "that is not a configuration",
      () =>
        keep({ ...SFTP, connection: { ...SFTP.connection, channel: "ftp" } }),
      /^config file alcove\.yaml is not a valid exchange spec: connection/,
    ],
  ])("refuses a file %s, saying why", async (_case, arrange, why) => {
    arrange();
    expect(await refusalDetail()).toMatch(why);
  });

  const NOT_READABLE =
    "it is not a regular file that the console has permission to read";

  test.each<[string, () => void, string]>([
    [
      "a file past 1,000,000 bytes",
      () => fs.writeFileSync(configPath, "#".repeat(1_000_001)),
      "it is over 1,000,000 bytes, too large to be an exchange configuration",
    ],
    ["a folder", () => fs.mkdirSync(configPath), NOT_READABLE],
    [
      "a link to nothing",
      () => fs.symlinkSync(path.join(dataRoot, "gone.yaml"), configPath),
      NOT_READABLE,
    ],
  ])(
    "refuses %s with the bare reason and no next step",
    async (_case, arrange, reason) => {
      arrange();
      const detail = await refusalDetail();
      expect(detail).toBe(reason);
      expect(detail).not.toMatch(/\b(check|fix|open|then|again)\b/i);
    },
  );
});

const SECRET = "marker-secret-value";

type Place = [name: string, configuration: (secret: unknown) => object];

/** `block` as the `server` of a configuration of `base`'s channel. */
const inServer = (
  base: typeof SFTP | typeof WEBRTC,
  block: Record<string, unknown>,
) => ({
  ...base,
  connection: {
    ...base.connection,
    server: { ...base.connection.server, ...block },
  },
});
const inConnection = (
  base: typeof SFTP | typeof WEBRTC,
  block: Record<string, unknown>,
) => ({ ...base, connection: { ...base.connection, ...block } });

/** Every place a configuration that opens can hold a secret as typed. */
const PLACES: ReadonlyArray<Place> = [
  ["the SFTP password", (password) => inServer(SFTP, { password })],
  ["the SFTP private key", (key) => inServer(SFTP, { private_key: key })],
  [
    "the private key's passphrase",
    (passphrase) =>
      inServer(SFTP, {
        private_key: "@key",
        private_key_passphrase: passphrase,
      }),
  ],
  [
    "the provision bearer",
    (bearer) =>
      inServer(SFTP, { provision: { host: "api.example", auth: { bearer } } }),
  ],
  [
    "the provision user name and password",
    (secret) =>
      inServer(SFTP, {
        provision: {
          host: "api.example",
          auth: { username: secret, password: secret },
        },
      }),
  ],
  [
    "the SFTP provider_options",
    (secret) =>
      inConnection(SFTP, {
        provider_options: { password: secret, nested: { list: [secret] } },
      }),
  ],
  ["the coordination server's key", (key) => inServer(WEBRTC, { key })],
  [
    "a TURN credential",
    (credential) =>
      inConnection(WEBRTC, {
        turn: [{ url: "turn:turn.example", username: "alcove", credential }],
      }),
  ],
  [
    "a TURN provider's token",
    (token) =>
      inConnection(WEBRTC, {
        turn: [{ provider: "cloudflare", key_id: "id", api_token: token }],
      }),
  ],
  [
    "the WebRTC provider_options",
    (secret) =>
      inConnection(WEBRTC, { provider_options: { anything: secret } }),
  ],
  [
    "the shared secret",
    (secret) => ({ ...SFTP, authentication: { shared_secret: secret } }),
  ],
  [
    "the shared secret in the other spelling",
    (secret) => ({ ...SFTP, authentication: { sharedSecret: secret } }),
  ],
];

/** A file no run takes, for each place whose value the schema itself
 * refuses. */
const REFUSED_PLACES: ReadonlyArray<Place> = [
  [
    "the key store's token, typed in place of its file",
    (token) => ({
      ...SFTP,
      key_store: {
        backend: "vault",
        address: "https://vault.example:8200",
        path: "alcove/agency",
        auth: {
          method: "kubernetes",
          role: "alcove",
          service_account_token: token,
        },
      },
    }),
  ],
  [
    "the key store's address",
    (secret) => ({
      ...SFTP,
      key_store: {
        backend: "vault",
        address: `https://user:${String(secret)}@vault.example:8200`,
        path: "alcove/agency",
        auth: { method: "kubernetes", role: "alcove" },
      },
    }),
  ],
  [
    "a TURN url",
    (secret) =>
      inConnection(WEBRTC, {
        turn: [{ url: `turn:user:${String(secret)}@turn.example` }],
      }),
  ],
];

/** Both answers the page can be given, and everything logged for them. */
async function everythingSaid(): Promise<{ status: number; said: string }> {
  const response = await values();
  return {
    status: response.status,
    said: `${await response.text()}\n${logged.join("\n")}`,
  };
}

describe("a credential's value", () => {
  test.each(PLACES)(
    "in %s is in no answer over a file that opens",
    async (_place, configuration) => {
      keep(configuration(SECRET));
      const { status, said } = await everythingSaid();
      expect(status).toBe(200);
      expect(said).toContain('"secret":"present"');
      expect(said).not.toContain(SECRET);
    },
  );

  test.each([...PLACES, ...REFUSED_PLACES])(
    "in %s is in no refusal of the file",
    async (_place, configuration) => {
      const text = stringifyYaml(configuration(SECRET));
      const refused: Record<string, string> = {
        "a setting no configuration has": stringifyYaml({
          ...configuration(SECRET),
          signing: { mode: "no such mode" },
        }),
        "a value of the wrong type": stringifyYaml({
          ...configuration([SECRET]),
          signing: { mode: "no such mode" },
        }),
        "YAML broken after the secret": `${text}broken: [unclosed\n`,
        "YAML broken on the secret's line": text.replaceAll(
          SECRET,
          `"${SECRET}`,
        ),
        "a key stated twice": `${text}${text}`,
      };
      for (const [fault, source] of Object.entries(refused)) {
        fs.writeFileSync(configPath, source);
        const { status, said } = await everythingSaid();
        expect(status, fault).toBe(400);
        expect(said, fault).not.toContain(SECRET);
      }
    },
  );

  test.each(REFUSED_PLACES)(
    "in %s is not in the refusal of that value",
    async (_place, configuration) => {
      keep(configuration(SECRET));
      const { status, said } = await everythingSaid();
      expect(status).toBe(400);
      expect(said).not.toContain(SECRET);
    },
  );
});
