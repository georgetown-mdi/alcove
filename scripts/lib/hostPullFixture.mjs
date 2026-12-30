import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect } from "vitest";

// The fixture the host-pull script tests share (infra/host-pull): a host with
// git, curl, cosign, npm, systemctl, chown and both install scripts stubbed.

/** The repository root. */
export const repo = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/** The directory holding pull.sh, its install.sh, and its units. */
export const PULL_DIR = join(repo, "infra/host-pull");

/** The bash the host-pull scripts are run with. */
export const BASH = existsSync("/bin/bash") ? "/bin/bash" : "bash";

/** The commit main is at on a new fixture host. */
export const TIP = "a".repeat(40);

/** The commit a new fixture host has deployed. */
export const DEPLOYED = "b".repeat(40);

/** A commit that is neither TIP nor DEPLOYED. */
export const OTHER = "c".repeat(40);
const IDENTITY =
  "https://github.com/georgetown-mdi/alcove/.github/workflows/broker_core_build.yaml@refs/heads/main";
const ISSUER = "https://token.actions.githubusercontent.com";

const created = [];

/** Removes every directory fixtureDir() made. */
export const removeFixtureDirs = () => {
  while (created.length > 0) {
    rmSync(created.pop(), { recursive: true, force: true });
  }
};

/** Makes a temporary directory that removeFixtureDirs() removes. */
export const fixtureDir = (prefix) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  created.push(dir);
  return dir;
};

/** Writes an executable bash script at `path`. */
export const writeStub = (path, body) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
};

const GIT_STUB = String.raw`
dir=.
if [ "$1" = -C ]; then dir="$2"; shift 2; fi
printf 'git %s\n' "$*" >> "$F/calls"
case "$1" in
  ls-remote)
    [ ! -e "$F/fail-ls-remote" ] || exit 128
    printf '%s\trefs/heads/main\n' "$(cat "$F/tip")" ;;
  init) mkdir -p "$3" ;;
  fetch)
    [ ! -e "$F/fail-fetch" ] || exit 128
    cp -R "$F/remote/." "$dir/" ;;
  rev-parse) cat "$F/fetched" 2>/dev/null || cat "$F/tip" ;;
  checkout) ;;
  *) exit 99 ;;
esac`;

// Serves $F/served/<name>, <name> being the URL's last segment, or runs for the
// API's workflow runs, which API_FAKE answers from $F/runs.json unless a runs
// file overrides the body; a .code file beside it overrides the status, a .exit
// file makes the transfer fail.
const CURL_STUB = String.raw`
printf 'curl %s\n' "$*" >> "$F/calls"
out=; url=
while [ "$#" -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w|-H|--max-time|--max-filesize|--proto|--proto-redir) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  */actions/runs\?*) name=runs ;;
  *) name="$(basename "$url")" ;;
esac
served="$F/served/$name"
if [ -e "$served.exit" ]; then printf 000; exit "$(cat "$served.exit")"; fi
if [ "$name" = runs ] && [ ! -e "$served" ]; then
  node "$F/api.mjs" "$url" "$F/runs.json" > "$out"; code=200
elif [ -e "$served" ]; then cp "$served" "$out"; code=200
else printf 'Not Found' > "$out"; code=404; fi
if [ -e "$served.code" ]; then code="$(cat "$served.code")"; fi
printf '%s' "$code"`;

// The list-workflow-runs endpoint over every run of the fixture's repository:
// filtered by head_sha and event, and paged by per_page and page.
const API_FAKE = String.raw`
import { readFileSync } from "node:fs";
const query = new URL(process.argv[2]).searchParams;
const matching = JSON.parse(readFileSync(process.argv[3], "utf8")).filter(
  (run) =>
    run.head_sha === query.get("head_sha") &&
    (!query.has("event") || run.event === query.get("event")),
);
const perPage = Number(query.get("per_page") ?? 30);
const page = Number(query.get("page") ?? 1);
process.stdout.write(
  JSON.stringify({
    total_count: matching.length,
    workflow_runs: matching.slice((page - 1) * perPage, page * perPage),
  }),
);`;

