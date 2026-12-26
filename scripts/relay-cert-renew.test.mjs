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
// certificate for the names given where the real client would, and the deploy
// hook beside the copied renew.sh is a stub, so the test needs no root, no
// network and no DNS.
//
// What it cannot reach: whether the real client accepts those arguments or
// answers a TLS-ALPN-01 validation the front passes it. A Let's Encrypt staging
// issuance on the host proves that (infra/relay/README.md, Certificates).

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";
const RENEW = resolve(repoRoot, "infra/relay/certs/renew.sh");

const REALM = "turn.example.org";
const REGISTRAR = "registrar.example.org";
const WEBSOCKET = "relay.example.org";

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

// certify <crt> <key> <name>...: a certificate for the names, spelled as an
// authority puts them in one.
const CERTIFY = `certify() {
  local crt="$1" key="$2" name san=""
  shift 2
  for name; do
    san="$san,DNS:$(printf '%s' "\${name%.}" | tr '[:upper:]' '[:lower:]')"
  done
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 90 \\
    -keyout "$key" -out "$crt" -subj /CN=stub -addext "subjectAltName=\${san#,}" 2>/dev/null
}`;

/** Sets `names` to the values `flag` has among the stub's arguments. */
const namesGiven = (flag) =>
  `names=(); previous=; for arg; do [ "$previous" != ${flag} ] || names+=("$arg"); previous="$arg"; done`;

