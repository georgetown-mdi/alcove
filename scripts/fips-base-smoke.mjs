#!/usr/bin/env node
// Builds Alcove on each FIPS base image below with support/fips-base/Dockerfile,
// and runs what it built: the startup report must name the base's own module,
// the expected Node must be the one that runs, the engagement probe must pass,
// the CLI must start under an arbitrary uid, the console must answer, and two
// parties must finish a signed exchange.
//
// Usage: fips-base-smoke.mjs <-fips image> [--build-only]
//
// On the base support/fips-ubi9/Dockerfile pins, which a release publishes an
// image on, it also fails when what it built still describes itself as the base
// does, has a package the base has not, or comes from a base whose package
// manager would install an unsigned package. It prints the labels, size, package
// tools and packages of what it built, the build's time, the base's repository
// configuration, and the size of the -fips image.
// --build-only builds on that base alone, and runs nothing but those checks.
//
// Run by fips_base_image.yaml on the -fips image it just built, and with
// --build-only by release.yaml's dry run. It needs Docker alone, and builds
// with the daemon's own builder, which sees the images the daemon holds.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  basePin,
  compareRows,
  dockerQueryArgv,
  imageConfig,
} from "./generate-os-package-attribution.mjs";
import { labelProblems, ubi9Labels } from "./fips-ubi9-labels.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RECIPE = resolve(ROOT, "support/fips-base");
const UBI9_PIN = "support/fips-ubi9/Dockerfile";
const CONSOLE_URL = "http://127.0.0.1:3000/";
const CONSOLE_ATTEMPTS = 30;

/** The value `Dockerfile.fips` gives a build argument, its quotes taken off. */
function argDefault(dockerfile, name) {
  const value = new RegExp(`^ARG ${name}=(.*)$`, "m").exec(dockerfile)?.[1];
  if (value === undefined)
    throw new Error(`Dockerfile.fips declares no ARG ${name}`);
  return value.replace(/^"(.*)"$/, "$1");
}

/** The labels `Dockerfile.fips` gives its image, each as `name=value`. */
export function alcoveLabels(dockerfile) {
  const block = /^LABEL ((?:.*\\\n)*.*)$/m.exec(dockerfile)?.[1] ?? "";
  return [...block.matchAll(/([\w.]+)="([^"]*)"/g)].map(
    ([, name, value]) => `${name}=${value}`,
  );
}

/**
 * The base images the recipe is built on, each with the module its startup
 * report must name and whose Node runs on it: the base's own, or the Alcove
 * image's. Amazon Linux 2023 is the base `Dockerfile.fips` pins, with the
 * certified provider swapped in by al2023-certified.Dockerfile. `labels` are
 * passed to the build, and `packageList` names the image's list in
 * generate-os-package-attribution.mjs. A release's version, commit and time
 * stand in the labels it publishes under; here `checked` stands for each.
 */
export function baseImages(
  dockerfile = readFileSync(resolve(ROOT, "Dockerfile.fips"), "utf8"),
  checked = "unpublished",
) {
  const al2023 = /^FROM (\S+) AS nodebase$/m.exec(dockerfile)?.[1];
  if (al2023 === undefined)
    throw new Error("Dockerfile.fips names no base image for its nodebase");
  return [
    {
      name: "al2023",
      image: al2023,
      preparedBy: "al2023-certified.Dockerfile",
      moduleName: argDefault(dockerfile, "FIPS_MODULE_NAME"),
      moduleVersion: argDefault(dockerfile, "FIPS_MODULE_VERSION"),
      node: "alcove",
    },
    {
      name: "ubi9",
      image:
        "registry.access.redhat.com/ubi9/ubi@sha256:2d21cd0f4df65ece0483d3c4469887d09070077ebef20efb9f3da67016718096",
      moduleName: "Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider",
      moduleVersion: "3.0.7-cda111b5812c30d4",
      node: "alcove",
    },
    {
      // Its module reports the name of the Red Hat Enterprise Linux 9 one.
      name: "ubi10",
      image:
        "registry.access.redhat.com/ubi10/ubi@sha256:ed981255cbea5a1bab30f599846805f28e16c15eb56a8c3d780978cf2fa0c552",
      moduleName: "Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider",
      moduleVersion: "3.0.7-cda111b5812c30d4",
      node: "alcove",
    },
    {
      // Installs with microdnf, and its Node is linked to its own OpenSSL.
      name: "ubi9-node-minimal",
      image: basePin(readFileSync(resolve(ROOT, UBI9_PIN), "utf8"), UBI9_PIN),
      moduleName: "Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider",
      moduleVersion: "3.0.7-cda111b5812c30d4",
      node: "base",
      labels: ubi9Labels([
        ...alcoveLabels(dockerfile),
        ...["version", "revision", "created"].map(
          (name) => `org.opencontainers.image.${name}=${checked}`,
        ),
      ]),
      packageList: "fips-ubi9",
    },
  ];
}

