import { relayRegistrarAuthorization } from "@alcove/relay-protocol/relayRegistrarProof";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:https";
import { connect } from "node:tls";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect } from "vitest";

// The fixtures the relay's script tests share: a fixture host whose turndb is a
// real SQLite file holding coturn's turn_secret table, and registrar.py started
// on it. The table's shape here is the one relay-turn-secret-schema.test.mjs
// holds against the pinned image.

/** The repository root. */
export const repo = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/** The directory holding the relay's scripts and modules. */
export const relay = resolve(repo, "infra/relay");

/** The bash the relay's scripts are run with. */
export const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";

/** The realm every fixture host is configured with. */
export const REALM = "relay.example";

/** A relay key for a test to register. */
export const KEY_A = "a".repeat(64);

/** A second relay key. */
export const KEY_B = "0123456789abcdef".repeat(4);

/** A third relay key. */
export const KEY_C = "fedcba9876543210".repeat(4);

/**
 * A row every fixture table starts with and no exchange maps: the scripts must
 * never print it.
 */
export const KEY_LISTED = "5".repeat(64);

/** One day in seconds. */
export const DAY = 86400;

/** Matches a run of 64 hex characters, the form of a key. */
export const HEX64 = /[0-9a-f]{64}/;

/**
 * The module refuses to run as root against a root-owned table, and a root
 * process ignores the file modes the failure tests set.
 */
export const runningAsRoot = process.getuid?.() === 0;

const TURN_SECRET_SCHEMA =
  "CREATE TABLE turn_secret (realm varchar(127) default '', value varchar(256), primary key (realm,value))";

/**
 * Runs Python against the fixture's module with the given arguments and
 * returns its JSON output.
 */
