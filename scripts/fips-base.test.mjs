import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { workflowDocument } from "./lib/workflows.mjs";
import {
  alcoveLabels,
  baseImages,
  builtImage,
  expectedReport,
  publishedImageProblems,
  runsExpectedNode,
  unsignedPackageProblems,
} from "./fips-base-smoke.mjs";
import { ubi9Labels } from "./fips-ubi9-labels.mjs";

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
  env = {},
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
    env: { PATH: join(base, "bin"), ...env },
  });
  return { ...result, out, so };
}

/** An `openssl` that prints `text`. */
const prints = (text) => `cat <<'EOT'\n${text}\nEOT`;

/** What a shell reads back from the file, as the entrypoint does. */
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

  it("asks the module by its path, with no configuration, whatever the environment says", () => {
    // The stub answers Amazon's listing only for the call the script makes with
    // OPENSSL_CONF=/dev/null and fips.so's folder; any other call gets Red Hat's.
    const { status, out } = readModule({
      env: {
        OPENSSL_MODULES: join(base, "other-modules"),
        OPENSSL_CONF: join(base, "other.cnf"),
      },
      openssl: [
        `if [ "$OPENSSL_CONF" = /dev/null ] && [ "$*" = "list -providers -provider-path ${base} -provider fips" ]; then`,
        prints(listing(AMAZON)),
        "else",
        prints(listing(RED_HAT)),
        "fi",
      ].join("\n"),
    });
    expect(status).toBe(0);
    expect(sourced(out)).toEqual([
      "Amazon Linux 2023 - OpenSSL FIPS Provider",
      "3.2.2-799901ad7ab41d45",
      "provider-so-1-1.x86_64",
      createHash("sha256").update("a module\n").digest("hex"),
    ]);
  });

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
  ])("refuses the base image when %s", (_label, openssl, message) => {
    const { status, stderr } = readModule({ openssl });
    expect(status).toBe(1);
    expect(stderr).toContain(message);
  });

  it("writes a quote in the name, version or package so a shell reads it back", () => {
    const name = "'Agency' Vendor's Provider";
    const version = "3.0'7";
    const { status, out } = readModule({
      rpm: `echo "provider's-so-1-1.x86_64"`,
      openssl: prints(
        listing([`name: ${name}`, `version: ${version}`, "status: active"]),
      ),
    });
    expect(status).toBe(0);
    expect(sourced(out).slice(0, 3)).toEqual([
      name,
      version,
      "provider's-so-1-1.x86_64",
    ]);
  });

  it("refuses a module that installing openssl replaced", () => {
    stub("dnf", `echo replaced > ${join(base, "fips.so")}`);
    const { status, stderr } = readModule();
    expect(status).toBe(1);
    expect(stderr).toContain("Installing the openssl command replaced");
  });
});

describe("whether a base's package manager checks signatures", () => {
  const KEY = "gpgkey=file:///etc/pki/rpm-gpg/RPM-GPG-KEY-vendor";
  const ON = "[main]\ngpgcheck=1\n";
  const repo = (...lines) => `[repo]\nname=A repository\n${lines.join("\n")}\n`;
  const OFF = "the repository repo does not check package signatures";

  it.each([
    ["on in the repository", "[main]\n", repo("gpgcheck = True", KEY), []],
    ["inherited from main", ON, repo("enabled=1", KEY), []],
    ["off over an on main", ON, repo("gpgcheck=0", KEY), [OFF]],
    ["stated nowhere", "", repo(KEY), [OFF]],
    ["empty over an on main", ON, repo("gpgcheck=", KEY), [OFF]],
    ["commented out", "[main]\n#gpgcheck=1\n", repo(KEY), [OFF]],
    ["on with no gpgkey", ON, repo(), ["the repository repo names no gpgkey"]],
    [
      "on with an empty gpgkey",
      ON,
      repo("gpgkey="),
      ["the repository repo names no gpgkey"],
    ],
    [
      "on with its gpgkey on the next line",
      ON,
      repo("gpgkey=", "  file:///etc/pki/rpm-gpg/RPM-GPG-KEY-vendor"),
      [],
    ],
    [
      "off in a disabled repository",
      ON,
      `${repo(KEY)}\n[other]\nenabled = 0\ngpgcheck=0\n`,
      [],
    ],
    [
      "off in the second of two repositories",
      ON,
      `${repo(KEY)}\n[other]\ngpgcheck=0\n${KEY}\n`,
      ["the repository other does not check package signatures"],
    ],
    [
      "on, with every repository disabled",
      ON,
      repo("enabled=0", KEY),
      ["the base image enables no repository"],
    ],
  ])("reads a check that is %s", (_label, conf, repos, problems) => {
    expect(unsignedPackageProblems(conf, repos)).toEqual(problems);
  });
});