// Passes only for the README's identity and issuer, and a workflow SHA equal
// to the commit the fixture's build was signed for, and never while
// $F/bad-signature exists. It never reads the bundle or the archive, so whether
// a signature covers the bytes is untested here.
const COSIGN_STUB = String.raw`
printf 'cosign %s\n' "$*" >> "$F/calls"
[ "$1" = verify-blob ] || exit 99
shift
bundle=; identity=; issuer=; sha=; blob=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --bundle) bundle="$2"; shift 2 ;;
    --certificate-identity) identity="$2"; shift 2 ;;
    --certificate-oidc-issuer) issuer="$2"; shift 2 ;;
    --certificate-github-workflow-sha) sha="$2"; shift 2 ;;
    -*) exit 98 ;;
    *) blob="$1"; shift ;;
  esac
done
[ -s "$bundle" ] && [ -s "$blob" ] || exit 1
[ ! -e "$F/bad-signature" ] || { echo "Error: invalid signature when validating ASN.1 encoded signature" >&2; exit 1; }
[ "$identity" = "${IDENTITY}" ] && [ "$issuer" = "${ISSUER}" ] || exit 1
[ "$sha" = "$(cat "$F/signed-for")" ] || { echo "Error: none of the expected identities matched" >&2; exit 1; }`;

// While $F/script-only-kill exists, a timeout whose signals reach the command
// alone, as the kill-after KILL of uutils timeout (Ubuntu 26.04) does, on a
// host whose /usr/bin/timeout is GNU's and signals the whole process group.
// Never runs an install script the fixture did not write: the repository's name
// literal paths under /etc and /opt. One that is executable is stood in for by
// the fixture's stub of the same path.
const TIMEOUT_STUB = String.raw`
printf '%s\n' "$*" >> "$F/timeouts"
if [ "$1" = -k ] && [ "$(sed -n 2p "$4")" != "F='$F'" ]; then
  [ -x "$4" ] || exit 126
  set -- "$1" "$2" "$3" "$F/stub-scripts/${"$"}{4#"$F"/opt/alcove-broker/trees/*/}"
fi
[ -e "$F/script-only-kill" ] && [ "$1" = -k ] || exec /usr/bin/timeout "$@"
after="$2"; bound="$3"; shift 3
"$@" &
script=$!
{ sleep "$bound"; kill -TERM "$script"; sleep "$after"; kill -KILL "$script"; } >/dev/null 2>&1 &
watch=$!
wait "$script"; status=$?
kill "$watch" 2>/dev/null
exit "$status"`;

const NPM_STUB = String.raw`
printf 'npm %s in %s\n' "$*" "$PWD" >> "$F/calls"
[ ! -e "$F/fail-npm" ] || exit 1
if [ -e "$F/slow-npm" ]; then : > "$F/npm-started"; sleep 30; fi
mkdir -p node_modules/.bin && : > node_modules/.bin/tsx`;

// A script inside a tree: records where the broker's link pointed when it ran,
// and fails while $F/fail-<name>-<that commit> exists. The relay's install
// script ends by running its tree's verify.sh, as infra/relay/install.sh does.
const treeStub = (name, last = "") => String.raw`
linked="$(readlink "$F/opt/alcove-broker/src")"
printf '%s %s\n' "${name}" "$linked" >> "$F/calls"
ls "$F/opt/alcove-broker/trees" | wc -l >> "$F/tree-counts"
[ ! -e "$F/hang-${name}-$(basename "$linked")" ] || exec sleep 30
if [ -e "$F/deaf-${name}-$(basename "$linked")" ]; then trap '' TERM; sleep 30; fi
[ ! -e "$F/fail-${name}-$(basename "$linked")" ] || exit 1
${last}`;
const TREE_STUBS = {
  "infra/broker/install.sh": treeStub("broker-install"),
  "infra/relay/install.sh": treeStub(
    "relay-install",
    '"$(dirname "$0")/verify.sh"',
  ),
  "infra/relay/verify.sh": treeStub("verify"),
};

