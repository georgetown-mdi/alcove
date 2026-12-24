import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { baseImages, expectedReport } from "./fips-base-smoke.mjs";

// The build that layers Alcove onto an agency's FIPS base image
// (support/fips-base/). read-module.sh runs here under a real shell, with only
// the module's path moved and the base image's rpm, openssl and dnf stubbed.
// What a build produces, and what the image it makes does, is
// fips_base_image.yaml's to show.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(root, path), "utf8");
const MODULE_PATH = "/usr/lib64/ossl-modules/fips.so";

const listing = (fips) => `Providers:
  default
    name: OpenSSL Default Provider
    version: 3.5.8
    status: active
  fips
${fips.map((line) => `    ${line}`).join("\n")}`;

const AMAZON = [
  "name: Amazon Linux 2023 - OpenSSL FIPS Provider",
  "version: 3.2.2-799901ad7ab41d45",
  "status: active",
];
const RED_HAT = [
  "name: Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider",
  "version: 3.0.7-cda111b5812c30d4",
  "status: active",
];

// The whole PATH the script gets, so a machine's own openssl never answers.
const TOOLS = ["awk", "cat", "cut", "dirname", "mkdir", "sha256sum"];

let base;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "fips-base-"));
  mkdirSync(join(base, "bin"));
  for (const tool of TOOLS) {
    const { stdout } = spawnSync("/bin/sh", ["-c", `command -v ${tool}`], {
      encoding: "utf8",
    });
    symlinkSync(stdout.trim(), join(base, "bin", tool));
  }
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function stub(name, body) {
  const path = join(base, "bin", name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

function readModule({
  module = true,
  rpm = "echo provider-so-1-1.x86_64",
  openssl,
} = {}) {
  const so = join(base, "fips.so");
  if (module) writeFileSync(so, "a module\n");
  stub("rpm", rpm);
  if (openssl) stub("openssl", openssl);
  const script = join(base, "read-module.sh");
  writeFileSync(
    script,
    read("support/fips-base/read-module.sh").replace(MODULE_PATH, so),
  );
  const out = join(base, "out/fips-module.env");
  const result = spawnSync("/bin/sh", [script, out], {
    encoding: "utf8",
    env: { PATH: join(base, "bin") },
  });
  return { ...result, out, so };
}

/** An `openssl` that prints `text`. */
const prints = (text) => `cat <<'EOT'\n${text}\nEOT`;

/** What a shell reads back from the file, as entry.sh does. */
function sourced(file) {
  const { stdout } = spawnSync(
    "/bin/sh",
    [
      "-c",
      '. "$0"; printf "%s\\n" "$FIPS_MODULE_NAME" "$FIPS_MODULE_VERSION" "$FIPS_MODULE_PACKAGE" "$FIPS_MODULE_SHA256"',
      file,
    ],
    { encoding: "utf8" },
  );
  return stdout.trimEnd().split("\n");
}

describe("reading a base image's FIPS module", () => {
  it.each([
    [
      "Amazon Linux 2023",
      AMAZON,
      "Amazon Linux 2023 - OpenSSL FIPS Provider",
      "3.2.2-799901ad7ab41d45",
    ],
    [
      "Red Hat UBI",
      RED_HAT,
      "Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider",
      "3.0.7-cda111b5812c30d4",
    ],
  ])(
    "writes the name and version %s's module reports",
    (_label, fips, name, version) => {
      const { status, out } = readModule({ openssl: prints(listing(fips)) });
      expect(status).toBe(0);
      expect(sourced(out)).toEqual([
        name,
        version,
        "provider-so-1-1.x86_64",
        createHash("sha256").update("a module\n").digest("hex"),
      ]);
    },
  );

  it("refuses a base image with no module, and says what to install", () => {
    const { status, stderr } = readModule({ module: false });
    expect(status).toBe(1);
    expect(stderr).toMatch(
      /^This base image has no .*fips\.so\. Install its vendor's FIPS provider package in the base image, then build again\.$/m,
    );
  });

  it("refuses a module no package installed", () => {
    const { status, stderr } = readModule({ rpm: "exit 1" });
    expect(status).toBe(1);
    expect(stderr).toContain("belongs to no installed package");
  });

  it.each([
    ["the provider does not load", "exit 1", "did not load"],
    [
      "the provider is not active",
      prints(listing([AMAZON[0], AMAZON[1], "status: inactive"])),
      "is not active",
    ],
    [
      "only another provider is listed",
      prints(listing([]).replace("  fips\n", "")),
      "is not active",
    ],
    [
      "the module's name has a quote in it",
      prints(listing(["name: A Vendor's Provider", ...AMAZON.slice(1)])),
      "has a quote in it",
    ],
  ])("refuses the base image when %s", (_label, openssl, message) => {
    const { status, stderr } = readModule({ openssl });
    expect(status).toBe(1);
    expect(stderr).toContain(message);
  });

  it("refuses a module that installing openssl replaced", () => {
    stub("dnf", `echo replaced > ${join(base, "fips.so")}`);
    const { status, stderr } = readModule();
    expect(status).toBe(1);
    expect(stderr).toContain("Installing the openssl command replaced");
  });
});

describe("the recipe's Dockerfiles", () => {
  const recipe = read("support/fips-base/Dockerfile");
  const env = (dockerfile) =>
    Object.fromEntries(
      [...dockerfile.matchAll(/^ENV (\w+)=(.*)$/gm)].map((match) =>
        match.slice(1),
      ),
    );

  it("defaults the base image to a name no registry can serve", () => {
    expect(recipe).toMatch(
      /^ARG BASE_IMAGE=[a-z0-9-]+\.invalid\/[a-z0-9-]+:\S*BASE_IMAGE$/m,
    );
  });

  it("sets each variable the -fips image sets, with its value", () => {
    // NODE_VERSION's PATH and the module's name differ: layer.sh fills another
    // Node folder, and entry.sh names the base's own module.
    const { PATH, FIPS_MODULE_NAME, FIPS_MODULE_VERSION, ...shared } = env(
      read("Dockerfile.fips").split(/^FROM nodebase$/m)[1],
    );
    expect(PATH).toBeUndefined();
    expect([FIPS_MODULE_NAME, FIPS_MODULE_VERSION]).not.toContain(undefined);
    expect(env(recipe)).toEqual({
      ...shared,
      PATH: "/opt/alcove-node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    });
  });

  it("copies from the -fips image only paths that image has", () => {
    const fips = read("Dockerfile.fips");
    expect(fips).toContain(
      "COPY openssl-fips-only.cnf /etc/alcove/fips-only.cnf",
    );
    expect(fips).toContain("mkdir -p /opt/node;");
    expect(
      [...recipe.matchAll(/^COPY --from=alcove (\S+)/gm)].map(
        ([, path]) => path,
      ),
    ).toEqual(["/etc/alcove/fips-only.cnf", "/app"]);
    expect(recipe).toContain("from=alcove,source=/opt/node,");
  });

  it("swaps in the certified provider Dockerfile.fips pins", () => {
    const fips = read("Dockerfile.fips");
    const [name, version] = ["PACKAGE", "VERSION"].map(
      (part) =>
        new RegExp(`^ARG FIPS_PROVIDER_${part}=(\\S+)$`, "m").exec(fips)[1],
    );
    expect(read("support/fips-base/al2023-certified.Dockerfile")).toContain(
      `swap openssl-fips-provider-latest ${name}-${version} `,
    );
  });
});

describe("the base images CI builds on", () => {
  const images = baseImages();

  it("are Amazon Linux 2023 and UBI 9, each pinned by digest", () => {
    expect(images.map(({ name }) => name)).toEqual(["al2023", "ubi9"]);
    for (const { image } of images)
      expect(image).toMatch(/^[a-z0-9./-]+@sha256:[0-9a-f]{64}$/);
  });

  it("expects the report line the entrypoint prints for each module", () => {
    for (const base of images) {
      const [before, after] = expectedReport(base).split(
        `${base.moduleName}, module ${base.moduleVersion}`,
      );
      expect(read("docker-entrypoint-fips.sh")).toContain(
        `echo "${before}\${module_clause}${after}(probed`,
      );
    }
    expect(images[0].moduleName).toBe(
      "Amazon Linux 2023 - OpenSSL FIPS Provider",
    );
  });
});
