import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The relay's certificate renewal, driven against a fixture host.
//
// What it stands in for: the ACME client the renewal invokes. `lego` and
// `acme.sh` are stubs on PATH that record their arguments and leave a
// certificate where the real client would, and the deploy hook beside the
// copied renew.sh is a stub, so the test needs no root, no network and no DNS.
//
// What it cannot reach: whether the real client accepts those arguments,
// writes the challenge where the CNAME points, or answers a TLS-ALPN-01
// validation the front passes it. A Let's Encrypt staging issuance on the host
// proves that (infra/relay/README.md, Certificates).

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";
const RENEW = resolve(repoRoot, "infra/relay/certs/renew.sh");

const REALM = "turn.example.org";
const REGISTRAR = "registrar.example.org";
const WEBSOCKET = "relay.example.org";
const CHALLENGE_DOMAIN = "challenge.example.net";

// The loopback port the 443 front passes a TLS-ALPN-01 validation to.
const ACME_TLS_PORT = /^ACME_TLS_PORT=(\d+)$/m.exec(
  readFileSync(resolve(repoRoot, "infra/relay/render-front.sh"), "utf8"),
)[1];

const tmpDirs = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    rmSync(tmpDirs.pop(), { recursive: true, force: true });
  }
});

const writeStub = (path, body) => {
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
};

const fixtureHost = ({ client, challengeDomain, challenge }) => {
  const root = mkdtempSync(join(tmpdir(), "relay-cert-renew-"));
  tmpDirs.push(root);
  const bin = join(root, "bin");
  const certs = join(root, "certs");
  const acmeHome = join(root, "acme");
  mkdirSync(bin);
  mkdirSync(certs);
  const args = join(root, "client-args");
  const token = join(root, "client-token");
  const hookRan = join(root, "hook-ran");

  copyFileSync(RENEW, join(certs, "renew.sh"));
  writeStub(join(certs, "deploy-hook.sh"), `touch '${hookRan}'`);
  writeStub(
    join(bin, "lego"),
    [
      `printf '%s\\n' "$@" > '${args}'`,
      `printenv CLOUDFLARE_DNS_API_TOKEN > '${token}' || echo unset > '${token}'`,
      `mkdir -p '${acmeHome}/certificates'`,
      `echo crt > '${acmeHome}/certificates/${REALM}.crt'`,
      `echo key > '${acmeHome}/certificates/${REALM}.key'`,
    ].join("\n"),
  );
  writeStub(
    join(bin, "acme.sh"),
    [
      `printf '%s\\n' "$@" > '${args}'`,
      `mkdir -p '${acmeHome}/${REALM}'`,
      `echo crt > '${acmeHome}/${REALM}/fullchain.cer'`,
      `echo key > '${acmeHome}/${REALM}/${REALM}.key'`,
    ].join("\n"),
  );

  const envFile = join(root, "relay.env");
  writeFileSync(
    envFile,
    [
      `ALCOVE_RELAY_REALM=${REALM}`,
      `ALCOVE_RELAY_REGISTRAR_NAME=${REGISTRAR}`,
      `ALCOVE_RELAY_WEBSOCKET_NAME=${WEBSOCKET}`,
      "",
    ].join("\n"),
  );
  const acmeEnv = join(root, "acme.env");
  writeFileSync(
    acmeEnv,
    [
      "ALCOVE_RELAY_ACME_EMAIL=relay-admin@example.org",
      `ALCOVE_RELAY_ACME_CLIENT=${client}`,
      ...(challenge === undefined
        ? []
        : [`ALCOVE_RELAY_ACME_CHALLENGE=${challenge}`]),
      "ALCOVE_RELAY_DNS_PROVIDER=cloudflare",
      `ALCOVE_RELAY_ACME_CHALLENGE_DOMAIN=${challengeDomain ?? ""}`,
      "CLOUDFLARE_DNS_API_TOKEN=placeholder-not-a-token",
      "",
    ].join("\n"),
  );

  /** renew.sh's result, and the arguments the client was called with, if any. */
  const attempt = (extraEnv = {}) => {
    const result = spawnSync(BASH, [join(certs, "renew.sh")], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        ALCOVE_RELAY_ENV_FILE: envFile,
        ALCOVE_RELAY_ACME_ENV: acmeEnv,
        ALCOVE_RELAY_ACME_HOME: acmeHome,
        ...extraEnv,
      },
    });
    return {
      result,
      args: existsSync(args)
        ? readFileSync(args, "utf8").trimEnd().split("\n")
        : [],
    };
  };

  return {
    attempt,
    /** The token the client's environment held, or "unset". */
    clientToken: () => readFileSync(token, "utf8").trim(),
    run: (extraEnv) => {
      const { result, args: clientArgs } = attempt(extraEnv);
      expect(result.status, `renew.sh failed with:\n${result.stderr}`).toBe(0);
      expect(existsSync(hookRan)).toBe(true);
      return clientArgs;
    },
  };
};