/** The hex SHA-256 of `text`. */
export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** The files of the fixture's core build, by name. */
export const BUILD_FILES = {
  "untrusted-text.esm.js": 'import "./shared2.esm.js";\nexport {};\n',
  "shared2.esm.js": "export const shared = 1;\n",
};

// An old-format GNU sparse member (type S) of that name holding one line. tar
// lists a name ending in / as a directory and unpacks it as a file.
const sparseMember = (name) => {
  const data = Buffer.from("sparse\n");
  const header = Buffer.alloc(512);
  const put = (offset, text) => header.write(text, offset, "latin1");
  const octal = (offset, width, value) =>
    put(offset, value.toString(8).padStart(width - 1, "0"));
  put(0, name);
  octal(100, 8, 0o644);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, data.length);
  octal(136, 12, 0);
  put(156, "S");
  put(257, "ustar  ");
  // The sparse map's one entry, then the file's full size.
  octal(386, 12, 0);
  octal(398, 12, data.length);
  octal(483, 12, data.length);
  header.fill(" ", 148, 156);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  put(148, `${checksum.toString(8).padStart(6, "0")}\0 `);
  return Buffer.concat([header, data, Buffer.alloc(512 - data.length)]);
};

// Archives the members of `dir` and its manifest, with a sparse member of the
// name `sparse` ahead of them when one is given.
const packArchive = (path, dir, members, sparse) => {
  const tar = spawnSync("tar", [
    "-P",
    "-czf",
    path,
    "-C",
    dir,
    ...members,
    "SHA256SUMS",
  ]);
  expect(tar.status).toBe(0);
  if (sparse !== undefined) {
    const packed = gunzipSync(readFileSync(path));
    writeFileSync(
      path,
      gzipSync(Buffer.concat([sparseMember(sparse), packed])),
    );
  }
};

/**
 * A core build archive: the entry point, one chunk and the manifest. `unlisted`
 * adds a member the manifest does not name; `unarchived` leaves a listed file
 * out of the archive. `emptyEntry` empties the entry point, and `outside` adds
 * a member named by that path from the archive's directory, and `link` one
 * linking to a file outside it; the manifest has the digest of each as packed.
 * `outsideDirectory` adds an empty directory by that path, and `sparse` is as
 * packArchive's.
 */
const buildArchive = (
  root,
  path,
  {
    corrupt = false,
    unlisted = undefined,
    unarchived = undefined,
    emptyEntry = false,
    outside = undefined,
    outsideDirectory = undefined,
    link = undefined,
    sparse = undefined,
  } = {},
) => {
  const dir = join(root, "build");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  const files = {
    ...BUILD_FILES,
    ...(emptyEntry && { "untrusted-text.esm.js": "" }),
    ...(outside !== undefined && { [outside]: "outside\n" }),
  };
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(resolve(dir, name), text);
  }
  if (link !== undefined) {
    writeFileSync(join(root, "linked-to"), "outside\n");
    symlinkSync(join(root, "linked-to"), join(dir, link));
    files[link] = "outside\n";
  }
  writeFileSync(
    join(dir, "SHA256SUMS"),
    Object.entries(files)
      .map(([name, text]) => `${sha256(text)}  ${name}\n`)
      .join(""),
  );
  if (corrupt) writeFileSync(join(dir, "shared2.esm.js"), "tampered\n");
  const members = Object.keys(files).filter((name) => name !== unarchived);
  if (unlisted) {
    writeFileSync(join(dir, unlisted), "export const extra = 1;\n");
    members.push(unlisted);
  }
  if (outsideDirectory !== undefined) {
    mkdirSync(resolve(dir, outsideDirectory));
    members.push(outsideDirectory);
  }
  packArchive(path, dir, members, sparse);
};

