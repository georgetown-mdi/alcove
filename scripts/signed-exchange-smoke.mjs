#!/usr/bin/env node
// Runs a certificate-signed exchange between two parties in an Alcove image,
// by the steps docs/CLI.md, From a quick exchange to signed receipts, gives an
// operator: each party makes its signing identity in the folder mounted at
// /run/signing, a quick exchange with --save sets the partnership up, both
// turn signing on, and `alcove exchange` signs. No command names an identity
// file. Then each party runs `alcove record verify` on what it kept, which
// exits 0 only when both signatures verify, its own certificate is the default
// location's and its partner's is the one the exchange pinned.
//
// Usage: signed-exchange-smoke.mjs <image>
//
// Run by image_smoke.yaml and fips-base-smoke.mjs on each image they build. It
// needs Docker alone, on any architecture the image has. The parties' files are
// in Docker volumes, and every container and volume it makes is removed when it
// ends.

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { waitForPair } from "./wait-container-pair.mjs";

const TEST_DATA = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../test_data",
);

const PARTIES = [
  { name: "first", identity: "Smoke First Party", input: "fake_data_1.csv" },
  { name: "second", identity: "Smoke Second Party", input: "fake_data_2.csv" },
];

const DEFAULT_IDENTITY = "/run/signing/alcove-signing-identity.json";
const EXCHANGE_TIMEOUT_SECONDS = 300;
/** A header and the ten records the two synthetic inputs share. */
const RESULT_LINES = 11;

// The settings docs/RUNNING_THE_CONTAINER.md gives a container, with /tmp its
// one scratch
// mount.
const HARDENED = [
  "--read-only",
  "--tmpfs",
  "/tmp",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
];