const namesAfter = (args, flag) =>
  args.flatMap((arg, index) => (arg === flag ? [args[index + 1]] : []));

describe("the relay certificate renewal", () => {
  it("passes acme.sh the challenge domain after every name when one is set", () => {
    const args = fixtureHost({
      client: "acme.sh",
      challengeDomain: CHALLENGE_DOMAIN,
    }).run();
    const start = args.indexOf("-d");
    expect(args.slice(start, start + 12)).toEqual([
      "-d",
      REALM,
      "--challenge-alias",
      CHALLENGE_DOMAIN,
      "-d",
      REGISTRAR,
      "--challenge-alias",
      CHALLENGE_DOMAIN,
      "-d",
      WEBSOCKET,
      "--challenge-alias",
      CHALLENGE_DOMAIN,
    ]);
  });

  it("passes acme.sh no challenge alias when no challenge domain is set", () => {
    const args = fixtureHost({ client: "acme.sh", challengeDomain: "" }).run();
    expect(namesAfter(args, "-d")).toEqual([REALM, REGISTRAR, WEBSOCKET]);
    expect(args).not.toContain("--challenge-alias");
  });

  it("gives lego the same arguments whether or not a challenge domain is set", () => {
    const withDomain = fixtureHost({
      client: "lego",
      challengeDomain: CHALLENGE_DOMAIN,
    }).run();
    const withoutDomain = fixtureHost({
      client: "lego",
      challengeDomain: "",
    }).run();
    expect(namesAfter(withDomain, "--domains")).toEqual([
      REALM,
      REGISTRAR,
      WEBSOCKET,
    ]);
    expect(withDomain.join("\n")).not.toContain(CHALLENGE_DOMAIN);
    const withoutPath = (args) =>
      args.filter((_, index) => args[index - 1] !== "--path");
    expect(withoutPath(withDomain)).toEqual(withoutPath(withoutDomain));
  });
});

describe("the relay certificate renewal by TLS-ALPN-01", () => {
  it("has lego listen where the front passes validations, for every name, with no credential in its environment", () => {
    const host = fixtureHost({ client: "lego", challenge: "tls-alpn-01" });
    const args = host.run();
    expect(namesAfter(args, "--tls.address")).toEqual([
      `127.0.0.1:${ACME_TLS_PORT}`,
    ]);
    expect(args).toContain("--tls");
    expect(args).not.toContain("--dns");
    expect(namesAfter(args, "--domains")).toEqual([
      REALM,
      REGISTRAR,
      WEBSOCKET,
    ]);
    expect(host.clientToken()).toBe("unset");
  });

  it("has lego listen on the address a first install names", () => {
    const args = fixtureHost({ client: "lego", challenge: "tls-alpn-01" }).run({
      ALCOVE_RELAY_ACME_TLS_ADDRESS: ":443",
    });
    expect(namesAfter(args, "--tls.address")).toEqual([":443"]);
  });

  it("renews by DNS-01 with the credential exported where the challenge is dns-01 or unset", () => {
    for (const challenge of ["dns-01", undefined]) {
      const host = fixtureHost({ client: "lego", challenge });
      const args = host.run();
      expect(namesAfter(args, "--dns")).toEqual(["cloudflare"]);
      expect(args).not.toContain("--tls");
      expect(host.clientToken()).toBe("placeholder-not-a-token");
    }
  });

  it("refuses TLS-ALPN-01 through acme.sh before it runs the client", () => {
    const { result, args } = fixtureHost({
      client: "acme.sh",
      challenge: "tls-alpn-01",
    }).attempt();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("through lego only");
    expect(args).toEqual([]);
  });

  it("refuses a challenge other than tls-alpn-01 or dns-01 before it runs the client", () => {
    const { result, args } = fixtureHost({
      client: "lego",
      challenge: "http-01",
    }).attempt();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ALCOVE_RELAY_ACME_CHALLENGE is 'http-01'");
    expect(args).toEqual([]);
  });
});
