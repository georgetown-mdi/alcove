import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// The three runtime checks the FIPS variant image rests on, each driven against
// the real tool rather than a model of it: the entrypoint preamble an operator
// reads at every container start, the engagement probe that preamble's verdict
// comes from, and the `sha256sum` invocation the image's whole Node runtime
// rests on.
//
// The preamble's provider line is an assurance line -- it is the only per-run
// signal that the module the image was built around is the one serving -- so
// what it declines to say matters as much as what it says. It performs no text
// parsing at all: the probe's exit status decides, the module's name and version
// come from the file the image's build wrote, and the probe's output is replayed
// verbatim on the failure path. `node` is stubbed on PATH rather than mocked out
// of the script, so the real shell runs, on a copy of the script with only the
// module file's path moved.
//
// What these cannot reach: the built image, a running FIPS provider, and the
// dispatch itself -- the script ends by exec'ing an absolute path that exists
// only inside the image, so the run exits non-zero after the preamble has been
// written. The preamble is what these cases read, and image_smoke.yaml covers
// the positive path against a real build.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const ENTRYPOINT = resolve(repoRoot, "docker-entrypoint-fips.sh");
const PROBE = resolve(repoRoot, "support/fips-probe/image-engagement.mjs");

const CERTIFIED_NAME = "Amazon Linux 2023 - OpenSSL FIPS Provider";
const CERTIFIED_MODULE = "3.2.2-799901ad7ab41d45";

let workdir;

afterEach(() => {
  if (workdir) rmSync(workdir, { recursive: true, force: true });
  workdir = undefined;
});

// The shells the preamble is driven under. This container's /bin/sh is dash,
// while Amazon Linux 2023's is bash, so the image runs the script under a shell
// the dev container does not have -- both are driven rather than assuming the
// two agree.
const SHELLS = [
  ["/bin/sh", "the dev container's /bin/sh"],
  ["/bin/bash", "bash, which is /bin/sh in the image"],
].filter(([path]) => existsSync(path));

const MODULE_FILE = "/etc/alcove/fips-module.env";

/** The module file as read-module.sh writes it, for the values given. */
const moduleFileText = ({
  name = CERTIFIED_NAME,
  version = CERTIFIED_MODULE,
} = {}) =>
  [
    name === null ? "" : `FIPS_MODULE_NAME='${name}'\n`,
    version === null ? "" : `FIPS_MODULE_VERSION='${version}'\n`,
  ].join("");

// Runs the entrypoint with a `node` on PATH that echoes its own argv, the
// FIPS_MODULE_VERSION it can see (`unset` when none), and the given text, then
// exits with the given status,
// standing in for the engagement probe the image ships. `moduleFile: null` is an
// image without the file. Returns everything written to stderr.
function runPreamble({
  shell = "/bin/sh",
  probeOutput = "",
  exitCode = 0,
  moduleFile = moduleFileText(),
  containerEnv = {},
  opensslOutput = null,
} = {}) {
  workdir = mkdtempSync(join(tmpdir(), "fips-entrypoint-"));
  const stub = join(workdir, "node");
  writeFileSync(
    stub,
    `#!/bin/sh\necho "ran: $*"\necho "handed version: \${FIPS_MODULE_VERSION-unset}"\ncat <<'PROBE'\n${probeOutput}\nPROBE\nexit ${exitCode}\n`,
  );
  chmodSync(stub, 0o755);
  if (opensslOutput !== null) {
    const openssl = join(workdir, "openssl");
    writeFileSync(
      openssl,
      `#!/bin/sh\ncat <<'PROVIDERS'\n${opensslOutput}\nPROVIDERS\n`,
    );
    chmodSync(openssl, 0o755);
  }

  const modulePath = join(workdir, "fips-module.env");
  if (moduleFile !== null) writeFileSync(modulePath, moduleFile);
  const source = readFileSync(ENTRYPOINT, "utf8");
  expect(source).toContain(`module_file=${MODULE_FILE}\n`);
  const script = join(workdir, "docker-entrypoint-fips.sh");
  writeFileSync(
    script,
    source.replace(
      `module_file=${MODULE_FILE}\n`,
      `module_file=${modulePath}\n`,
    ),
  );

  const result = spawnSync(shell, [script, "--help"], {
    encoding: "utf8",
    env: {
      ...process.env,
      ...containerEnv,
      PATH: `${workdir}:${process.env.PATH}`,
    },
  });
  return result.stderr;
}