/** Docker calls that name what they create, so `cleanUp` can remove all of it. */
function dockerSession(prefix) {
  const containers = [];
  const volumes = [];
  const docker = (args) => {
    const { error, status, stdout, stderr } = spawnSync("docker", args, {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (error) throw error;
    if (status !== 0) {
      throw new Error(
        `docker ${args.join(" ")} exited ${status}:\n${stdout}${stderr}`,
      );
    }
    return { stdout, stderr };
  };
  const nameContainer = () => {
    const name = `${prefix}-${containers.length}`;
    containers.push(name);
    return name;
  };
  return {
    volume(label) {
      const name = `${prefix}-${label}`;
      volumes.push(name);
      docker(["volume", "create", name]);
      return name;
    },
    run: (args) => docker(["run", "--rm", "--name", nameContainer(), ...args]),
    start(args) {
      const name = nameContainer();
      docker(["run", "-d", "--name", name, ...args]);
      return name;
    },
    logs(container) {
      const { stdout, stderr } = docker(["logs", container]);
      return `${stdout}${stderr}`;
    },
    cleanUp() {
      if (containers.length > 0) {
        spawnSync("docker", ["rm", "-f", ...containers], { stdio: "ignore" });
      }
      if (volumes.length > 0) {
        spawnSync("docker", ["volume", "rm", "-f", ...volumes], {
          stdio: ["ignore", "ignore", "inherit"],
        });
      }
    },
  };
}

/** Runs the exchange in `image`, or throws an error naming what failed. */
async function signedExchange(session, image) {
  const drop = session.volume("drop");
  const parties = PARTIES.map((party) => ({
    ...party,
    work: session.volume(`${party.name}-work`),
    signing: session.volume(`${party.name}-signing`),
  }));

  // A new volume belongs to root and the image runs as uid 1000: this is the
  // chown docs/RUNNING_THE_CONTAINER.md asks of a Linux operator.
  const owned = [
    drop,
    ...parties.flatMap(({ work, signing }) => [work, signing]),
  ];
  session.run([
    "--user",
    "0",
    ...owned.flatMap((volume) => ["-v", `${volume}:/volumes/${volume}`]),
    "--entrypoint",
    "chown",
    image,
    "1000:1000",
    ...owned.map((volume) => `/volumes/${volume}`),
  ]);

  const mounts = ({ work, signing, input }) => [
    "-v",
    `${work}:/work`,
    "-v",
    `${signing}:/run/signing:ro`,
    "-v",
    `${drop}:/drop`,
    "-v",
    `${resolve(TEST_DATA, input)}:/input/input.csv:ro`,
  ];
  const alcove = (party, args) =>
    session.run([...HARDENED, ...mounts(party), image, ...args]);

  const exchange = async (title, argsOf) => {
    console.log(`== ${title}`);
    const halves = parties.map((party) => ({
      name: party.name,
      container: session.start([
        ...HARDENED,
        ...mounts(party),
        image,
        ...argsOf(party),
      ]),
    }));
    const results = await waitForPair(halves, EXCHANGE_TIMEOUT_SECONDS);
    const logs = halves.map(({ container }) => session.logs(container));
    results.forEach(({ name, status, reason }, index) => {
      console.log(`--- ${name} party: ${reason}, status ${status}`);
      console.log(logs[index]);
    });
    if (
      results.some(
        ({ status, reason }) => status !== "0" || reason !== "exited",
      )
    ) {
      throw new Error(`${title}: a party did not exit 0`);
    }
    return logs;
  };

  for (const party of parties) {
    const { stdout } = session.run([
      ...HARDENED,
      "-v",
      `${party.signing}:/run/signing`,
      image,
      "signing",
      "fingerprint",
      "--identity",
      party.identity,
    ]);
    console.log(`${party.name} party's fingerprint: ${stdout.trim()}`);
  }

  await exchange("the quick exchange that sets the partnership up", (party) => [
    "--save",
    "--identity",
    party.identity,
    "--linkage-strategy",
    "single-pass",
    "file:///drop",
    "/input/input.csv",
    "setup",
  ]);
  for (const party of parties) {
    alcove(party, ["config", "set", "signing.mode=certificate"]);
  }
  const logs = await exchange("the signed exchange", () => [
    "exchange",
    "/input/input.csv",
    "signed",
  ]);

  parties.forEach((party, index) => {
    if (!logs[index].includes(`signing with ${DEFAULT_IDENTITY} `)) {
      throw new Error(
        `the ${party.name} party did not say it signs with ${DEFAULT_IDENTITY}`,
      );
    }
    const kept = session
      .run([
        ...mounts(party),
        "--entrypoint",
        "sh",
        image,
        "-c",
        "ls signed && cat signed/alcove-results-*.csv | wc -l",
      ])
      .stdout.trim()
      .split("\n");
    const lines = Number(kept.pop());
    if (lines !== RESULT_LINES) {
      throw new Error(
        `the ${party.name} party's result has ${lines} lines, expected ${RESULT_LINES}`,
      );
    }
    const file = (pattern) => {
      const found = kept.filter((name) => pattern.test(name));
      if (found.length !== 1) {
        throw new Error(
          `the ${party.name} party's output folder has ${found.length} files matching ${pattern}, expected 1. It has: ${kept.join(", ")}`,
        );
      }
      return `signed/${found[0]}`;
    };
    const { stdout } = alcove(party, [
      "record",
      "verify",
      file(/^alcove-record-[^.]*\.json$/),
      "/input/input.csv",
      file(/^alcove-results-.*\.csv$/),
      "--signed-record",
      file(/^alcove-receipt-.*\.json$/),
      "--config-file",
      "alcove.yaml",
    ]);
    console.log(`== the ${party.name} party's receipt\n${stdout}`);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [image, ...rest] = process.argv.slice(2);
  if (image === undefined || rest.length > 0) {
    console.error("usage: signed-exchange-smoke.mjs <image>");
    process.exit(2);
  }
  const session = dockerSession(`alcove-signed-${process.pid}`);
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, () => {
      session.cleanUp();
      process.exit(1);
    });
  }
  try {
    await signedExchange(session, image);
    console.log(`${image}: both parties hold a verified signed receipt`);
  } catch (error) {
    console.error(`signed-exchange-smoke: ${error.message}`);
    process.exitCode = 1;
  } finally {
    session.cleanUp();
  }
}
