import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { parseWorkflow } from "./lib/workflows.mjs";
import {
  PRODUCER,
  REFERENCE_FILES,
  releaseProducer,
  revendor,
} from "./revendor-psi.mjs";
import {
  ACCEPTED_IDENTITIES,
  identityProblem,
} from "./verify-prebuild-provenance.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOCK_ENTRY = "node_modules/@openmined/psi.js";
const COMMIT = "6ef5f7f21ac5c15bbb3cc9a760f855b66b9d50f5";
const NEW_VERSION = "9.9.9-alcove.7";
const NEW_NAME = `openmined-psi.js-${NEW_VERSION}.tgz`;
const NEW_BYTES = Buffer.from("stand-in tarball bytes\n");

const lock = JSON.parse(
  readFileSync(join(repoRoot, "package-lock.json"), "utf8"),
);
const oldVersion = lock.packages[LOCK_ENTRY].version;
const oldName = `openmined-psi.js-${oldVersion}.tgz`;

let scratch;
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

// A copy of the files the script reads, with lib/ as step 1 leaves it: the
// new tarball in place and the old one and its sidecars removed.
function stagedTree({ libFiles = { [NEW_NAME]: NEW_BYTES } } = {}) {
  scratch = mkdtempSync(join(tmpdir(), "revendor-psi-"));
  for (const file of [...REFERENCE_FILES, "package-lock.json"]) {
    mkdirSync(dirname(join(scratch, file)), { recursive: true });
    cpSync(join(repoRoot, file), join(scratch, file));
  }
  mkdirSync(join(scratch, "lib"));
  for (const [name, bytes] of Object.entries(libFiles)) {
    writeFileSync(join(scratch, "lib", name), bytes);
  }
  return scratch;
}

const read = (root, file) => readFileSync(join(root, file), "utf8");

describe("revendor", () => {
  it("writes the armed marker, the sidecar, the lockfile entry and every reference", () => {
    const root = stagedTree();
    const sha256 = createHash("sha256").update(NEW_BYTES).digest("hex");
    const integrity = `sha512-${createHash("sha512").update(NEW_BYTES).digest("base64")}`;

    expect(
      revendor({ root, version: NEW_VERSION, sourceDigest: COMMIT }),
    ).toEqual({ oldName, newName: NEW_NAME, sha256, integrity });

    expect(JSON.parse(read(root, `lib/${NEW_NAME}.provenance.json`))).toEqual({
      attestation_expected: true,
      artifact: NEW_NAME,
      sha256,
      ...PRODUCER,
      source_digest: COMMIT,
    });
    expect(read(root, `lib/${NEW_NAME}.sha256`)).toBe(
      `${sha256}  lib/${NEW_NAME}\n`,
    );
    expect(
      identityProblem(
        JSON.parse(read(root, `lib/${NEW_NAME}.provenance.json`)),
        sha256,
      ),
    ).toBeUndefined();

    const written = JSON.parse(read(root, "package-lock.json"));
    expect(written.packages[LOCK_ENTRY]).toMatchObject({
      version: NEW_VERSION,
      resolved: `file:lib/${NEW_NAME}`,
      integrity,
    });
    for (const file of [...REFERENCE_FILES, "package-lock.json"]) {
      const before = read(repoRoot, file);
      const after = read(root, file);
      expect(after, file).not.toContain(oldName);
      expect(after, file).toContain(NEW_NAME);
      if (file !== "package-lock.json") {
        expect(after, file).toBe(before.replaceAll(oldName, NEW_NAME));
      }
    }
  });

  it("changes no lockfile entry but the vendored tarball's", () => {
    const root = stagedTree();
    revendor({ root, version: NEW_VERSION, sourceDigest: COMMIT });
    const written = JSON.parse(read(root, "package-lock.json"));
    const expected = JSON.parse(
      read(repoRoot, "package-lock.json").replaceAll(oldName, NEW_NAME),
    );
    expected.packages[LOCK_ENTRY].version = NEW_VERSION;
    expected.packages[LOCK_ENTRY].integrity =
      written.packages[LOCK_ENTRY].integrity;
    expect(written).toEqual(expected);
  });

  it.each([
    ["a version without the alcove suffix", "2.0.7", COMMIT, /does not match/],
    [
      "a version with a path in it",
      "1.2.3-alcove.1/..",
      COMMIT,
      /does not match/,
    ],
    [
      "the vendored version",
      oldVersion,
      COMMIT,
      /already the vendored version/,
    ],
    ["an abbreviated commit", NEW_VERSION, "6ef5f7f21", /40 lowercase hex/],
  ])("refuses %s and writes nothing", (_, version, sourceDigest, message) => {
    const root = stagedTree();
    const lockBefore = read(root, "package-lock.json");
    expect(() => revendor({ root, version, sourceDigest })).toThrow(message);
    expect(read(root, "package-lock.json")).toBe(lockBefore);
  });

  it("refuses a lib/ that still holds the tarball it replaces", () => {
    const root = stagedTree({
      libFiles: { [NEW_NAME]: NEW_BYTES, [oldName]: Buffer.from("old\n") },
    });
    expect(() =>
      revendor({ root, version: NEW_VERSION, sourceDigest: COMMIT }),
    ).toThrow(/must hold .* alone/);
  });

  it("refuses a lib/ without the new tarball", () => {
    const root = stagedTree({ libFiles: {} });
    expect(() =>
      revendor({ root, version: NEW_VERSION, sourceDigest: COMMIT }),
    ).toThrow(/found no tarball/);
  });
});

