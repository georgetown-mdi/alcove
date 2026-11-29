#!/usr/bin/env node
// Nested root-package check: `npm run check:nested-root-package`. Reads the
// committed package-lock.json only, with no install and no network, and fails
// on any
// package installed at the top level of both the root node_modules and a
// workspace's, naming the package and both entries, unless NESTED_BY_DESIGN
// records the nested entry with its reason. A pair whose two entries' `name`
// fields disagree, an npm alias, is refused by name. A split listed in
// HELD_BY_DEPENDENT also fails once the range its dependent declares admits a
// major above the nested copy's, which ends the hold. Workspace directories are
// the lockfile's own keys outside every node_modules. Exit 0 clean, 1 on a
// finding. The mechanism and remedy: docs/spec/DEPENDENCY_PINS.md, "What a root
// overrides block changes about later installs". Rationale and limits:
// docs/notes/repo-check-scripts.md.

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import semver from "semver";

import { packageIdentity } from "./lib/lockfile.mjs";

const NM = "node_modules";
const SCRIPT = "scripts/check-nested-root-package.mjs";

/**
 * The splits that are meant to stand, keyed by the nested entry's lockfile path
 * and valued by why that workspace cannot take the version the rest of the tree
 * resolves. An entry naming a path the lockfile no longer holds as a split
 * fails alongside the rest, so a split that gets fixed cannot leave its excuse
 * behind.
 */
export const NESTED_BY_DESIGN = {
  "apps/web/node_modules/buffer":
    "@microsoft/dev-tunnels-ssh declares buffer ^5, and the browser SSH client " +
    "shares its Buffer class with the library, so apps/web declares buffer at " +
    "major 5 and its browser configs dedupe to it; the root's 6.x is werift's.",
};

/**
 * The NESTED_BY_DESIGN splits that stand only while one locked package's
 * declared range admits no major above the nested copy's, keyed by the nested
 * entry's lockfile path. `dependent` is the lockfile path of the package whose
 * dependency range is read, and `remedy` is what to remove once that range
 * admits one. A split absent here is not checked this way.
 */
export const HELD_BY_DEPENDENT = {
  "apps/web/node_modules/buffer": {
    dependent: "node_modules/@microsoft/dev-tunnels-ssh",
    remedy:
      'drop the `dependency-name: "buffer"` ignore entry in .github/dependabot.yml, ' +
      "raise buffer in apps/web/package.json to the library's new major, and " +
      "drop apps/web/node_modules/buffer from both NESTED_BY_DESIGN and " +
      "HELD_BY_DEPENDENT in " +
      SCRIPT,
  },
};

const segments = (path) => path.split("/");

/**
 * The failures among the held splits: each allowlisted split whose dependent
 * declares a range for the package that admits a major above the nested
 * copy's.
 * A dependent the lockfile lacks, or one declaring no range for the package,
 * fails too, since the reason the split stands cannot then be read.
 */
function releasedHolds(lock, allowlist, holds, splits) {
  const lines = [];
  for (const [path, { dependent, remedy }] of Object.entries(holds)) {
    if (!Object.hasOwn(allowlist, path)) continue;
    const split = splits.find(({ nested }) => nested.path === path);
    if (split === undefined) continue;
    const nestedVersion = split.nested.entry?.version;
    const range = lock.packages[dependent]?.dependencies?.[split.installedAs];
    if (typeof range !== "string" || semver.valid(nestedVersion) === null) {
      lines.push(
        `${path} is held by the range ${dependent} declares for ${split.installedAs}, which the committed lockfile does not carry: ${dependent} is missing, declares no such range, or ${path} carries no version. Update the hold in HELD_BY_DEPENDENT in ${SCRIPT}.`,
      );
    } else if (
      semver.intersects(range, `>=${semver.major(nestedVersion) + 1}.0.0`)
    ) {
      lines.push(
        `${path} no longer needs to stand: ${dependent} now declares ${split.installedAs} ${range}, which admits a major above ${semver.major(nestedVersion)}. End the hold: ${remedy}.`,
      );
    }
  }
  return lines;
}

/**
 * Every directory the lockfile records as a project of this repository rather
 * than an installed dependency -- the workspaces, without the root entry.
 */
export function workspaceDirectories(lock) {
  return Object.keys(lock.packages).filter(
    (path) => path !== "" && !segments(path).includes(NM),
  );
}

/**
 * Every package the lockfile installs at the top level of `directory`'s
 * node_modules, keyed by the directory it installs under -- the name a bare
 * specifier resolving from `directory` reaches it through. The repository root
 * is the empty string.
 */
export function topLevelInstalls(lock, directory) {
  const base = directory === "" ? `${NM}/` : `${directory}/${NM}/`;
  const installs = new Map();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path.startsWith(base)) continue;
    const installedAs = path.slice(base.length);
    if (segments(installedAs).includes(NM)) continue;
    installs.set(installedAs, { path, entry });
  }
  return installs;
}

/**
 * Every package the committed lockfile installs at the top level of both the
 * root node_modules and a workspace's, as
 * `{workspace, installedAs, nested, root}`.
 */
