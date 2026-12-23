import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import {
  CHECK_INPUTS,
  checksWithInputs,
  packageSources,
} from "./check-changed.mjs";
import { REGENERATE_COMMAND } from "./check-routetree-fresh.mjs";
import { globPathspec, matchPaths } from "./lib/changedPaths.mjs";
import { BUILT_PACKAGES } from "./lib/distFreshness.mjs";

// Holds each check's declared inputs to what the check reads: a read outside
// them is a change check:changed would skip the check over. Running every check
// whole costs about 85 CPU-seconds, so each runs by the cheapest route that
// still makes its reads, in one of these forms. What each leaves out:
// docs/notes/repo-check-scripts.md, How the inputs are held.

const ROOT = realpathSync(
  resolve(fileURLToPath(new URL("..", import.meta.url))),
);
const RECORDER = new URL("./lib/readRecorder.mjs", import.meta.url).href;

/** The check itself. */
const whole = (script) => ({ argv: ["node", `scripts/${script}`] });
/** The check itself with each TypeScript parse returning an empty file. */
const unparsed = (script) => ({ ...whole(script), skip: "parse" });
/** A program making the reads of `script`, whose module is `check` in it. */
const program = (script, body, skip = "") => ({
  argv: [
    "node",
    "--input-type=module",
    "-e",
    `import * as check from "./scripts/${script}";\nconst root = process.cwd();\n${body}`,
    // Some checks compare process.argv[1] with their own path as they load.
    "reads",
  ],
  skip,
});
/** The files Vite reads to load each config, which its native bundler opens. */
const loadThroughVite = (configs) => `
const { readFileSync } = await import("node:fs");
const { loadConfigFromFile } = await import("vite");
for (const config of ${JSON.stringify(configs)}) {
  const { dependencies } = await loadConfigFromFile(
    { command: "build", mode: "production" },
    config,
  );
  for (const file of [config, ...dependencies]) readFileSync(file);
}`;

const READ_RUNS = {
  "check:config-integrity": program(
    "check-config-integrity.mjs",
    "await check.configIntegrityInputs(root);",
  ),
  "check:bundle-notices": program(
    "check-bundle-notices.mjs",
    `for (const name of ["core", "cli", "sftpRelay", "broker", "websocketRelay"]) {
  const { workspace, config } = check.BUNDLES[name];
  process.chdir(root + "/" + workspace);
  await import(root + "/" + workspace + "/" + config);
}
process.chdir(root);
${loadThroughVite(["apps/console/vite.config.ts", "apps/web/vite.console.config.ts", "apps/web/vite.hosted.config.ts"])}`,
  ),
  "check:routetree": { argv: REGENERATE_COMMAND.split(" ") },
  "check:deploy-trigger-graph": program(
    "check-deploy-trigger-graph.mjs",
    `check.parsedWorkflows(root);${loadThroughVite(["apps/web/vite.hosted.config.ts"])}`,
  ),
  "check:crypto-claims": unparsed("check-crypto-claims.mjs"),
  "check:vectors": program(
    "check-vectors-generators.mjs",
    `await check.checkVectorsGenerators({
  root,
  runGenerator: () => "",
  format: (text) => text,
});
for (const { generator } of check.GENERATED_VECTORS)
  await import(root + "/" + check.VECTORS_DIRECTORY + "/" + generator);`,
    "writes",
  ),
  "check:guide-labels": unparsed("check-guide-labels.mjs"),
  "check:egress-claims": unparsed("check-egress-claims.mjs"),
  "check:run-failure-sink": unparsed("check-run-failure-sink.mjs"),
  "check:internal-fault-throws": unparsed("check-internal-fault-throws.mjs"),
  "check:web-config-native-load": program(
    "check-web-config-native-load.mjs",
    `const refused = { ok: false, code: check.REJECTION_CODE };
const { ok, message } = check.checkWebConfigNativeLoad({
  root,
  load: (id, file, viteFrom) =>
    file === viteFrom ? check.loadInChildProcess(id, file, viteFrom) : refused,
});
if (!ok) throw new Error(message);`,
  ),
  "check:web-config-image-load": whole("check-web-config-image-load.mjs"),
  "check:alert-roles": unparsed("check-alert-roles.mjs"),
  "check:webrtc-provider-options-unread": unparsed(
    "check-webrtc-provider-options-unread.mjs",
  ),
  "check:init-template-coverage": whole("check-init-template-coverage.mjs"),
};

/**
 * Reads a check makes and does not declare, by the sources they stand for, each
 * with what covers a change there instead.
 */
const UNDECLARED = {
  "check:config-integrity": {
    "packages/core": "loading a config runs core, and typecheck covers its use",
  },
  "check:bundle-notices": {
    "packages/core":
      "core's packages reach a bundle by a new import, which newPackageImports covers",
    "apps/cli":
      "loading the CLI's bundle config has TypeScript list the sources, which reach the bundle by an import",
  },
};

let files;
let checks;
beforeAll(async () => {
  files = new Set(
    execFileSync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    )
      .split("\0")
      .filter((path) => path !== ""),
  );
  const read = (path) => readFileSync(resolve(ROOT, path), "utf8");
  checks = await checksWithInputs(ROOT, {
    read,
    exists: (path) => files.has(path),
    packageSource: packageSources([...files], read),
  });
});
const declared = (script) => checks.find((check) => check.script === script);