/** The tag this script gives the image it builds on `base`. */
export const builtImage = ({ name }) => `alcove:fips-base-${name}`;

/** Whether the Node at `execPath` in a built image is the one `base` expects. */
export const runsExpectedNode = ({ node }, execPath) =>
  execPath.startsWith("/opt/alcove-node/") === (node === "alcove");

/** The start of the report line a run on `base` must print. */
export const expectedReport = ({ moduleName, moduleVersion }) =>
  `[Alcove] FIPS provider active: this container's crypto is served by ${moduleName}, module ${moduleVersion} `;

function run(command, args, stdio = "inherit") {
  console.log(`+ ${command} ${args.join(" ")}`);
  const { error, status, stdout, stderr } = spawnSync(command, args, {
    encoding: "utf8",
    stdio,
  });
  if (error) throw error;
  if (stderr) console.error(stderr);
  if (status !== 0)
    throw new Error(`${command} ${args.join(" ")} exited ${status}`);
  return { stdout, stderr };
}

const build = (tag, args) =>
  run("docker", [
    "buildx",
    "build",
    "--builder",
    "default",
    "--load",
    "--progress",
    "plain",
    "--tag",
    tag,
    ...args,
    RECIPE,
  ]);

async function consoleAnswers(image, container) {
  run("docker", [
    "run",
    "--detach",
    "--name",
    container,
    "--publish",
    "127.0.0.1:3000:3000",
    "--env",
    "JOB_DATA_ROOT=/work",
    image,
    "serve",
  ]);
  try {
    for (let attempt = 1; attempt <= CONSOLE_ATTEMPTS; attempt += 1) {
      const answer = await fetch(CONSOLE_URL).catch(() => undefined);
      if (answer?.ok) return;
      await sleep(2_000);
    }
    run("docker", ["logs", container]);
    throw new Error(`the console in ${image} did not answer at ${CONSOLE_URL}`);
  } finally {
    run("docker", ["rm", "--force", "--volumes", container]);
  }
}

/**
 * What sets a published image apart from its base in a way it must not be:
 * `base` and `built` are each `{labels, packages}`, the packages as the list
 * `packageList` names reads them. The license of the base covers the packages
 * its vendor chose for it, and no other of that vendor's.
 */
export function publishedImageProblems(packageList, base, built) {
  const { parse } = imageConfig(packageList);
  const { added, removed, changed } = compareRows(
    parse(base.packages),
    parse(built.packages),
  );
  return [
    ...labelProblems(base.labels, built.labels),
    ...added.map((row) => `the build added the package ${row.name}`),
    ...removed.map((row) => `the build removed the package ${row.name}`),
    ...changed.map((row) => `the build changed the package ${row.name}`),
  ];
}