export const python = (code, args = [], env = {}) => {
  const result = spawnSync("python3", ["-B", "-c", code, ...args], {
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: relay, ...env },
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim() === "" ? undefined : JSON.parse(result.stdout);
};

const READ_TABLE = `
import json, sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
rows = sorted(conn.execute("SELECT realm, value FROM turn_secret").fetchall())
try:
    mapping = conn.execute(
        "SELECT exchange_id, realm, key, registered_at, max_age_days FROM alcove_exchange ORDER BY exchange_id"
    ).fetchall()
except sqlite3.OperationalError:
    mapping = []
print(json.dumps({"rows": rows, "mapping": mapping}))
`;

const tmpDirs = [];

/** Removes every fixture host made so far, read-only files included. */
export const removeFixtureHosts = () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    spawnSync("chmod", ["-R", "u+rwx", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
};

let turndbBytes;

// The table as coturn leaves it, built once per test file.
const seededTurndb = () => {
  if (turndbBytes === undefined) {
    const dir = mkdtempSync(join(tmpdir(), "relay-turndb-"));
    const path = join(dir, "turndb");
    python(
      `import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute(${JSON.stringify(TURN_SECRET_SCHEMA)})
conn.execute("INSERT INTO turn_secret VALUES (?, ?)", (sys.argv[2], sys.argv[3]))
conn.commit()`,
      [path, REALM, KEY_LISTED],
    );
    turndbBytes = readFileSync(path);
    rmSync(dir, { recursive: true, force: true });
  }
  return turndbBytes;
};

/**
 * A new host: a turndb holding KEY_LISTED, stubbed `sleep`, container
 * runtimes, and external-IP helper, and a python3 that records its arguments.
 * Returns the calls a test makes on it, with its paths and environment.
 */
export const fixtureHost = () => {
  const root = mkdtempSync(join(tmpdir(), "relay-fixture-"));
  tmpDirs.push(root);
  const turndb = join(root, "turndb");
  writeFileSync(turndb, seededTurndb());
  // No stub here answers differently after a pause, so verify.sh's sleeps are
  // skipped; a test of a wait puts the real sleep earlier on PATH.
  const sleepStub = join(root, "sleep");
  writeFileSync(sleepStub, "#!/bin/bash\nexit 0\n");
  chmodSync(sleepStub, 0o755);
  // verify.sh's TURNS client runs through the runtime; it gets no answer. The
  // runtime stubs and the python3 wrapper record every argument list they are
  // started with.
  const argvLog = join(root, "python-argv.log");
  writeFileSync(argvLog, "");
  const runtimeLog = join(root, "runtime-argv.log");
  writeFileSync(runtimeLog, "");
  for (const runtime of ["docker", "podman"]) {
    const stub = join(root, runtime);
    writeFileSync(
      stub,
      `#!/bin/bash\nprintf '%s %s\\n' '${runtime}' "$*" >> '${runtimeLog}'\nexit 0\n`,
    );
    chmodSync(stub, 0o755);
  }
  const realPython = process.env.PATH.split(":")
    .map((dir) => join(dir, "python3"))
    .find(existsSync);
  const pythonStub = join(root, "python3");
  // verify.sh's UDP probes ask port 3478, where nothing here listens: they
  // are answered at once, as unanswered, rather than after their retries.
  writeFileSync(
    pythonStub,
    `#!/bin/bash\nprintf '%s\\n' "$*" >> '${argvLog}'\n[ "\${3:-}" != --udp ] || exit 3\nexec ${realPython} "$@"\n`,
  );
  chmodSync(pythonStub, 0o755);
  const ipHelper = join(root, "external-ip");
  writeFileSync(ipHelper, "#!/bin/bash\necho 192.0.2.10/10.0.0.5\n");
  chmodSync(ipHelper, 0o755);
  const envFile = join(root, "relay.env");
  writeFileSync(
    envFile,
    [
      `ALCOVE_RELAY_REALM=${REALM}`,
      "ALCOVE_RELAY_RUNTIME=docker",
      `ALCOVE_RELAY_EXTERNAL_IP_HELPER=${ipHelper}`,
      "",
    ].join("\n"),
  );
  const secretFile = join(root, "static-auth-secret");
  const conf = join(root, "turnserver.conf");
  const env = {
    ...process.env,
    PATH: `${root}:${process.env.PATH}`,
    PYTHONDONTWRITEBYTECODE: "1",
    ALCOVE_RELAY_ENV_FILE: envFile,
    ALCOVE_RELAY_TURNDB: turndb,
    ALCOVE_RELAY_SECRET_FILE: secretFile,
    ALCOVE_RELAY_CONF: conf,
    ALCOVE_RELAY_REGISTRAR_TOKEN_FILE: join(root, "registrar-token"),
    ALCOVE_RELAY_BUDGET_ROOT: root,
  };
  const budgetState = join(root, "var/lib/alcove-relay-budget");
  const runWith = (extraEnv, script, args, input = "") => {
    const result = spawnSync(BASH, [join(relay, script), ...args], {
      encoding: "utf8",
      env: { ...env, ...extraEnv },
      input,
    });
    for (const stream of [result.stdout, result.stderr]) {
      expect(stream).not.toContain(KEY_LISTED);
    }
    return result;
  };
  const state = () => python(READ_TABLE, [turndb]);
  return {
    register: (id, key, days = "none", extraEnv = {}) =>
      runWith(extraEnv, "register-exchange.sh", [id, days], `${key}\n`),
    registerArgs: (args, input) =>
      runWith({}, "register-exchange.sh", args, input),
    revoke: (id) => runWith({}, "revoke-exchange.sh", [id]),
    sweep: () => runWith({}, "sweep-exchanges.sh", []),
    // The sweep with Python's clock held at `seconds` since the epoch, so a
    // test reaches a lapse without waiting for it.
    sweepAt: (seconds) => {
      const clock = join(root, "clock");
      mkdirSync(clock, { recursive: true });
      writeFileSync(
        join(clock, "sitecustomize.py"),
        `import time\ntime.time = lambda: ${seconds}\n`,
      );
      return runWith({ PYTHONPATH: clock }, "sweep-exchanges.sh", []);
    },
    // Every run of the import is held to printing no key, on any path.
    importLegacy: (mapFile) => {
      const result = runWith(
        { ALCOVE_RELAY_LEGACY_MAPPING: mapFile },
        "import-legacy-mapping.sh",
        [],
      );
      for (const stream of [result.stdout, result.stderr]) {
        expect(stream).not.toMatch(HEX64);
      }
      return result;
    },
    // The files relay_budget.py leaves with the relays paused, or not: a count
    // of `sent` GB now, of a budget of 10.
    budget: ({ sent, paused, applied = true }) => {
      const now = nowSeconds();
      mkdirSync(budgetState, { recursive: true });
      writeFileSync(
        join(budgetState, "count"),
        JSON.stringify({
          boot_id: "boot-1",
          counters: {},
          buckets: { [now - (now % 300)]: sent * 1e9 },
          applied,
          limit: 10e9,
        }),
      );
      const pauseFile = join(budgetState, "paused");
      if (paused) writeFileSync(pauseFile, "");
      else rmSync(pauseFile, { force: true });
    },
    render: () => runWith({}, "render-config.sh", []),
    // No listener answers on the connect target, so the network probes fail
    // at once and the run reaches the secrets-table steps and its cleanup.
    verify: (extraEnv = {}) =>
      runWith(
        {
          ALCOVE_RELAY_VERIFY_CONNECT: "127.0.0.1",
          ALCOVE_RELAY_VERIFY_WAIT: "0",
          ...extraEnv,
        },
        "verify.sh",
        [],
      ),
    rows: () => state().rows.map(([realm, value]) => `${value}[${realm}]`),
    mapping: () =>
      state().mapping.map(([id, realm, key, at, days]) => ({
        id,
        realm,
        key,
        at,
        days,
      })),
    stamp: (id, registeredAt) =>
      python(
        `import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute("UPDATE alcove_exchange SET registered_at = ? WHERE exchange_id = ?", (int(sys.argv[3]), sys.argv[2]))
conn.commit()`,
        [turndb, id, String(registeredAt)],
      ),
    pythonArgv: () => readFileSync(argvLog, "utf8"),
    runtimeRuns: () =>
      readFileSync(runtimeLog, "utf8").split("\n").filter(Boolean),
    useRuntime: (runtime) =>
      writeFileSync(
        envFile,
        readFileSync(envFile, "utf8").replace(
          /^ALCOVE_RELAY_RUNTIME=.*$/m,
          `ALCOVE_RELAY_RUNTIME=${runtime}`,
        ),
      ),
    makeTableReadOnly: () => chmodSync(turndb, 0o444),
    makeTableUnopenable: () => chmodSync(turndb, 0o000),
    removeTable: () => rmSync(turndb),
    env,
    root,
    turndb,
    secretFile,
    conf: () => readFileSync(conf, "utf8"),
  };
};

/** A key as `rows()` reports it, under the fixture's realm. */
export const listed = (key) => `${key}[${REALM}]`;

/** The current Unix time in seconds. */
export const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * The managed-exchange record's max-age ceiling, read from the library rather
 * than restated, so the module's bound cannot drift from the record's.
 */
export const MAX_TOKEN_MAX_AGE_DAYS = Number(
  /export const MAX_TOKEN_MAX_AGE_DAYS = (\d+);/.exec(
    readFileSync(
      resolve(repo, "packages/connection-settings/src/connection.ts"),
      "utf8",
    ),
  )[1],
);

/** The relay owner's token the fixture registrars are given. */
export const REGISTRAR_TOKEN = "7".repeat(64);

/**
 * The directory of the file's certificate and key, set by the hooks
 * useRegistrarFixtures() registers.
 */
export let certDir;

const makeCertificate = () => {
  certDir = mkdtempSync(join(tmpdir(), "relay-registrar-cert-"));
  const made = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-days",
      "2",
      "-subj",
      "/CN=relay.example",
      "-addext",
      "subjectAltName=DNS:relay.example,IP:127.0.0.1",
      "-keyout",
      join(certDir, "privkey.pem"),
      "-out",
      join(certDir, "fullchain.pem"),
    ],
    { encoding: "utf8" },
  );
  expect(made.status, made.stderr).toBe(0);
};