/** The members pull.sh takes an archive to be a host tree by. */
export const HOST_TREE_MEMBERS = [
  "services/broker.mjs",
  "services/websocket-relay.mjs",
  "infra/broker/install.sh",
  "infra/relay/install.sh",
  "infra/host-pull/pull.sh",
  "infra/tmpfiles.d/alcove-maintenance.conf",
];

/** Every file of the fixture's host tree but its manifest. */
export const HOST_TREE_FILES = [
  ...HOST_TREE_MEMBERS,
  "infra/relay/verify.sh",
  "LICENSE",
];

/**
 * A host tree archive: HOST_TREE_FILES, with the stubbed scripts, and a
 * manifest of them. `without` leaves files out of both, `extra` adds files by
 * name to both, `corrupt` changes a file after the manifest is made, `unlisted`,
 * `unarchived` and `sparse` are as buildArchive's. `outside` adds a member named by that
 * path from the archive's directory, and `link` one linking to a file outside
 * it; the manifest names either with its content's digest. `manifest` rewrites
 * the manifest's text, and `worldWritable` names what is recorded writable by
 * all.
 */
const hostTreeArchive = (
  root,
  path,
  {
    without = [],
    extra = [],
    corrupt = false,
    unlisted = undefined,
    unarchived = undefined,
    outside = undefined,
    link = undefined,
    manifest = (text) => text,
    worldWritable = [],
    sparse = undefined,
  } = {},
) => {
  const dir = join(root, "host-tree");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  const names = [...HOST_TREE_FILES, ...extra].filter(
    (name) => !without.includes(name),
  );
  for (const name of names) {
    if (name in TREE_STUBS) {
      writeStub(join(dir, name), `F='${root}'\n${TREE_STUBS[name]}`);
    } else {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), `the fixture's ${name}\n`);
    }
  }
  if (outside !== undefined) {
    writeFileSync(resolve(dir, outside), "outside\n");
    names.push(outside);
  }
  if (link !== undefined) {
    writeFileSync(join(root, "linked-to"), "outside\n");
    symlinkSync(join(root, "linked-to"), join(dir, link));
    names.push(link);
  }
  writeFileSync(
    join(dir, "SHA256SUMS"),
    manifest(
      names
        .map((name) => `${sha256(readFileSync(resolve(dir, name)))}  ${name}\n`)
        .join(""),
    ),
  );
  if (corrupt) writeFileSync(join(dir, "services/broker.mjs"), "tampered\n");
  for (const name of worldWritable) {
    chmodSync(join(dir, name), 0o666);
  }
  const members = names.filter((name) => name !== unarchived);
  if (unlisted) {
    writeFileSync(join(dir, unlisted), "extra\n");
    members.push(unlisted);
  }
  packArchive(path, dir, members, sparse);
};

let packedArchive;

// The archive broker_core_build.yaml publishes for the checkout this runs in,
// packed by its command, once per test file.
const realArchive = (path) => {
  if (packedArchive === undefined) {
    const packed = join(fixtureDir("host-pull-packed-"), "archive");
    execFileSync(process.execPath, [
      join(repo, "scripts/pack-relay-host.mjs"),
      `${packed}-tree`,
      packed,
    ]);
    packedArchive = readFileSync(packed);
  }
  writeFileSync(path, packedArchive);
};

let builtArchive;

// The archive of the build as published, the same bytes for every commit, built
// once per test file.
const publishedArchive = (root, path) => {
  if (builtArchive === undefined) {
    buildArchive(root, path);
    builtArchive = readFileSync(path);
  } else {
    writeFileSync(path, builtArchive);
  }
};

const workflowIds = new Map();
/** A fixed workflow_id per workflow name, as GitHub assigns one per file. */
const workflowId = (name) => {
  if (!workflowIds.has(name)) workflowIds.set(name, 300000 + workflowIds.size);
  return workflowIds.get(name);
};

/** One workflow run of TIP, completed as success on a push to main unless overridden. */
export const workflowRun = (name, overrides = {}) => ({
  name,
  workflow_id: workflowId(name),
  head_sha: TIP,
  head_branch: "main",
  event: "push",
  status: "completed",
  conclusion: "success",
  ...overrides,
});

