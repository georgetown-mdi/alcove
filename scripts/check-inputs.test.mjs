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
import { packageClosure } from "./lib/checkInputs.mjs";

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
    `for (const name of ["cli", "sftpRelay", "broker", "websocketRelay"]) {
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
  "check:internal-imports": whole("check-internal-imports.mjs"),
  "check:shared-cli-tests": whole("check-shared-cli-tests.mjs"),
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
 * The checks that read packages/exchange and the packages it depends on without
 * declaring them, each with what covers a change there instead.
 */
const LIBRARY_UNDECLARED = {
  "check:config-integrity":
    "loading a config runs the library, and typecheck covers its use",
  "check:bundle-notices":
    "loading a config runs the library, whose packages reach a bundle by a new import, which newPackageImports covers",
};
const EXCHANGE_AND_DEPENDENCIES = packageClosure("packages/exchange");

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
  const texts = new Map();
  const read = (path) => {
    if (!texts.has(path))
      texts.set(path, readFileSync(resolve(ROOT, path), "utf8"));
    return texts.get(path);
  };
  checks = await checksWithInputs(ROOT, {
    read,
    exists: (path) => files.has(path),
    packageSource: packageSources([...files], read),
  });
}, 60_000);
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
 * and `names`, those only looked up. `listed` is the folders listed. A loaded
 * module stands also for the manifest Node reads its format from.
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
      const excused = script in LIBRARY_UNDECLARED;
      const ofLibrary = (path) =>
        EXCHANGE_AND_DEPENDENCIES.some((dir) => path.startsWith(`${dir}/`));
      const undeclared = undeclaredReads(reads, check);
      expect(
        undeclared.filter((path) => !(excused && ofLibrary(path))),
        `${script} reads these paths and does not declare them, so check:changed would skip it for a change to one. Add them to the inputs its script exports.`,
      ).toEqual([]);
      if (excused)
        expect(
          undeclared.some(ofLibrary),
          `${script} no longer reads the library: delete its LIBRARY_UNDECLARED entry`,
        ).toBe(true);
    },
  );
});