/** The registrar processes the current test has started. */
export const registrars = [];

/** Every response header block the registrar sent in this test file. */
export const seenHeaders = [];

/** Fails if any answer in seenHeaders allowed credentials. */
export const expectNoCredentialsAllowed = () => {
  for (const headers of seenHeaders) {
    if (typeof headers === "string") {
      expect(headers).not.toMatch(/access-control-allow-credentials/i);
    } else {
      expect(headers).not.toHaveProperty("access-control-allow-credentials");
    }
  }
};

/**
 * The certificate the file's registrars serve, their shutdown after each test,
 * and the check that none of their answers allowed credentials.
 */
export const useRegistrarFixtures = () => {
  beforeAll(makeCertificate);
  afterEach(() => {
    while (registrars.length > 0) registrars.pop().kill();
  });
  afterAll(() => {
    rmSync(certDir, { recursive: true, force: true });
    expectNoCredentialsAllowed();
  });
};

/**
 * Writes `host`'s token file and returns the environment registrar.py and
 * verify.sh take there.
 */
export const registrarEnv = (host, token = REGISTRAR_TOKEN) => {
  const tokenFile = join(host.root, "registrar-token");
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  return {
    ...host.env,
    ALCOVE_RELAY_REALM: REALM,
    ALCOVE_RELAY_REGISTRAR_TOKEN_FILE: tokenFile,
    ALCOVE_RELAY_CERT_DIR: certDir,
  };
};