/** The runs as the JSON array the API fake reads, each given an id. */
export const workflowRuns = (runs) =>
  JSON.stringify(runs.map((run, index) => ({ id: 1000 + index, ...run })));

/**
 * The promotion's push runs of TIP, and those of the same commit's earlier push
 * to staging, which a later push there cancelled.
 */
export const GREEN = [
  workflowRun("Static Checks", {
    head_branch: "staging",
    conclusion: "cancelled",
  }),
  workflowRun("CLI Build and Test", {
    head_branch: "staging",
    conclusion: "cancelled",
  }),
  workflowRun("Static Checks"),
  workflowRun("CLI Build and Test"),
  workflowRun("CodeQL"),
  workflowRun("Deploy to Cloudflare Pages"),
];

/** The `name:` of served_assets_check.yaml. */
export const SITE_CHECK = "Check the Deployed Web App";

/**
 * Runs that do not gate: a failed nightly, one in progress, Dependabot's, a
 * failed check of the deployed web app's files, and a failure on another commit.
 */
export const NOT_GATING = [
  workflowRun("Nightly Platform Tests", {
    event: "schedule",
    conclusion: "failure",
  }),
  workflowRun("Nightly Core Stress Tests", {
    event: "schedule",
    status: "in_progress",
    conclusion: null,
  }),
  workflowRun("npm_and_yarn in /. - Update", {
    event: "dynamic",
    head_branch: "staging",
    conclusion: "failure",
  }),
  workflowRun(SITE_CHECK, {
    event: "workflow_dispatch",
    conclusion: "failure",
  }),
  workflowRun("CI on another commit", {
    head_sha: OTHER,
    conclusion: "failure",
  }),
];

/** The name of TIP's build archive. */
export const ARCHIVE = `alcove-broker-core-${TIP}.tar.gz`;

/** The name of the archive's signature bundle. */
export const BUNDLE = `${ARCHIVE}.sigstore.json`;

/** pull.sh's default bound on each install script, in seconds. */
export const DEFAULT_BOUND = 315;

/**
 * A host under a fixture root whose main is at TIP, CI green, the build
 * published and signed for TIP, and the broker linked to the tree of DEPLOYED,
 * the commit the deployed marker names.
 */