export function splitCopies(lock) {
  const rootInstalls = topLevelInstalls(lock, "");
  const splits = [];
  for (const workspace of workspaceDirectories(lock)) {
    for (const [installedAs, nested] of topLevelInstalls(lock, workspace)) {
      const root = rootInstalls.get(installedAs);
      if (root !== undefined) {
        splits.push({ workspace, installedAs, nested, root });
      }
    }
  }
  return splits.sort((a, b) => a.nested.path.localeCompare(b.nested.path));
}

const describeCopy = ({ path, entry }) => {
  if (typeof entry?.version === "string") {
    return `${path} installs ${entry.version}`;
  }
  if (entry?.link === true) return `${path} links ${entry.resolved}`;
  return `${path} installs an entry carrying no version`;
};

const describeSplit = ({ installedAs, nested, root }) =>
  `${installedAs} is split across the workspace boundary: ${describeCopy(nested)} while ${describeCopy(root)}.`;

const REMEDY = [
  `Hoist the bumped copies to the root of package-lock.json, drop the nested`,
  `entries, and re-resolve with \`npm install --package-lock-only\`, the route`,
  `measured to work. Deleting the nested entries alone can resolve past the`,
  `bumped version. \`@dependabot rebase\` and \`@dependabot recreate\` each`,
  `reproduce the split, and a from-scratch resolve drifts far past the bump`,
  `being landed. Where a`,
  `split is meant to stand -- a workspace that cannot take the version the rest`,
  `of the tree resolves -- record it in NESTED_BY_DESIGN in ${SCRIPT} with the`,
  `reason. Background: docs/spec/DEPENDENCY_PINS.md, "What a root overrides`,
  `block changes about later installs".`,
].join(" ");

const refusal = (reason) =>
  `${reason} -- model that shape in ${SCRIPT} before this check can answer for it.`;

/**
 * The check's verdict over a committed lockfile: `{ok, lines}`, where `lines` is
 * what the run prints either way.
 */
export function assess(
  lock,
  allowlist = NESTED_BY_DESIGN,
  holds = HELD_BY_DEPENDENT,
) {
  if (lock?.packages === undefined) {
    return {
      ok: false,
      lines: [
        refusal(
          "the lockfile carries no `packages` map, so nothing here can be read from it",
        ),
      ],
    };
  }

  const unreasoned = Object.entries(allowlist).filter(
    ([, reason]) => typeof reason !== "string" || reason.trim() === "",
  );
  if (unreasoned.length > 0) {
    return {
      ok: false,
      lines: [
        `${unreasoned.length} NESTED_BY_DESIGN entr${unreasoned.length === 1 ? "y carries" : "ies carry"} no reason, and a split stands only on one.`,
        ...unreasoned.map(
          ([path]) => `${path} is allowed with no reason given.`,
        ),
      ],
    };
  }

  const splits = splitCopies(lock);

  const aliased = splits.filter(
    ({ installedAs, nested, root }) =>
      packageIdentity(installedAs, nested.entry) !==
      packageIdentity(installedAs, root.entry),
  );
  if (aliased.length > 0) {
    return {
      ok: false,
      lines: [
        refusal(
          `${aliased.length} directory name${aliased.length === 1 ? "" : "s"} the root and a workspace share ${aliased.length === 1 ? "holds" : "hold"} a different package on each side, so a shared name is not a duplicate there`,
        ),
        ...aliased.map(
          ({ installedAs, nested, root }) =>
            `${installedAs}: ${nested.path} holds ${packageIdentity(installedAs, nested.entry)} and ${root.path} holds ${packageIdentity(installedAs, root.entry)}.`,
        ),
      ],
    };
  }

  const lines = [];
  const flagged = splits.filter(
    ({ nested }) => !Object.hasOwn(allowlist, nested.path),
  );
  if (flagged.length > 0) {
    lines.push(
      `${flagged.length} package${flagged.length === 1 ? "" : "s"} the committed lockfile installs at the root ${flagged.length === 1 ? "is" : "are"} nested under a workspace as well.`,
      ...flagged.map(describeSplit),
      REMEDY,
    );
  }

  const dead = Object.keys(allowlist).filter(
    (path) => !splits.some(({ nested }) => nested.path === path),
  );
  if (dead.length > 0) {
    lines.push(
      `${dead.length} NESTED_BY_DESIGN entr${dead.length === 1 ? "y names" : "ies name"} a path the committed lockfile does not carry as a split, so ${dead.length === 1 ? "it excuses" : "they excuse"} nothing: drop ${dead.length === 1 ? "it" : "them"} from ${SCRIPT}.`,
      ...dead,
    );
  }

  lines.push(...releasedHolds(lock, allowlist, holds, splits));

  if (lines.length > 0) return { ok: false, lines };

  const workspaces = workspaceDirectories(lock);
  const passed = [
    `Nested root-package check passed: none of the ${topLevelInstalls(lock, "").size} packages the committed lockfile installs at the root is nested under any of its ${workspaces.length} workspaces.`,
  ];
  for (const [path, reason] of Object.entries(allowlist)) {
    passed.push(`${path} stands by design: ${reason}`);
  }
  return { ok: true, lines: passed };
}

// CLI entry: only runs when invoked directly, so the test can import the pure
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const lock = JSON.parse(
    readFileSync(resolve(root, "package-lock.json"), "utf8"),
  );
  const { ok, lines } = assess(lock);
  for (const line of lines) (ok ? console.log : console.error)(line);
  if (!ok) process.exit(1);
}