// A start takes well under a second; this bounds one that never listens, and
// once one has failed that way every later start fails at once, so a registrar
// that cannot start costs the file one bound rather than one per test.
const REGISTRAR_START_SECONDS = 15;
let registrarStartTimedOut = false;

/**
 * Starts the registrar on a free port and resolves once it is listening, with
 * the free loopback port it takes the front's connections on where `env` names
 * the registrar. `bounds` replaces module constants, by name, before it
 * starts, and `preamble` is Python run after them, with `registrar` imported.
 */
export const startRegistrarWith = (env, bounds = {}, preamble = "") =>
  new Promise((resolvePort, reject) => {
    if (registrarStartTimedOut) {
      reject(
        new Error(
          `an earlier registrar.py start in this file did not listen within ${REGISTRAR_START_SECONDS}s`,
        ),
      );
      return;
    }
    const assignments = Object.entries(bounds)
      .map(([name, value]) => `registrar.${name} = ${JSON.stringify(value)}\n`)
      .join("");
    const child = spawn(
      "python3",
      Object.keys(bounds).length === 0 && preamble === ""
        ? [join(relay, "registrar.py")]
        : [
            "-B",
            "-c",
            `import registrar\n${assignments}${preamble}registrar.main()`,
          ],
      {
        env: {
          ...env,
          PYTHONPATH: relay,
          ALCOVE_RELAY_REGISTRAR_PORT: "0",
          ALCOVE_RELAY_REGISTRAR_FRONT_PORT: "0",
        },
      },
    );
    registrars.push(child);
    const log = { stderr: "", stdout: "" };
    const deadline = setTimeout(() => {
      registrarStartTimedOut = true;
      child.kill();
      reject(
        new Error(
          `registrar.py did not listen within ${REGISTRAR_START_SECONDS}s: ${log.stderr}`,
        ),
      );
    }, REGISTRAR_START_SECONDS * 1000);
    child.stderr.on("data", (chunk) => {
      log.stderr += chunk;
    });
    child.stdout.on("data", (chunk) => {
      log.stdout += chunk;
      const match = /listening on port (\d+)/.exec(log.stdout);
      if (match) {
        clearTimeout(deadline);
        const front =
          /listening for the 443 front on 127\.0\.0\.1 port (\d+)/.exec(
            log.stdout,
          );
        resolvePort({
          port: Number(match[1]),
          frontPort: front ? Number(front[1]) : undefined,
          log,
        });
      }
    });
    child.on("exit", (code) => {
      clearTimeout(deadline);
      reject(new Error(`registrar exited ${code}: ${log.stderr}`));
    });
  });