export const host = () => {
  const root = fixtureDir("host-pull-");
  const bin = join(root, "bin");
  const served = join(root, "served");
  const broker = join(root, "opt/alcove-broker");
  const state = join(root, "var/lib/alcove-host-pull");
  mkdirSync(served, { recursive: true });
  mkdirSync(state, { recursive: true });
  mkdirSync(join(broker, "trees", DEPLOYED), { recursive: true });
  symlinkSync(`trees/${DEPLOYED}`, join(broker, "src"));
  writeFileSync(join(state, "deployed"), `${DEPLOYED}\n`);
  writeFileSync(join(root, "api.mjs"), API_FAKE);
  const head = `F='${root}'`;
  writeStub(join(bin, "git"), `${head}\n${GIT_STUB}`);
  writeStub(join(bin, "curl"), `${head}\n${CURL_STUB}`);
  writeStub(join(bin, "cosign"), `${head}\n${COSIGN_STUB}`);
  writeStub(join(bin, "npm"), `${head}\n${NPM_STUB}`);
  writeStub(
    join(bin, "systemctl"),
    `${head}\nprintf 'systemctl %s\\n' "$*" >> "$F/calls"`,
  );
  writeStub(
    join(bin, "systemd-tmpfiles"),
    `${head}\nprintf 'systemd-tmpfiles %s\\n' "$*" >> "$F/calls"`,
  );
  writeStub(join(bin, "timeout"), `${head}\n${TIMEOUT_STUB}`);
  writeStub(
    join(bin, "chown"),
    `${head}\nprintf 'chown %s\\n' "$*" >> "$F/calls"`,
  );
  writeStub(
    join(bin, "id"),
    `if [ "$1" = -u ]; then cat '${root}/uid' 2>/dev/null || echo 0; else exec /usr/bin/id "$@"; fi`,
  );
  for (const [path, body] of Object.entries(TREE_STUBS)) {
    for (const tree of [
      "remote",
      "stub-scripts",
      `opt/alcove-broker/trees/${DEPLOYED}`,
    ]) {
      writeStub(join(root, tree, path), `${head}\n${body}`);
    }
  }
  writeFileSync(join(root, "remote/package.json"), "{}\n");
  writeFileSync(join(root, "tip"), TIP);
  writeFileSync(join(root, "signed-for"), TIP);
  const runs = (list) =>
    writeFileSync(join(root, "runs.json"), workflowRuns(list));
  runs([...GREEN, ...NOT_GATING]);
  publishedArchive(root, join(served, ARCHIVE));
  writeFileSync(join(served, BUNDLE), '{"fixture":"bundle"}\n');

  const set = (name, value = "") => writeFileSync(join(root, name), value);
  const unset = (name) => rmSync(join(root, name));
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    ALCOVE_HOST_PULL_INSTALL_ROOT: root,
  };
  const record = () => {
    const statusPath = join(state, "status");
    return existsSync(statusPath)
      ? Object.fromEntries(
          readFileSync(statusPath, "utf8")
            .split("\n")
            .filter(Boolean)
            .map((line) => line.split(/=(.*)/s).slice(0, 2)),
        )
      : undefined;
  };
  const marker = () => {
    const path = join(state, "deployed");
    return existsSync(path) ? readFileSync(path, "utf8") : undefined;
  };
  const createdPath = join(state, "created-trees");
  const createdTrees = () =>
    existsSync(createdPath)
      ? readFileSync(createdPath, "utf8").split("\n").filter(Boolean).sort()
      : [];
  // main moves to the commit, with its push runs green and its build, its host
  // tree, or the archive realArchive() packs, published and signed for it.
  const publish = (commit, form = "core") => {
    writeFileSync(join(root, "tip"), commit);
    writeFileSync(join(root, "signed-for"), commit);
    runs(GREEN.map((run) => ({ ...run, head_sha: commit })));
    const archive = `alcove-broker-core-${commit}.tar.gz`;
    if (form === "packed") realArchive(join(served, archive));
    else if (form === "host-tree") hostTreeArchive(root, join(served, archive));
    else publishedArchive(root, join(served, archive));
    writeFileSync(join(served, `${archive}.sigstore.json`), "{}\n");
  };
  const run = (script = join(PULL_DIR, "pull.sh")) => {
    writeFileSync(join(root, "calls"), "");
    const result = spawnSync(BASH, [script], { encoding: "utf8", env });
    const calls = readFileSync(join(root, "calls"), "utf8")
      .split("\n")
      .filter(Boolean);
    return { ...result, calls, record: record() };
  };
  return {
    root,
    broker,
    env,
    set,
    unset,
    runs,
    record,
    marker,
    created: createdTrees,
    listCreated: (lines) => writeFileSync(createdPath, lines.join("\n")),
    publish,
    serve: (name, text) => writeFileSync(join(served, name), text),
    unserve: (name) => rmSync(join(served, name)),
    archive: (options) => buildArchive(root, join(served, ARCHIVE), options),
    hostTree: (options) =>
      hostTreeArchive(root, join(served, ARCHIVE), options),
    peakTrees: () =>
      existsSync(join(root, "tree-counts"))
        ? Math.max(
            ...readFileSync(join(root, "tree-counts"), "utf8")
              .split("\n")
              .filter(Boolean)
              .map(Number),
          )
        : 0,
    link: () => readlinkSync(join(broker, "src")),
    trees: () => readdirSync(join(broker, "trees")).sort(),
    run,
  };
};

/** The repository pull.sh reads main from. */
export const REPOSITORY_URL = "https://github.com/georgetown-mdi/alcove.git";