describe("clearing setuid and setgid bits", () => {
  it("clears them on every file under the folder, without following links", () => {
    const file = (path, mode) => {
      writeFileSync(join(base, path), "");
      chmodSync(join(base, path), mode);
    };
    const mode = (path) => statSync(join(base, path)).mode & 0o7777;
    mkdirSync(join(base, "tree/usr/bin"), { recursive: true });
    mkdirSync(join(base, "outside"));
    file("tree/usr/bin/su", 0o4755);
    file("tree/usr/bin/write", 0o2755);
    file("tree/both", 0o6711);
    file("tree/plain", 0o640);
    file("outside/su", 0o4755);
    symlinkSync(join(base, "outside"), join(base, "tree/linked-folder"));
    symlinkSync(join(base, "outside/su"), join(base, "tree/linked-file"));
    expect(mode("tree/usr/bin/write")).toBe(0o2755);

    const { status, stderr } = spawnSync(
      process.execPath,
      [resolve(root, "support/fips-base/clear-setuid.mjs"), join(base, "tree")],
      { encoding: "utf8" },
    );

    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(
      [
        "tree/usr/bin/su",
        "tree/usr/bin/write",
        "tree/both",
        "tree/plain",
        "outside/su",
      ].map(mode),
    ).toEqual([0o755, 0o755, 0o711, 0o640, 0o4755]);
  });

  // Only Linux file systems accept a name that is not UTF-8.
  it.runIf(process.platform === "linux")(
    "clears them on a file whose name is not UTF-8",
    () => {
      const path = Buffer.concat([
        Buffer.from(`${base}/`),
        Buffer.from([0xe9]),
      ]);
      writeFileSync(path, "");
      chmodSync(path, 0o4755);

      const { status } = spawnSync(process.execPath, [
        resolve(root, "support/fips-base/clear-setuid.mjs"),
        base,
      ]);

      expect(status).toBe(0);
      expect(statSync(path).mode & 0o7777).toBe(0o755);
    },
  );
});