const fixtureHost = ({
  client,
  challenge,
  realm = REALM,
  names = [
    `ALCOVE_RELAY_REGISTRAR_NAME=${REGISTRAR}`,
    `ALCOVE_RELAY_WEBSOCKET_NAME=${WEBSOCKET}`,
  ],
}) => {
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
  writeStub(
    join(certs, "deploy-hook.sh"),
    `printf '%s\\n' "$ALCOVE_RELAY_CERT_SOURCE" "$ALCOVE_RELAY_KEY_SOURCE" > '${hookRan}'`,
  );
  writeStub(
    join(bin, "lego"),
    [
      `printf '%s\\n' "$@" > '${args}'`,
      `printenv CLOUDFLARE_DNS_API_TOKEN > '${token}' || echo unset > '${token}'`,
      CERTIFY,
      namesGiven("--domains"),
      `mkdir -p '${acmeHome}/certificates'`,
      `certify "${acmeHome}/certificates/\${names[0]}.crt" "${acmeHome}/certificates/\${names[0]}.key" "\${names[@]}"`,
    ].join("\n"),
  );
  writeStub(
    join(bin, "acme.sh"),
    [
      `printf '%s\\n' "$@" > '${args}'`,
      CERTIFY,
      namesGiven("-d"),
      `mkdir -p "${acmeHome}/\${names[0]}_ecc"`,
      `certify "${acmeHome}/\${names[0]}_ecc/fullchain.cer" "${acmeHome}/\${names[0]}_ecc/\${names[0]}.key" "\${names[@]}"`,
    ].join("\n"),
  );

  const envFile = join(root, "relay.env");
  writeFileSync(
    envFile,
    [`ALCOVE_RELAY_REALM=${realm}`, ...names, ""].join("\n"),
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
    bin,
    root,
    acmeHome,
    hookRan: () => existsSync(hookRan),
    /** The certificate and key paths the deploy hook was last given. */
    deployed: () => readFileSync(hookRan, "utf8").trimEnd().split("\n"),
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
  it("gives acme.sh every name and no challenge alias", () => {
    const args = fixtureHost({ client: "acme.sh" }).run();
    expect(namesAfter(args, "-d")).toEqual([REALM, REGISTRAR, WEBSOCKET]);
    expect(args).not.toContain("--challenge-alias");
  });

  it("gives lego every name", () => {
    const args = fixtureHost({ client: "lego" }).run();
    expect(namesAfter(args, "--domains")).toEqual([
      REALM,
      REGISTRAR,
      WEBSOCKET,
    ]);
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

  it("gives lego every name of a list and TURN's further names, each once and the realm first", () => {
    const args = fixtureHost({
      client: "lego",
      challenge: "tls-alpn-01",
      names: [
        `ALCOVE_RELAY_REGISTRAR_NAME="${REGISTRAR} registrar.example.net"`,
        `ALCOVE_RELAY_WEBSOCKET_NAME="${WEBSOCKET}  relay.example.net"`,
        `ALCOVE_RELAY_TURN_NAMES="${REALM} turn.example.net"`,
      ],
    }).run();
    expect(namesAfter(args, "--domains")).toEqual([
      REALM,
      REGISTRAR,
      "registrar.example.net",
      WEBSOCKET,
      "relay.example.net",
      "turn.example.net",
    ]);
  });

  it.each([
    ["lego", "--domains"],
    ["acme.sh", "-d"],
  ])(
    "gives %s every name of lists written over several lines",
    (client, flag) => {
      const args = fixtureHost({
        client,
        names: [
          `ALCOVE_RELAY_REGISTRAR_NAME="${REGISTRAR}\nregistrar.example.net"`,
          `ALCOVE_RELAY_WEBSOCKET_NAME="\n  ${WEBSOCKET}\n  relay.example.net\n"`,
          `ALCOVE_RELAY_TURN_NAMES="turn.example.net\nturn.example.com"`,
        ],
      }).run();
      expect(namesAfter(args, flag)).toEqual([
        REALM,
        REGISTRAR,
        "registrar.example.net",
        WEBSOCKET,
        "relay.example.net",
        "turn.example.net",
        "turn.example.com",
      ]);
    },
  );

  it.each(["turn.example.org,turn.example.net", "t\u00fcrn.example.org"])(
    "refuses the realm %s before it runs the client",
    (realm) => {
      const { result, args } = fixtureHost({
        client: "lego",
        realm,
      }).attempt();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`ALCOVE_RELAY_REALM is '${realm}'`);
      expect(result.stderr).toContain("not a DNS name");
      expect(args).toEqual([]);
    },
  );

  const MISSPELLED_REALMS = ["TURN.example.org", `${REALM}.`];

  it.each(MISSPELLED_REALMS)(
    "refuses the realm %s before it runs lego, naming the spelling to use",
    (realm) => {
      const { result, args } = fixtureHost({ client: "lego", realm }).attempt();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`ALCOVE_RELAY_REALM is '${realm}'`);
      expect(result.stderr).toContain(`write it as ${REALM} there`);
      expect(args).toEqual([]);
    },
  );

  it.each(MISSPELLED_REALMS)("gives acme.sh the realm %s as given", (realm) => {
    const args = fixtureHost({ client: "acme.sh", realm }).run();
    expect(namesAfter(args, "-d")).toEqual([realm, REGISTRAR, WEBSOCKET]);
  });

  it("gives lego further names in lower case with no trailing dot", () => {
    const host = fixtureHost({
      client: "lego",
      challenge: "tls-alpn-01",
      names: [
        `ALCOVE_RELAY_REGISTRAR_NAME="Registrar.Example.ORG."`,
        `ALCOVE_RELAY_TURN_NAMES="${REALM.toUpperCase()}. Turn.Example.NET"`,
      ],
    });
    expect(namesAfter(host.run(), "--domains")).toEqual([
      REALM,
      REGISTRAR,
      "turn.example.net",
    ]);
  });

  it("fails naming a listed name the client left off the certificate", () => {
    const host = fixtureHost({ client: "lego" });
    writeStub(
      join(host.bin, "lego"),
      [
        CERTIFY,
        `mkdir -p '${host.acmeHome}/certificates'`,
        `certify '${host.acmeHome}/certificates/${REALM}.crt' '${host.acmeHome}/certificates/${REALM}.key' ${REALM} ${REGISTRAR}`,
      ].join("\n"),
    );
    const { result } = host.attempt();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `lego reported success, but the certificate at ${host.acmeHome}/certificates/${REALM}.crt does not hold ${WEBSOCKET},`,
    );
    expect(result.stderr).not.toContain("It still covers");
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

// The authority issues for every name in one order or for none, so one name it
// cannot validate fails the client's whole run.
describe("the relay certificate renewal where one name fails", () => {
  const NEW = "registrar.example.net";
  const LISTED = [
    `ALCOVE_RELAY_REGISTRAR_NAME="${REGISTRAR} ${NEW}"`,
    `ALCOVE_RELAY_WEBSOCKET_NAME=${WEBSOCKET}`,
  ];

  /**
   * A host whose client fails any run naming one of `failing`, logging the
   * names of each run, and which holds a certificate for `covered` with `days`
   * left, or none. As the real clients do, lego leaves a certificate that has
   * the names and 30 days; acme.sh stores in <realm>_ecc/, saves the names there
   * before it orders, and unless forced answers 2 where the saved names are
   * these and that certificate has 30 days. `rsa` puts the certificate held in
   * <realm>/ instead, where an RSA one is.
   */
  const hostWithFailure = ({
    client,
    challenge,
    covered,
    days,
    failing = [NEW],
    names = LISTED,
    rsa = false,
  }) => {
    const host = fixtureHost({ client, challenge, names });
    const { root, bin, acmeHome } = host;
    const runs = join(root, "client-runs");
    writeFileSync(runs, "");
    const refused = join(root, "failing-names");
    const setFailing = (list) => writeFileSync(refused, ` ${list.join(" ")} `);
    setFailing(failing);
    const lego = client === "lego";
    const stored = (dir) => [
      join(acmeHome, dir, "fullchain.cer"),
      join(acmeHome, dir, `${REALM}.key`),
    ];
    const [crt, key] = lego
      ? [
          join(acmeHome, "certificates", `${REALM}.crt`),
          join(acmeHome, "certificates", `${REALM}.key`),
        ]
      : stored(`${REALM}_ecc`);
    const [heldCrt, heldKey] = rsa ? stored(REALM) : [crt, key];
    const saved = join(acmeHome, `${REALM}_ecc`, "saved-names");
    mkdirSync(dirname(crt), { recursive: true });
    mkdirSync(dirname(heldCrt), { recursive: true });
    if (covered !== undefined) {
      const made = spawnSync(
        "openssl",
        [
          ...["req", "-x509", "-newkey", "rsa:2048", "-nodes"],
          ...["-keyout", heldKey, "-out", heldCrt, "-days", `${days}`],
          ...["-subj", `/CN=${REALM}`, "-addext"],
          `subjectAltName=${covered.map((name) => `DNS:${name}`).join(",")}`,
        ],
        { encoding: "utf8" },
      );
      expect(made.status, made.stderr).toBe(0);
      if (!lego && !rsa) writeFileSync(saved, `${covered.join(" ")}\n`);
    }
    const fresh = `openssl x509 -noout -checkend $((30 * 86400)) -in '${crt}' >/dev/null 2>&1`;
    const has = `openssl x509 -noout -text -in '${crt}' 2>/dev/null | grep -Eq "DNS:$name(,|$)"`;
    writeStub(
      join(bin, client),
      [
        `echo "$*" >> '${runs}'`,
        CERTIFY,
        namesGiven(flag[client]),
        ...(lego
          ? [
              `lacking=0; for name in "\${names[@]}"; do ${has} || lacking=1; done`,
              `if [ "$lacking" = 0 ] && ${fresh}; then exit 0; fi`,
            ]
          : [
              `case " $* " in *" --force "*) ;; *) if [ "$(cat '${saved}' 2>/dev/null)" = "\${names[*]}" ] && ${fresh}; then exit 2; fi ;; esac`,
              `echo "\${names[*]}" > '${saved}'`,
            ]),
        `for name in "\${names[@]}"; do case "$(cat '${refused}')" in *" $name "*) exit 1 ;; esac; done`,
        `certify '${crt}' '${key}' "\${names[@]}"`,
      ].join("\n"),
    );
    return {
      ...host,
      setFailing,
      certificate: () => readFileSync(crt, "utf8"),
      covers: () =>
        spawnSync("openssl", ["x509", "-noout", "-text", "-in", crt], {
          encoding: "utf8",
        }).stdout,
      runs: () =>
        readFileSync(runs, "utf8")
          .trimEnd()
          .split("\n")
          .map((line) => line.split(" ")),
    };
  };
  const flag = { lego: "--domains", "acme.sh": "-d" };
  const HELD = [REALM, REGISTRAR, WEBSOCKET];
  const ALL = [REALM, REGISTRAR, NEW, WEBSOCKET];

  it.each(["lego", "acme.sh"])(
    "renews a due certificate through %s for the names it has, and fails naming the one it lacks",
    (client) => {
      const host = hostWithFailure({ client, covered: HELD, days: 29 });
      const before = host.certificate();
      const { result } = host.attempt();
      const runs = host.runs();
      expect(runs.map((args) => namesAfter(args, flag[client]))).toEqual([
        ALL,
        HELD,
      ]);
      expect(runs[0]).not.toContain("--no-random-sleep");
      expect(runs[1].includes("--no-random-sleep")).toBe(client === "lego");
      expect(host.certificate()).not.toBe(before);
      expect(host.hookRan()).toBe(true);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`does not cover ${NEW},`);
    },
  );

  // lego decides whether the names the certificate has are due, so it is run
  // for them; acme.sh would reissue them due or not.
  it.each([
    ["lego", [ALL, HELD]],
    ["acme.sh", [ALL]],
  ])(
    "leaves a certificate that is not due as it is through %s, and fails naming the name it lacks",
    (client, expected) => {
      const host = hostWithFailure({ client, covered: HELD, days: 31 });
      const before = host.certificate();
      const { result } = host.attempt();
      expect(host.runs().map((args) => namesAfter(args, flag[client]))).toEqual(
        expected,
      );
      expect(host.certificate()).toBe(before);
      expect(host.hookRan()).toBe(true);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`does not cover ${NEW},`);
    },
  );

  describe.each(["lego", "acme.sh"])(
    "through %s, on the run after one that failed to add a name",
    (client) => {
      const failedOnce = () => {
        const host = hostWithFailure({ client, covered: HELD, days: 60 });
        expect(host.attempt().result.status).toBe(1);
        return host;
      };

      it("adds the name once it issues, though the certificate is not due", () => {
        const host = failedOnce();
        host.setFailing([]);
        const { result } = host.attempt();
        expect(result.status, result.stderr).toBe(0);
        expect(host.covers()).toContain(`DNS:${NEW}`);
        host.attempt();
        expect(host.runs().at(-1)).not.toContain("--force");
      });

      it("fails naming the name while it still does not issue", () => {
        const host = failedOnce();
        const { result } = host.attempt();
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(`does not cover ${NEW},`);
      });
    },
  );

  // The client would issue for these, under names the certificate then holds
  // spelled another way.
  describe.each(["lego", "acme.sh"])(
    "through %s, where a listed name is not a DNS name",
    (client) => {
      const hostListing = (names, options) =>
        hostWithFailure({
          client,
          covered: HELD,
          names: [
            `ALCOVE_RELAY_REGISTRAR_NAME="${REGISTRAR} ${names}"`,
            `ALCOVE_RELAY_WEBSOCKET_NAME=${WEBSOCKET}`,
          ],
          ...options,
        });
      const ordered = (host) =>
        host.runs().map((args) => namesAfter(args, flag[client]));

      it.each(["a.example.net,b.example.net", "b\u00fccher.example.net"])(
        "leaves %s out of every order, deploys, and fails naming it",
        (bad) => {
          const host = hostListing(bad, { days: 60, failing: [] });
          const before = host.certificate();
          for (const run of [1, 2]) {
            const { result } = host.attempt();
            expect(result.status, `run ${run}`).toBe(1);
            expect(result.stderr).toContain(`lists ${bad}, `);
            expect(result.stderr).toContain("not a DNS name");
          }
          expect(ordered(host)).toEqual([HELD, HELD]);
          expect(host.runs().flat()).not.toContain("--force");
          expect(host.certificate()).toBe(before);
          expect(host.hookRan()).toBe(true);
        },
      );

      it("still renews a due certificate for the names it has", () => {
        const host = hostListing("a_b.example.net", { days: 29, failing: [] });
        const before = host.certificate();
        expect(host.attempt().result.status).toBe(1);
        expect(ordered(host)).toEqual([HELD]);
        expect(host.certificate()).not.toBe(before);
        expect(host.hookRan()).toBe(true);
      });

      it("names it beside a DNS name that could not be issued", () => {
        const host = hostListing(`a,b ${NEW}`, { days: 60 });
        const { result } = host.attempt();
        expect(result.status).toBe(1);
        expect(ordered(host)[0]).toEqual(ALL);
        expect(result.stderr).toContain("lists a,b, ");
        expect(result.stderr).toContain(`does not cover ${NEW},`);
      });
    },
  );

  describe("through acme.sh, by where the certificate is stored", () => {
    const paths = (host, dir) => [
      `${host.acmeHome}/${dir}/fullchain.cer`,
      `${host.acmeHome}/${dir}/${REALM}.key`,
    ];
    const acmesh = (options) =>
      hostWithFailure({ client: "acme.sh", days: 60, ...options });

    it("deploys from <realm>_ecc/, and orders nothing again", () => {
      const host = acmesh({ covered: ALL, failing: [] });
      const before = host.certificate();
      host.run();
      host.run();
      expect(host.deployed()).toEqual(paths(host, `${REALM}_ecc`));
      expect(host.certificate()).toBe(before);
      expect(host.runs().flat()).not.toContain("--force");
    });

    it.each([
      ["has every name", ALL],
      ["lacks a name", HELD],
    ])(
      "deploys the new certificate over an older RSA one that %s, and issues no second",
      (_label, covered) => {
        const host = acmesh({ covered, rsa: true, failing: [] });
        host.run();
        expect(host.deployed()).toEqual(paths(host, `${REALM}_ecc`));
        const issued = host.certificate();
        host.run();
        expect(host.deployed()).toEqual(paths(host, `${REALM}_ecc`));
        expect(host.certificate()).toBe(issued);
        expect(host.runs().at(-1)).not.toContain("--force");
      },
    );

    it("deploys the RSA certificate in <realm>/ while no order succeeds", () => {
      const host = acmesh({ covered: HELD, rsa: true });
      for (const attempt of [1, 2]) {
        const { result } = host.attempt();
        expect(result.status, `run ${attempt}`).toBe(1);
        expect(result.stderr).toContain(`does not cover ${NEW},`);
        expect(host.deployed()).toEqual(paths(host, REALM));
      }
    });

    it("deploys from <realm>_ecc/ where renewing the held names is its first certificate", () => {
      const host = acmesh({ covered: HELD, rsa: true, days: 29 });
      host.attempt();
      expect(host.runs()).toHaveLength(2);
      expect(host.deployed()).toEqual(paths(host, `${REALM}_ecc`));
    });
  });

  it.each([
    ["lego", "tls-alpn-01", "DNS record holds this host's address"],
    ["lego", "dns-01", "DNS provider credential in"],
    ["acme.sh", "dns-01", "DNS provider credential in"],
  ])(
    "names through %s by %s what to check for the missing name",
    (client, challenge, check) => {
      const host = hostWithFailure({
        client,
        challenge,
        covered: HELD,
        days: 60,
      });
      const { result } = host.attempt();
      expect(result.stderr).toContain(check);
      expect(result.stderr.includes("DNS provider credential")).toBe(
        challenge === "dns-01",
      );
    },
  );

  it("fails where a name the certificate has cannot be renewed either", () => {
    const host = hostWithFailure({
      client: "lego",
      covered: HELD,
      days: 29,
      failing: [NEW, WEBSOCKET],
    });
    const { result } = host.attempt();
    expect(host.runs()).toHaveLength(2);
    expect(result.status).not.toBe(0);
    expect(host.hookRan()).toBe(false);
  });

  it.each([
    ["the certificate has every name", { covered: ALL, days: 29 }],
    ["there is no certificate", {}],
  ])("fails after one run where %s", (_label, stored) => {
    const host = hostWithFailure({ client: "lego", ...stored });
    const { result } = host.attempt();
    expect(host.runs()).toHaveLength(1);
    expect(result.status).toBe(1);
    expect(host.hookRan()).toBe(false);
  });
});