/** The URL pull.sh reads one page of TIP's push runs from. */
export const runsUrl = (page) =>
  `https://api.github.com/repos/georgetown-mdi/alcove/actions/runs?head_sha=${TIP}&event=push&per_page=100&page=${page}`;
const RELEASE_URL =
  "https://github.com/georgetown-mdi/alcove/releases/download/broker-core-build";

/** The recorded calls that start with `prefix`. */
export const named = (calls, prefix) =>
  calls.filter((c) => c.startsWith(prefix));

/** The recorded calls that fetch a release file. */
export const downloads = (calls) =>
  named(calls, "curl ").filter((c) => c.includes(RELEASE_URL));

/** The run left the broker on DEPLOYED's tree with nothing staged beside it. */
export const untouched = (h) => {
  expect(h.link()).toBe(`trees/${DEPLOYED}`);
  expect(h.trees()).toEqual([DEPLOYED]);
  expect(h.marker()).toBe(`${DEPLOYED}\n`);
  expect(named(h.lastCalls, "systemctl")).toEqual([]);
};

// The steps that stage core's build and not a host tree.
const CORE_STAGING = [
  "git init -q",
  `git fetch -q --depth 1 ${REPOSITORY_URL} refs/heads/main`,
  "git rev-parse FETCH_HEAD",
  "git checkout -q --detach FETCH_HEAD",
  "npm ci --no-audit --no-fund --ignore-scripts --workspace packages/peerjs-broker in ",
];

/**
 * Every step of a run that stages and installs TIP, in order, from an archive
 * of `form`: "core" or "host-tree".
 */
export const fullRun = (h, form = "core") => {
  const work = join(h.root, "var/lib/alcove-host-pull/work");
  return [
    `git ls-remote --exit-code ${REPOSITORY_URL} refs/heads/main`,
    runsUrl(1),
    `${RELEASE_URL}/${ARCHIVE}`,
    `${RELEASE_URL}/${BUNDLE}`,
    [
      "cosign verify-blob",
      `--bundle ${work}/${BUNDLE}`,
      `--certificate-identity ${IDENTITY}`,
      `--certificate-oidc-issuer ${ISSUER}`,
      `--certificate-github-workflow-sha ${TIP}`,
      `${work}/${ARCHIVE}`,
    ].join(" "),
    ...(form === "core" ? CORE_STAGING : []),
    "chown -R 0:0 ",
    ...installs(TIP),
  ];
};

/** Restarting the broker on a commit's tree, then the tree's three scripts. */
export const installs = (commit) => [
  "systemctl try-restart alcove-broker.service",
  `broker-install trees/${commit}`,
  `relay-install trees/${commit}`,
  `verify trees/${commit}`,
];

/** Asserts there is one call per step, each containing its step, in order. */
export const expectSteps = (calls, steps) => {
  expect(calls).toHaveLength(steps.length);
  steps.forEach((step, index) => expect(calls[index]).toContain(step));
};

/** Asserts `calls` is a full run of TIP from an archive of `form`. */
export const expectFullRun = (h, calls, form = "core") =>
  expectSteps(calls, fullRun(h, form));

/**
 * Runs pull.sh and asserts its exit status, its recorded outcome, and that no
 * work directory is left. Keeps the run's calls for untouched().
 */
export const outcome = (h, name, status) => {
  const r = h.run();
  h.lastCalls = r.calls;
  expect(r.status, r.stderr).toBe(status);
  expect(r.record?.outcome, r.stderr).toBe(name);
  expect(r.stderr).toContain(`${name}: ${r.record.reason}`);
  expect(existsSync(join(h.root, "var/lib/alcove-host-pull/work"))).toBe(false);
  return r;
};

/**
 * pull.sh runs on a Linux systemd host: it takes util-linux flock, ionice and
 * setsid and GNU sha256sum, and the timeout stub above execs GNU timeout from
 * /usr/bin, none of which macOS has.
 */
export const describeOnScriptHost = describe.skipIf(
  process.platform !== "linux",
);
