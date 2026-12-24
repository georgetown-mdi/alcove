#!/usr/bin/env node
// Builds Alcove on two FIPS base images with support/fips-base/Dockerfile, and
// runs what it built: the startup report must name the base's own module, the
// engagement probe must pass, the CLI must start under an arbitrary uid, the
// console must answer, and two parties must finish a signed exchange.
//
// Usage: fips-base-smoke.mjs <-fips image>
//
// Run by fips_base_image.yaml on the -fips image it just built. It needs Docker
// alone, and builds with the daemon's own builder, which sees the images the
// daemon holds.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RECIPE = resolve(ROOT, "support/fips-base");
const CONSOLE_URL = "http://127.0.0.1:3000/";
const CONSOLE_ATTEMPTS = 30;

/** The value `Dockerfile.fips` gives a build argument, its quotes taken off. */
function argDefault(dockerfile, name) {
  const value = new RegExp(`^ARG ${name}=(.*)$`, "m").exec(dockerfile)?.[1];
  if (value === undefined)
    throw new Error(`Dockerfile.fips declares no ARG ${name}`);
  return value.replace(/^"(.*)"$/, "$1");
}

/**
 * The base images the recipe is built on, each with the module its startup
 * report must name. Amazon Linux 2023 is the base `Dockerfile.fips` pins, with
 * the certified provider swapped in by al2023-certified.Dockerfile.
 */
export function baseImages(
  dockerfile = readFileSync(resolve(ROOT, "Dockerfile.fips"), "utf8"),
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
    },
    {
      name: "ubi9",
      image:
        "registry.access.redhat.com/ubi9/ubi@sha256:2d21cd0f4df65ece0483d3c4469887d09070077ebef20efb9f3da67016718096",
      moduleName: "Red Hat Enterprise Linux 9 - OpenSSL FIPS Provider",
      moduleVersion: "3.0.7-cda111b5812c30d4",
    },
  ];
}

/** The start of the report line a run on `base` must print. */
export const expectedReport = ({ moduleName, moduleVersion }) =>
  `[Alcove] FIPS provider active: this container's crypto is served by ${moduleName}, module ${moduleVersion} `;

function run(command, args, stdio = "inherit") {
  console.log(`+ ${command} ${args.join(" ")}`);
  const { error, status, stderr } = spawnSync(command, args, {
    encoding: "utf8",
    stdio,
  });
  if (error) throw error;
  if (stderr) console.error(stderr);
  if (status !== 0)
    throw new Error(`${command} ${args.join(" ")} exited ${status}`);
  return stderr;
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

async function smoke(base, alcoveImage) {
  const image = `alcove:fips-base-${base.name}`;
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
  build(image, [
    "--build-arg",
    `BASE_IMAGE=${baseImage}`,
    "--build-arg",
    `ALCOVE_IMAGE=${alcoveImage}`,
  ]);

  // An arbitrary uid with gid 0, as OpenShift starts a container.
  const report = run(
    "docker",
    ["run", "--rm", "--user", "1000650000:0", image, "--help"],
    ["ignore", "ignore", "pipe"],
  );
  if (!report.includes(expectedReport(base)))
    throw new Error(
      `the startup report of ${image} does not say "${expectedReport(base)}"`,
    );

  run("docker", [
    "run",
    "--rm",
    "--entrypoint",
    "node",
    image,
    "/app/fips-probe/image-engagement.mjs",
  ]);
  await consoleAnswers(image, `fips-base-smoke-${base.name}`);
  run(process.execPath, [
    resolve(ROOT, "scripts/signed-exchange-smoke.mjs"),
    image,
  ]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [alcoveImage, ...rest] = process.argv.slice(2);
  if (alcoveImage === undefined || rest.length > 0) {
    console.error("Usage: fips-base-smoke.mjs <-fips image>");
    process.exit(64);
  }
  for (const base of baseImages()) await smoke(base, alcoveImage);
}