describe("REFERENCE_FILES", () => {
  it("lists every tracked file outside lib/ that names the vendored tarball", () => {
    const run = spawnSync("git", ["grep", "-l", "-F", oldName], {
      cwd: repoRoot,
      encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
    const naming = run.stdout
      .split("\n")
      .filter(Boolean)
      .filter(
        (file) =>
          !file.startsWith("lib/") &&
          file !== "package-lock.json" &&
          !file.startsWith("docs/spec/wording-changes/"),
      );
    expect(naming.sort()).toEqual([...REFERENCE_FILES].sort());
  });
});

const IDENTITY_KEYS = ["producer_repository", "signer_workflow", "source_ref"];

describe("the producer a re-vendor verifies against and writes", () => {
  it("is this repository's release workflow on staging", () => {
    expect(PRODUCER).toEqual({
      producer_repository: "georgetown-mdi/alcove",
      signer_workflow:
        "georgetown-mdi/alcove/.github/workflows/psi_engine_release.yaml",
      source_ref: "refs/heads/staging",
    });
    expect(Object.isFrozen(PRODUCER)).toBe(true);
  });

  it("is the one accepted identity, as the three fields a marker records", () => {
    expect(ACCEPTED_IDENTITIES).toHaveLength(1);
    expect(PRODUCER).toEqual(ACCEPTED_IDENTITIES[0]);
    expect(releaseProducer([{ ...PRODUCER, sha256: "a".repeat(64) }])).toEqual(
      PRODUCER,
    );
  });

  it.each([
    ["none", []],
    ["two", [PRODUCER, { ...PRODUCER, source_ref: "refs/heads/other" }]],
  ])("is refused when the list holds %s", (_, identities) => {
    expect(() => releaseProducer(identities)).toThrow(/needs exactly one/);
  });

  it("is what --producer prints, from a copy beside no node_modules", () => {
    // The re-vendor's check job and the rebuild's locate job run it with no
    // install, so it must load from node's own modules alone.
    // The script runs only when invoked by its real path, and macOS's temporary
    // directory is behind a symlink.
    scratch = realpathSync(mkdtempSync(join(tmpdir(), "revendor-producer-")));
    for (const file of ["revendor-psi.mjs", "verify-prebuild-provenance.mjs"]) {
      cpSync(join(repoRoot, "scripts", file), join(scratch, file));
    }
    const run = spawnSync(
      process.execPath,
      [join(scratch, "revendor-psi.mjs"), "--producer"],
      { cwd: scratch, encoding: "utf8" },
    );
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout.endsWith("\n")).toBe(true);
    expect(run.stdout.trim().split("\n")).toHaveLength(1);
    expect(JSON.parse(run.stdout)).toEqual(PRODUCER);
  });
});

// Each line of a run script that runs `gh attestation verify`, its backslash
// continuations joined onto it; a line that only prints or comments on the
// command is not one.
const verifyCommands = (run) =>
  run
    .replace(/\\\n\s*/g, " ")
    .split("\n")
    .filter(
      (line) =>
        /\bgh attestation verify\b/.test(line) &&
        !/^\s*(?:#|printf\b|echo\b)/.test(line),
    );

const flagValue = (command, flag) =>
  command.match(new RegExp(`(?:^|\\s)${flag}\\s+(\\S+)`))?.[1];

const loadWorkflow = (name) => {
  const path = `.github/workflows/${name}`;
  const source = readFileSync(join(repoRoot, path), "utf8");
  return { source, document: parseWorkflow(path, source) };
};

describe("the workflows take the producer identity from this script", () => {
  it("psi_revendor.yaml's check job reads it with --producer and outputs it", () => {
    const { check } = loadWorkflow("psi_revendor.yaml").document.jobs;
    const step = check.steps.find((candidate) => candidate.id === "producer");
    expect(step?.run).toContain("node scripts/revendor-psi.mjs --producer");
    for (const key of IDENTITY_KEYS) {
      expect(check.outputs[key]).toBe(`\${{ steps.producer.outputs.${key} }}`);
    }
  });

  it("psi_revendor.yaml verifies every attestation against the check job's outputs", () => {
    const { jobs } = loadWorkflow("psi_revendor.yaml").document;
    const flags = {
      producer_repository: "--repo",
      signer_workflow: "--signer-workflow",
      source_ref: "--source-ref",
    };
    let commands = 0;
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        for (const command of verifyCommands(step.run ?? "")) {
          commands += 1;
          expect([job.needs].flat(), jobName).toContain("check");
          const env = { ...job.env, ...step.env };
          for (const key of IDENTITY_KEYS) {
            const variable = key.toUpperCase();
            expect(flagValue(command, flags[key]), `${jobName} ${key}`).toBe(
              `"$${variable}"`,
            );
            expect(env[variable], `${jobName} ${variable}`).toBe(
              `\${{ needs.check.outputs.${key} }}`,
            );
          }
        }
      }
    }
    // prepare's verify before the tree is written, and publish's own.
    expect(commands).toBe(2);
  });

  it("psi_revendor.yaml names no accepted producer itself", () => {
    const { source } = loadWorkflow("psi_revendor.yaml");
    for (const entry of ACCEPTED_IDENTITIES) {
      expect(source).not.toContain(entry.producer_repository);
      expect(source).not.toContain(entry.signer_workflow);
    }
  });

  it("psi_engine_rebuild.yaml's locate job reads it with --producer", () => {
    const { source, document } = loadWorkflow("psi_engine_rebuild.yaml");
    const { locate, build } = document.jobs;
    const checkout = locate.steps.find((step) =>
      step.uses?.startsWith("actions/checkout@"),
    );
    expect(
      String(checkout?.with?.["sparse-checkout"] ?? "")
        .split("\n")
        .map((line) => line.trim()),
    ).toContain("scripts");
    const read = locate.steps.find((step) => step.id === "read");
    expect(read?.run).toContain("node scripts/revendor-psi.mjs --producer");
    expect(source).not.toContain(PRODUCER.producer_repository);
    expect(source).not.toContain(PRODUCER.signer_workflow);
    expect(build).toMatchObject({
      uses: "./.github/workflows/psi_engine_build.yaml",
      with: { commit: "${{ needs.locate.outputs.commit }}" },
    });
  });
});

describe("the engine Release psi_revendor.yaml reads", () => {
  // GitHub ignores `--latest=false` while no full release exists, so only the
  // pre-release flag keeps an engine Release off the repository's Latest.
  it("is published as a pre-release", () => {
    const { release } = loadWorkflow("psi_engine_release.yaml").document.jobs;
    const creates = release.steps
      .map((step) => step.run ?? "")
      .filter((run) => /\bgh release create\b/.test(run));
    expect(creates).toHaveLength(1);
    const command = creates[0]
      .slice(creates[0].indexOf("gh release create"))
      .split(/;\s*then/)[0];
    expect(command).toMatch(/\s--prerelease\s/);
    expect(command).toMatch(/\s--latest=false\b/);
  });
});