/** Starts the registrar on a fixture host with the relay owner's token. */
export const startRegistrar = (host, bounds = {}) =>
  startRegistrarWith(registrarEnv(host), bounds);

/**
 * One HTTPS request to the registrar; its response headers join seenHeaders.
 */
export const call = (port, method, path, { token, body, headers = {} } = {}) =>
  new Promise((resolveResponse, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(body);
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        servername: "relay.example",
        ca: readFileSync(join(certDir, "fullchain.pem")),
        headers: {
          ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
          ...(payload === undefined
            ? {}
            : { "Content-Length": String(payload.length) }),
          ...headers,
        },
      },
      (res) => {
        let text = "";
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => {
          seenHeaders.push(res.headers);
          resolveResponse({
            status: res.statusCode,
            headers: res.headers,
            text,
          });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });

/**
 * Writes raw requests on one connection and resolves with everything the
 * registrar sends back once it closes the connection. `encoding` "latin1"
 * sends each character below 256 as its one byte.
 */
export const callRaw = (port, requests, encoding = "utf8") =>
  new Promise((resolveText, reject) => {
    const socket = connect(
      {
        host: "127.0.0.1",
        port,
        servername: "relay.example",
        ca: readFileSync(join(certDir, "fullchain.pem")),
      },
      () => socket.write(requests.join(""), encoding),
    );
    let text = "";
    socket.on("data", (chunk) => {
      text += chunk;
    });
    socket.on("end", () => {
      seenHeaders.push(text);
      resolveText(text);
    });
    socket.on("error", reject);
  });

/** One HTTP/1.1 request as text, for callRaw. */
export const rawRequest = (method, path, headers, body = "") =>
  [
    `${method} ${path} HTTP/1.1`,
    "Host: relay.example",
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    `Content-Length: ${Buffer.byteLength(body)}`,
    "",
    body,
  ].join("\r\n");

/** The JSON body of a key write, with `maxAgeDays` inserted as written. */
export const keyBody = (key, maxAgeDays = "null") =>
  `{"key": ${JSON.stringify(key)}, "maxAgeDays": ${maxAgeDays}}`;

/** The refusal of a malformed exchange id. */
export const ID_REFUSAL =
  "exchange-id must be 1 to 128 of [A-Za-z0-9._-], not starting with '-' and not containing a run of 64 hex characters";

/** The refusal of a malformed key. */
export const KEY_REFUSAL = "key must be 64 lowercase hex characters [0-9a-f]";

/**
 * The lapse the registrar sets on a row enrolled without a token, in seconds.
 */
export const TOKENLESS_LIFETIME_SECONDS = 4200;

/**
 * A registrar with enrollment without a token turned on, and with a name, so
 * it also listens for the 443 front.
 */
export const startOpenRegistrar = (
  host,
  bounds = {},
  env = {},
  preamble = "",
) =>
  startRegistrarWith(
    {
      ...registrarEnv(host),
      ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT: "on",
      ALCOVE_RELAY_REGISTRAR_NAME: "registrar.relay.example",
      ...env,
    },
    bounds,
    preamble,
  );

/**
 * The routine rotation and revocation, each signed by the library's helper and
 * sent with no relay-owner token.
 */
export const proven = async (
  port,
  method,
  exchangeId,
  relayKey,
  { body = "", now = new Date(), headers = {} } = {},
) =>
  call(port, method, `/exchanges/${exchangeId}`, {
    body: body === "" ? undefined : body,
    headers: {
      Authorization: await relayRegistrarAuthorization({
        relayKey,
        method,
        exchangeId,
        body,
        now,
      }),
      ...headers,
    },
  });

/** Enrolls a key with the relay owner's token. */
export const enroll = async (port, exchangeId, key, maxAgeDays = "null") =>
  call(port, "POST", `/exchanges/${exchangeId}`, {
    token: REGISTRAR_TOKEN,
    body: keyBody(key, maxAgeDays),
  });

/**
 * The registrar's counters file on `host` as an object, empty when there is
 * none.
 */
export const readCounters = (host) => {
  const path = join(host.root, "registrar-counters");
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("=")),
  );
};