/** The sections of a dnf configuration, each as `[name, settings]`. */
function dnfSections(text) {
  const sections = [];
  let last;
  for (const line of text.split("\n")) {
    if (/^\s*([#;]|$)/.test(line)) continue;
    const header = /^\[(.+)\]\s*$/.exec(line);
    const setting = /^(\w+)\s*=\s*(.*?)\s*$/.exec(line);
    const settings = sections.at(-1)?.[1];
    if (header) {
      sections.push([header[1], {}]);
      last = undefined;
    } else if (setting && settings) {
      last = setting[1];
      settings[last] = setting[2];
    } else if (/^\s/.test(line) && last !== undefined) {
      settings[last] = `${settings[last]} ${line.trim()}`.trim();
    }
  }
  return sections;
}

/**
 * Why microdnf could install an unsigned package, given the text of its
 * dnf.conf and of its .repo files: an enabled repository whose signature check
 * is not on, or that names no key. A repository is enabled unless it says
 * otherwise, and the check is off where neither it nor `[main]` states it.
 */
export function unsignedPackageProblems(conf, repos) {
  const main = Object.fromEntries(dnfSections(conf)).main ?? {};
  const enabled = dnfSections(repos).filter(
    ([name, { enabled: value = "1" }]) =>
      name !== "main" && !/^(0|no|false|off)$/i.test(value),
  );
  if (enabled.length === 0) return ["the base image enables no repository"];
  return enabled.flatMap(([name, { gpgcheck = main.gpgcheck, gpgkey }]) => [
    ...(/^(1|yes|true|on)$/i.test(gpgcheck ?? "")
      ? []
      : [`the repository ${name} does not check package signatures`]),
    ...(gpgkey ? [] : [`the repository ${name} names no gpgkey`]),
  ]);
}

const captured = (args) => {
  const { stdout } = run("docker", args, ["ignore", "pipe", "inherit"]);
  console.log(stdout);
  return stdout;
};

/** The labels and the packages of the image `name`, printed as they are read. */
const readImage = (packageList, name) => ({
  labels: JSON.parse(
    captured(["image", "inspect", "--format", "{{json .Config.Labels}}", name]),
  ),
  packages: captured(dockerQueryArgv(packageList, name)),
});

/** The files `pattern` matches in the image `name`, joined and printed. */
const readFiles = (name, pattern) =>
  captured([
    "run",
    "--rm",
    "--user",
    "0",
    "--entrypoint",
    "sh",
    name,
    "-ec",
    `for file in ${pattern}; do if [ -e "$file" ]; then cat "$file"; echo; fi; done`,
  ]);

/**
 * Prints what a page about the image is written from, and fails when the image
 * differs from its base in its packages or still has its base's labels, or when
 * the base would let read-module.sh install an unsigned package.
 */
function checkPublishedImage(base, image, alcoveImage) {
  run("docker", ["pull", "--quiet", base.image]);
  for (const name of [alcoveImage, base.image, image])
    run("docker", [
      "image",
      "inspect",
      "--format",
      "{{.Os}}/{{.Architecture}}, {{.Size}} bytes",
      name,
    ]);
  run("docker", [
    "run",
    "--rm",
    "--entrypoint",
    "sh",
    image,
    "-c",
    'for tool in npm npx corepack microdnf; do command -v "$tool" || echo "no $tool"; done',
  ]);
  const problems = [
    ...unsignedPackageProblems(
      readFiles(base.image, "/etc/dnf/dnf.conf"),
      readFiles(base.image, "/etc/yum.repos.d/*.repo"),
    ),
    ...publishedImageProblems(
      base.packageList,
      readImage(base.packageList, base.image),
      readImage(base.packageList, image),
    ),
  ];
  if (problems.length > 0)
    throw new Error(`${image} cannot be published:\n${problems.join("\n")}`);
}

/** Builds Alcove on `base`, and returns the tag of the image. */
function buildOn(base, alcoveImage) {
  const image = builtImage(base);
  let baseImage = base.image;
  if (base.preparedBy !== undefined) {
    baseImage = `alcove-fips-base:${base.name}`;
    build(baseImage, [
      "--file",
      resolve(RECIPE, base.preparedBy),
      "--build-arg",
      `BASE_IMAGE=${base.image}`,
    ]);
  }
  const started = performance.now();
  build(image, [
    "--build-arg",
    `BASE_IMAGE=${baseImage}`,
    "--build-arg",
    `ALCOVE_IMAGE=${alcoveImage}`,
    ...(base.labels ?? []).flatMap((label) => ["--label", label]),
  ]);
  const seconds = Math.round((performance.now() - started) / 1_000);
  console.log(`${image} built in ${seconds} s`);
  if (base.packageList !== undefined)
    checkPublishedImage(base, image, alcoveImage);
  return image;
}

async function smoke(base, alcoveImage) {
  const image = buildOn(base, alcoveImage);

  // An arbitrary uid with gid 0, as OpenShift starts a container.
  const { stderr: report } = run(
    "docker",
    ["run", "--rm", "--user", "1000650000:0", image, "--help"],
    ["ignore", "ignore", "pipe"],
  );
  if (!report.includes(expectedReport(base)))
    throw new Error(
      `the startup report of ${image} does not say "${expectedReport(base)}"`,
    );

  const node = ["run", "--rm", "--entrypoint", "node", image];
  const execPath = run(
    "docker",
    [...node, "-p", "process.execPath"],
    ["ignore", "pipe", "inherit"],
  ).stdout.trim();
  if (!runsExpectedNode(base, execPath))
    throw new Error(
      `${image} runs ${execPath}, not the ${base.node === "base" ? "base image's" : "Alcove image's"} Node`,
    );
  run("docker", [...node, "/app/fips-probe/image-engagement.mjs"]);
  await consoleAnswers(image, `fips-base-smoke-${base.name}`);
  run(process.execPath, [
    resolve(ROOT, "scripts/signed-exchange-smoke.mjs"),
    image,
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [alcoveImage, flag, ...rest] = process.argv.slice(2);
  const buildOnly = flag === "--build-only";
  if (
    alcoveImage === undefined ||
    alcoveImage.startsWith("-") ||
    (flag !== undefined && !buildOnly) ||
    rest.length > 0
  ) {
    console.error("Usage: fips-base-smoke.mjs <-fips image> [--build-only]");
    process.exit(64);
  }
  for (const base of baseImages()) {
    if (!buildOnly) await smoke(base, alcoveImage);
    else if (base.packageList !== undefined) buildOn(base, alcoveImage);
  }
}