describe("what the spec records of the UBI 9 base's module", () => {
  const section = read("docs/spec/CONTAINER_IMAGES.md")
    .split(/^(?=## )/m)
    .find((part) => part.startsWith("## What certificate 5573 attests\n"));
  const value = (fact) =>
    section?.match(new RegExp(`^\\| ${fact} \\| \`([^\`]+)\` \\|`, "m"))?.[1];

  // A failure here means the base moved to another package: read the
  // certificate's sources again before changing the section.
  it("is the package the image's list holds", () => {
    const [, version] = read("NOTICE-os-packages-fips-ubi9.tsv").match(
      /^openssl-fips-provider\t0:(\S+)\t/m,
    );
    expect(value("Package the image holds")).toBe(
      `openssl-fips-provider-${version}`,
    );
  });

  it("is the module version the built image must report", () => {
    const base = baseImages().find(({ name }) => name === "ubi9-node-minimal");
    expect(value("Module version")).toBe(base.moduleVersion);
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
    // PATH differs: layer.sh fills another Node folder.
    const { PATH, ...shared } = env(
      read("Dockerfile.fips").split(/^FROM nodebase$/m)[1],
    );
    expect(PATH).toBeUndefined();
    expect(env(recipe)).toEqual({
      ...shared,
      PATH: "/opt/alcove-node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    });
  });

  it("leaves the module file where the entrypoint reads it", () => {
    const path = "/etc/alcove/fips-module.env";
    expect(read("docker-entrypoint-fips.sh")).toContain(
      `module_file=${path}\n`,
    );
    expect(read("Dockerfile.fips")).toContain(`read-module.sh ${path};`);
    expect(recipe).toContain(
      `COPY --from=module /out/fips-module.env ${path}\n`,
    );
    expect(read("support/fips-base/layer.sh")).toContain(
      `grep -qF ${path} /app/docker-entrypoint-fips.sh`,
    );
  });

  it("runs the repository's scripts, mounted from a stage that copies them", () => {
    const scripts = ["read-module.sh", "layer.sh", "clear-setuid.mjs"];
    expect(recipe).toContain(
      `FROM scratch AS scripts\nCOPY ${scripts.join(" ")} /\n`,
    );
    const mounted = recipe.matchAll(
      /--mount=type=bind,from=scripts,source=\/([^,]+),target=\/tmp\/(\S+)/g,
    );
    expect([...mounted].map(([, source, target]) => [source, target])).toEqual(
      scripts.map((script) => [script, script]),
    );
    expect(recipe).toContain("sh /tmp/read-module.sh /out/fips-module.env\n");
    expect(recipe).toContain("sh /tmp/layer.sh\n");
  });

  it("starts the -fips image's own entrypoint", () => {
    expect(recipe).toContain('ENTRYPOINT ["/app/docker-entrypoint-fips.sh"]');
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

  it("are Amazon Linux 2023 and three Red Hat images, each pinned by digest", () => {
    expect(images.map(({ name }) => name)).toEqual([
      "al2023",
      "ubi9",
      "ubi10",
      "ubi9-node-minimal",
    ]);
    for (const { image } of images)
      expect(image).toMatch(/^[a-z0-9./-]+@sha256:[0-9a-f]{64}$/);
  });

  it("take the Red Hat Node image from the one FROM of the pin file", () => {
    const base = images.find(({ name }) => name === "ubi9-node-minimal");
    expect(read("support/fips-ubi9/Dockerfile").match(/^FROM .*$/gm)).toEqual([
      `FROM ${base.image}`,
    ]);
    expect(base.image).toMatch(
      /^registry\.access\.redhat\.com\/ubi9\/nodejs-26-minimal@/,
    );
  });

  it("label only the image a release publishes, as the release labels it", () => {
    const [labeled, ...others] = images.filter(({ labels }) => labels);
    expect(others).toEqual([]);
    expect(labeled.packageList).toBe("fips-ubi9");
    const alcove = alcoveLabels(read("Dockerfile.fips"));
    expect(alcove.map((label) => label.split("=")[0])).toEqual([
      "org.opencontainers.image.source",
      "org.opencontainers.image.description",
      "org.opencontainers.image.licenses",
    ]);
    expect(alcove[2]).toBe("org.opencontainers.image.licenses=Apache-2.0");
    expect(labeled.labels).toEqual(
      ubi9Labels([
        ...alcove,
        "org.opencontainers.image.version=unpublished",
        "org.opencontainers.image.revision=unpublished",
        "org.opencontainers.image.created=unpublished",
      ]),
    );
  });

  it("have an image a release may publish hold its base's packages and none of its base's labels", () => {
    const row = (name, version = "1.0", license = "MIT") =>
      `${name}\t0\t${version}\t1.el9\tx86_64\t${license}\n`;
    const base = {
      labels: { vendor: "Red Hat, Inc.", "vcs-type": "git" },
      packages: row("glibc") + row("nodejs") + row("openssl-libs"),
    };
    const built = { ...base, labels: { vendor: "Alcove", "vcs-type": "git" } };
    const problems = (change) =>
      publishedImageProblems("fips-ubi9", base, { ...built, ...change });
    expect(problems({})).toEqual([]);
    expect(
      problems({
        labels: base.labels,
        packages: row("glibc", "2.0") + row("nodejs") + row("libatomic"),
      }),
    ).toEqual([
      'vendor still has the base image\'s "Red Hat, Inc."',
      "the build added the package libatomic",
      "the build removed the package openssl-libs",
      "the build changed the package glibc",
    ]);
  });

  it("give that image the tag the workflow's own checks read", () => {
    const { smoke } = workflowDocument(
      root,
      ".github/workflows/fips_base_image.yaml",
    ).jobs;
    expect(smoke.env.UBI9_IMAGE).toBe(
      builtImage(images.find(({ packageList }) => packageList)),
    );
  });

  it("expects the base's own Node on the Node image, and Alcove's elsewhere", () => {
    for (const base of images) {
      const isNodeImage = base.name === "ubi9-node-minimal";
      expect(runsExpectedNode(base, "/usr/bin/node")).toBe(isNodeImage);
      expect(runsExpectedNode(base, "/opt/alcove-node/bin/node")).toBe(
        !isNodeImage,
      );
    }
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