/** What the command `run` read, every process it started included. */
function recordReads({ argv, skip = "" }) {
  const directory = mkdtempSync(join(tmpdir(), "check-inputs-"));
  try {
    const [command, ...args] = argv;
    const { status, stderr } = spawnSync(
      command === "node" ? process.execPath : command,
      args,
      {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        env: {
          ...process.env,
          VITEST: undefined,
          NODE_OPTIONS: `--import=${RECORDER}`,
          VITE_SIGNALING_SERVER_URL: "ws://127.0.0.1/api/",
          ALCOVE_READ_RECORD: directory,
          ALCOVE_READ_RECORD_SKIP: skip,
        },
      },
    );
    const records = readdirSync(directory).map((name) =>
      JSON.parse(readFileSync(join(directory, name), "utf8")),
    );
    const all = (kind) => [
      ...new Set(records.flatMap((record) => record[kind])),
    ];
    return {
      status,
      stderr,
      opened: all("opened"),
      loaded: all("loaded"),
      looked: all("looked"),
      listed: all("listed"),
      git: records.flatMap((record) => record.git),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * The repository paths a record holds: `contents`, the files whose text counts,
 * and `names`, those only looked up. `listed` is the folders listed. A built package's dist stands for its sources, and a
 * loaded module for the manifest Node reads its format from.
 */
function repositoryReads(record) {
  const contents = new Set();
  const names = new Set();
  const inRepository = (path) => {
    const place = relative(ROOT, path).split("\\").join("/");
    return place.startsWith("..") || /(^|\/)node_modules(\/|$)/.test(place)
      ? null
      : place;
  };
  const places = (paths) =>
    paths.map(inRepository).filter((place) => place !== null);
  const hasFiles = (dir) =>
    dir === "" || [...files].some((file) => file.startsWith(`${dir}/`));
  for (const place of places([...record.opened, ...record.loaded])) {
    if (files.has(place)) contents.add(place);
    for (const pkg of BUILT_PACKAGES) {
      const dir = inRepository(pkg.dir);
      if (!place.startsWith(`${dir}/dist/`)) continue;
      for (const source of pkg.sources) {
        if (files.has(`${dir}/${source}`)) contents.add(`${dir}/${source}`);
        else contents.add(`${dir}/${source}/any-file`);
      }
    }
  }
  for (const place of places(record.loaded)) {
    let dir = posix.dirname(place);
    while (dir !== "." && !files.has(`${dir}/package.json`))
      dir = posix.dirname(dir);
    contents.add(posix.join(dir, "package.json"));
  }
  const listed = places(record.listed);
  for (const { args, cwd } of record.git) {
    if (args[0] !== "ls-files") continue;
    const specs = args.includes("--") ? args.slice(args.indexOf("--") + 1) : [];
    for (const place of places(
      (specs.length > 0 ? specs : ["."]).map((spec) => resolve(cwd, spec)),
    )) {
      if (files.has(place)) names.add(place);
      else listed.push(place);
    }
  }
  for (const place of places(record.looked))
    if (files.has(place)) names.add(place);
  return {
    contents: [...contents],
    names: [...names],
    listed: [...new Set(listed)].filter(hasFiles),
  };
}

// The files whose addition a declaration can name to cover a listed folder.
const ADDED = ["added", "added.ts", "added/package.json"];

/** The reads in `reads` that no declared input of `check` covers. */
function undeclaredReads(reads, check) {
  const inputs = [...check.inputs, ...check.scriptFiles].map(globPathspec);
  const added = (check.addedOrDeletedInputs ?? []).map(globPathspec);
  const without = (paths, pathspecs) => {
    const matched = new Set(matchPaths(ROOT, paths, pathspecs));
    return paths.filter((path) => !matched.has(path));
  };
  const additions = (dir) => ADDED.map((name) => posix.join(dir, name));
  const unseen = new Set(
    without(reads.listed.flatMap(additions), [...inputs, ...added]),
  );
  return [
    ...new Set([
      ...without(reads.contents, inputs),
      ...without(reads.names, [...inputs, ...added]),
      ...reads.listed
        .filter((dir) => additions(dir).every((path) => unseen.has(path)))
        .map((dir) => `${dir}/ (a file added there)`),
    ]),
  ].sort();
}

describe("the inputs each check declares", () => {
  it("are held for every check declaring any", () => {
    expect(Object.keys(READ_RUNS).sort()).toEqual(
      Object.keys(CHECK_INPUTS).sort(),
    );
  });

  it.each(Object.entries(READ_RUNS))(
    "cover what %s reads",
    async (script, run) => {
      const record = recordReads(run);
      const reads = repositoryReads(record);
      const check = declared(script);
      if (run.skip === "parse") {
        // Such a run may fail, having parsed nothing, so its reaching the end is
        // read from its having read every input.
        const { inputs } = await CHECK_INPUTS[script](ROOT);
        expect(
          inputs.filter(
            (input) =>
              ![...reads.contents, ...reads.names].some((path) =>
                posix.matchesGlob(path, input),
              ),
          ),
          `${script} declares inputs it did not read, or stopped early:\n${record.stderr}`,
        ).toEqual([]);
      } else {
        expect(record.status, record.stderr).toBe(0);
      }
      const excused = Object.keys(UNDECLARED[script] ?? {});
      const undeclared = undeclaredReads(reads, check);
      expect(
        undeclared.filter(
          (path) => !excused.some((dir) => path.startsWith(`${dir}/`)),
        ),
        `${script} reads these paths and does not declare them, so check:changed would skip it for a change to one. Add them to the inputs its script exports.`,
      ).toEqual([]);
      for (const dir of excused)
        expect(
          undeclared.some((path) => path.startsWith(`${dir}/`)),
          `${script} no longer reads ${dir}: delete its UNDECLARED entry`,
        ).toBe(true);
    },
  );
});