// The preamble's own wording for the success line, asserted against instead of
// the shorter "FIPS provider active:". The failure path replays the probe's
// whole transcript into the same stream, so a negative assertion on a fragment
// the probe could also emit would fail for a reason unrelated to the preamble.
const SERVED_SENTENCE = "this container's crypto is served by";

for (const [shell, label] of SHELLS) {
  describe(`the FIPS entrypoint's provider report under ${label}`, () => {
    const run = (options = {}) => runPreamble({ ...options, shell });

    it("names the module the file holds when the probe exits zero", () => {
      const stderr = run({ exitCode: 0 });

      expect(stderr).toContain(
        `${SERVED_SENTENCE} ${CERTIFIED_NAME}, module ${CERTIFIED_MODULE} (probed`,
      );
    });

    it("names the file's module and hands the probe no version from the container", () => {
      const stderr = run({
        exitCode: 1,
        containerEnv: {
          FIPS_MODULE_NAME: "A module named at docker run",
          FIPS_MODULE_VERSION: "9.9.9-set-at-docker-run",
        },
      });

      expect(stderr).toContain(
        `(${CERTIFIED_NAME}, module ${CERTIFIED_MODULE})`,
      );
      expect(stderr).toContain("handed version: unset");
      expect(stderr).not.toContain("docker run");
      expect(stderr).not.toContain("9.9.9-set-at-docker-run");
    });

    // The assurance line is the only per-run signal that the module the image
    // was built around is the one serving, so a run that cannot name a module
    // says that rather than emit the sentence with nothing in its place.
    for (const [moduleFile, label] of [
      [null, "the module file is missing"],
      [moduleFileText({ version: "" }), "the version in it is empty"],
      [moduleFileText({ version: null }), "it has no version"],
      [moduleFileText({ name: "" }), "the name in it is empty"],
      [moduleFileText({ name: null }), "it has no name"],
    ]) {
      const containerEnv = {
        FIPS_MODULE_NAME: "A module named at docker run",
        FIPS_MODULE_VERSION: "9.9.9-set-at-docker-run",
      };

      it(`names no module, says why and still starts when ${label}`, () => {
        const stderr = run({ exitCode: 0, moduleFile, containerEnv });

        expect(stderr).toContain(SERVED_SENTENCE);
        expect(stderr).toContain("a module this run cannot name");
        expect(stderr).toContain("is missing or incomplete");
        expect(stderr).not.toContain("docker run");
        expect(stderr).not.toMatch(/\bmodule\s+\(probed/);
        expect(stderr).not.toContain("served by , module");
        expect(stderr).toContain("host kernel");
        expect(stderr).toContain("/app/docker-entrypoint.sh");
      });

      it(`names no module on the warning path either when ${label}`, () => {
        const stderr = run({
          exitCode: 1,
          moduleFile,
          containerEnv,
          probeOutput: "- fips.so was not mapped into the process",
        });

        expect(stderr).toContain("[Alcove] WARNING:");
        expect(stderr).toContain("a module this run cannot name");
        expect(stderr).not.toContain("docker run");
        expect(stderr).not.toMatch(/\(module *\)/);
      });
    }

    it("keeps the probe's transcript off the success path", () => {
      const stderr = run({
        exitCode: 0,
        probeOutput: "IMAGE ENGAGEMENT VERDICT: ENGAGED",
      });

      expect(stderr).not.toContain("IMAGE ENGAGEMENT VERDICT");
    });

    it("warns and replays the probe's reasons when the probe exits non-zero", () => {
      const stderr = run({
        exitCode: 1,
        probeOutput: "- fips.so was not mapped into the process",
      });

      expect(stderr).toContain("[Alcove] WARNING:");
      expect(stderr).toContain(
        "This image's cryptography is not running in the module it was built around.",
      );
      expect(stderr).toContain("- fips.so was not mapped into the process");
      expect(stderr).not.toContain(SERVED_SENTENCE);
    });

    it("runs the probe the image ships, by its in-image path", () => {
      // The stub echoes its argv, and the failure path replays that. The path
      // asserted here is the one scripts/dockerfile-freeze.test.mjs requires
      // the runtime stage to COPY, which is what binds the two files together.
      const stderr = run({ exitCode: 1 });

      expect(stderr).toContain("ran: /app/fips-probe/image-engagement.mjs");
    });

    // The Amazon Linux `openssl` CLI is a different libcrypto from the one
    // inside the `node` binary that runs Alcove, so a provider it reports as
    // active says nothing about the consumer Alcove uses. The preamble must
    // not consult it, whatever it says.
    it("does not believe the system openssl over the probe", () => {
      const stderr = run({
        exitCode: 1,
        opensslOutput: `Providers:
  fips
    name: OpenSSL FIPS Provider
    version: ${CERTIFIED_MODULE}
    status: active`,
      });

      expect(stderr).toContain("[Alcove] WARNING:");
      expect(stderr).not.toContain(SERVED_SENTENCE);
    });
  });
}

// The probe the preamble's verdict comes from, run as the committed file rather
// than as a reimplementation of its legs.
//
// Limit: nothing outside the built image can reach an ENGAGED verdict, there
// being no FIPS provider to load. The cases below are therefore written against
// the decision rule rather than against a fixed verdict -- each asserts that the
// failure list, the verdict and the exit status agree with the legs actually
// measured, which holds whatever the host serves. Whether Alcove's call shapes
// survive the certified module is CI's to measure against a real build.
describe("the engagement probe the image ships", () => {
  const result = spawnSync(process.execPath, [PROBE], {
    encoding: "utf8",
    cwd: repoRoot,
  });
  const line = result.stdout
    .split("\n")
    .find((l) => l.startsWith("IMAGE_ENGAGEMENT_JSON: "));
  const summary = JSON.parse(line.slice("IMAGE_ENGAGEMENT_JSON: ".length));

  // The primitives docs/COMPLIANCE_CRYPTOGRAPHY.md names as dispatching into
  // the validated module, each keyed to the leg that measures it and to the
  // sentence a failure of that leg writes. A claim added there without a leg here is a
  // claim nothing measures.
  const PRODUCT_LEGS = [
    ["aes256gcm_round_trip", "the AES-256-GCM round trip failed"],
    ["hkdf_derive_bits", "the HKDF-SHA-256 derivation failed"],
    ["hmac_sha256_sign", "the HMAC-SHA-256 signature failed"],
    ["sha256_digest", "the SHA-256 digest failed"],
    ["ecdh_p256_derive_bits", "the P-256 ECDH derivation failed"],
  ];

  it.each(PRODUCT_LEGS)("completes Alcove's %s call shape", (leg) => {
    expect(summary.operations[leg]).toEqual({ ok: true, error: null });
  });

  it("fails the run for every product call that did not complete", () => {
    for (const [leg, phrase] of PRODUCT_LEGS) {
      expect(summary.failures.some((f) => f.startsWith(phrase))).toBe(
        !summary.operations[leg].ok,
      );
    }
  });

  // Attribution rests entirely on these two: an AES success while MD5 also
  // succeeds is a default-provider success wearing the same face.
  const CONTROLS = [
    ["md5_digest", "an MD5 digest"],
    ["rsa1024_keygen", "an RSA-1024 keygen"],
  ];

  it("fails the run when a control no FIPS provider serves succeeded", () => {
    for (const [leg, phrase] of CONTROLS) {
      expect(
        summary.failures.some((f) => f.startsWith(`${phrase} succeeded`)),
      ).toBe(summary.operations[leg].ok);
    }
  });

  it("passes a control only when OpenSSL refused it", () => {
    for (const [leg, phrase] of CONTROLS) {
      expect(summary.failures.some((f) => f.startsWith(phrase))).toBe(
        !summary.operations[leg].refused_by_openssl,
      );
    }
  });

  it("fails the run when fips.so was not mapped into the process", () => {
    expect(summary.failures.some((f) => f.includes("fips.so was not"))).toBe(
      !summary.fips_module_mapped,
    );
  });

  it("gates on the failures it listed, and says which verdict that is", () => {
    // The property the entrypoint and image_smoke.yaml both read: exit status
    // is the verdict, so a listed failure can never exit 0.
    expect(result.status === 0).toBe(summary.failures.length === 0);
    expect(summary.verdict).toBe(
      summary.failures.length === 0 ? "ENGAGED" : "NOT ENGAGED",
    );
    expect(result.stdout).toContain(
      `IMAGE ENGAGEMENT VERDICT: ${summary.verdict}`,
    );
  });

  it("records the X25519 observation without gating on it", () => {
    // Build-dependent -- the certified Amazon Linux module has no X25519
    // and other FIPS builds do -- so it is recorded and never a failure.
    expect(summary.operations.x25519_derive_bits).toBeDefined();
    expect(summary.failures.some((f) => f.includes("X25519"))).toBe(false);
  });

  // docs/COMPLIANCE_CONTROLS.md states what an engaged transcript showed of
  // these two legs, which holds only while a failure of either fails the run.
  const ROTATION_LEGS = [
    ["rotation_value_draw", "the rotation value draw failed"],
    ["aes_kw_wrap_round_trip", "the AES-KW wrap round trip failed"],
  ];

  it.each(ROTATION_LEGS)("completes the rotation's %s call shape", (leg) => {
    expect(summary.operations[leg]).toEqual({ ok: true, error: null });
  });

  it("fails the run for every rotation call that did not complete", () => {
    for (const [leg, phrase] of ROTATION_LEGS) {
      expect(summary.failures.some((f) => f.startsWith(phrase))).toBe(
        !summary.operations[leg].ok,
      );
    }
  });

  // Outside the image both legs complete, so the case above never sees one
  // fail. These make the call refuse in the probe's own process, through a
  // module preloaded with --import, and run the committed probe unchanged.
  const REFUSALS = [
    [
      "the draw",
      "rotation_value_draw",
      `const generateKey = crypto.subtle.generateKey.bind(crypto.subtle);
crypto.subtle.generateKey = async (algorithm, ...rest) => {
  if (algorithm?.name === "HMAC") throw new Error("stubbed draw refusal");
  return generateKey(algorithm, ...rest);
};`,
    ],
    [
      "the AES-KW wrap",
      "aes_kw_wrap_round_trip",
      `crypto.subtle.wrapKey = async () => {
  throw new Error("stubbed AES-KW refusal");
};`,
    ],
  ];

  function runProbeWithPreload(preload) {
    workdir = mkdtempSync(join(tmpdir(), "fips-probe-preload-"));
    const preloadPath = join(workdir, "preload.mjs");
    writeFileSync(preloadPath, `${preload}\n`);

    const run = spawnSync(
      process.execPath,
      ["--import", pathToFileURL(preloadPath).href, PROBE],
      { encoding: "utf8", cwd: repoRoot },
    );
    const runLine = run.stdout
      .split("\n")
      .find((l) => l.startsWith("IMAGE_ENGAGEMENT_JSON: "));
    return {
      status: run.status,
      summary: JSON.parse(runLine.slice("IMAGE_ENGAGEMENT_JSON: ".length)),
    };
  }

  it.each(REFUSALS)(
    "fails the run when %s is refused",
    (_label, leg, preload) => {
      const refused = runProbeWithPreload(preload);
      const phrase = ROTATION_LEGS.find(([key]) => key === leg)[1];

      expect(refused.summary.operations[leg].ok).toBe(false);
      expect(refused.summary.failures.some((f) => f.startsWith(phrase))).toBe(
        true,
      );
      expect(refused.summary.verdict).toBe("NOT ENGAGED");
      expect(refused.status).not.toBe(0);
    },
  );

  // Outside the image both controls succeed. These make each one fail in the
  // probe's own process, once with an error OpenSSL raised and once with an
  // error Node raised before reaching OpenSSL, both real: a keygen below the
  // default provider's own 512-bit minimum, a negative modulus Node's argument
  // check rejects, and a digest name Node cannot resolve. The rebound export
  // reaches the probe's named import through syncBuiltinESMExports.
  const OPENSSL_RSA_REFUSAL = "modulusLength: 256";
  const CONTROL_REFUSALS = [
    {
      leg: "rsa1024_keygen",
      phrase: "an RSA-1024 keygen",
      byOpenssl: `import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
const generateKeyPair = crypto.generateKeyPair;
crypto.generateKeyPair = (type, options, callback) =>
  generateKeyPair(type, { ...options, ${OPENSSL_RSA_REFUSAL} }, callback);
syncBuiltinESMExports();`,
      byNode: `import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
const generateKeyPair = crypto.generateKeyPair;
crypto.generateKeyPair = (type, options, callback) =>
  generateKeyPair(type, { ...options, modulusLength: -1 }, callback);
syncBuiltinESMExports();`,
    },
    {
      leg: "md5_digest",
      phrase: "an MD5 digest",
      byOpenssl: `import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
const createHash = crypto.createHash;
crypto.createHash = (algorithm, ...rest) => {
  if (algorithm === "md5") {
    crypto.generateKeyPairSync("rsa", { ${OPENSSL_RSA_REFUSAL} });
  }
  return createHash(algorithm, ...rest);
};
syncBuiltinESMExports();`,
      byNode: `import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
const createHash = crypto.createHash;
crypto.createHash = (algorithm, ...rest) =>
  createHash(algorithm === "md5" ? "no-such-digest" : algorithm, ...rest);
syncBuiltinESMExports();`,
    },
  ];

  it.each(CONTROL_REFUSALS)(
    "counts $phrase refused by OpenSSL as the provider's refusal",
    ({ leg, phrase, byOpenssl }) => {
      const refused = runProbeWithPreload(byOpenssl);

      expect(refused.summary.operations[leg]).toMatchObject({
        ok: false,
        refused_by_openssl: true,
      });
      expect(refused.summary.operations[leg].error).toContain("[ERR_OSSL_");
      expect(refused.summary.failures.some((f) => f.startsWith(phrase))).toBe(
        false,
      );
    },
  );

  it.each(CONTROL_REFUSALS)(
    "fails the run when $phrase fails outside OpenSSL",
    ({ leg, phrase, byNode }) => {
      const refused = runProbeWithPreload(byNode);

      expect(refused.summary.operations[leg]).toMatchObject({
        ok: false,
        refused_by_openssl: false,
      });
      expect(
        refused.summary.failures.some((f) =>
          f.startsWith(`${phrase} failed outside OpenSSL`),
        ),
      ).toBe(true);
      expect(refused.summary.verdict).toBe("NOT ENGAGED");
      expect(refused.status).not.toBe(0);
    },
  );
});

// The tarball fetched in Dockerfile.fips's nodebase stage is checked against a
// per-architecture sha256 committed in that same RUN, by piping one checksum
// line into `sha256sum -c -`. That the check fails closed is the property the
// image's whole Node runtime rests on, and CONTRIBUTING.md, Code Conventions, asks for
// such a claim as a check rather than a Dockerfile comment, which cannot fail. These
// run the real tool through a real shell pipeline rather than modelling either.
//
// Every digest below is 64 hex characters, valid or not, because coreutils
// rejects a line it cannot read as a checksum with a different message and the
// same exit status (`no properly formatted checksum lines found`): a short
// placeholder digest makes a case exit non-zero for that reason instead of the
// one it names.
//
// Limit: this runs whatever coreutils the dev container has, not Amazon
// Linux 2023's coreutils-single, which is what the build will actually use.
describe("the Node tarball checksum check", () => {
  function checkAgainstCommittedHash({ hash, tarball, bytes }) {
    workdir = mkdtempSync(join(tmpdir(), "fips-shasums-"));
    writeFileSync(join(workdir, tarball), bytes);

    return spawnSync(
      "/bin/sh",
      ["-c", `echo "${hash}  ${tarball}" | sha256sum -c -`],
      {
        cwd: workdir,
        encoding: "utf8",
      },
    );
  }

  const TARBALL = "node-v26.7.0-linux-x64.tar.xz";
  const TARBALL_BYTES = "hello\n";
  // sha256 of TARBALL_BYTES, standing in for the x64 hash the Dockerfile
  // commits beside node_arch=x64.
  const ITS_HASH =
    "5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03";
  // A well-formed digest of no file here, standing in for the hash the
  // Dockerfile commits for the other architecture.
  const OTHER_ARCH_HASH = "0".repeat(64);

  it("verifies the tarball when its bytes match the committed hash", () => {
    const result = checkAgainstCommittedHash({
      hash: ITS_HASH,
      tarball: TARBALL,
      bytes: TARBALL_BYTES,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`${TARBALL}: OK`);
    expect(result.stderr).toBe("");
  });

  it("fails when the tarball's bytes do not match the committed hash", () => {
    const result = checkAgainstCommittedHash({
      hash: ITS_HASH,
      tarball: TARBALL,
      bytes: "tampered\n",
    });

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain(`${TARBALL}: FAILED`);
  });

  // The hash is selected by the same `case` arm that selects the tarball name,
  // so an arm pairing the two wrongly would check an intact tarball against the
  // other architecture's hash. That direction has to fail too, or the pairing
  // is doing no work.
  it("fails when an intact tarball is checked against the other architecture's hash", () => {
    const result = checkAgainstCommittedHash({
      hash: OTHER_ARCH_HASH,
      tarball: TARBALL,
      bytes: TARBALL_BYTES,
    });

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain(`${TARBALL}: FAILED`);
    expect(result.stderr).not.toContain("no properly formatted checksum lines");
  });
});
