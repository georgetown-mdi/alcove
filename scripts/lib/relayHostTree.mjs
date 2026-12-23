// What the relay host's archive holds, for the script that packs it
// (scripts/pack-relay-host.mjs) and the one that checks it before it is signed
// (scripts/check-relay-host-archive.mjs). The signing job installs no
// dependencies, so this imports Node's own modules alone.

import { execFileSync } from "node:child_process";

/** Each service's file in the tree, by the workspace it is built from. */
export const SERVICES = {
  "packages/peerjs-broker": "services/broker.mjs",
  "packages/websocket-relay": "services/websocket-relay.mjs",
};

/** What the tree takes from the repository as it is: folders and files. */
export const TRACKED_PATHS = [
  "LICENSE.md",
  "NOTICE",
  "infra/broker",
  "infra/host-pull",
  "infra/relay",
  "infra/tmpfiles.d",
  // The broker's file holds code under this license, and NOTICE names this path.
  "packages/peerjs-broker/src/contrib/LICENSE",
];

/** The manifest's file name, at the top of the tree. */
export const MANIFEST_NAME = "SHA256SUMS";

/** What `git` prints for `args` in the checkout at `root`. */
export const git = (root, ...args) =>
  execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });

/** The permissions of a file in the tree, by the mode git records for it. */
export const MODES = new Map([
  ["100644", 0o644],
  ["100755", 0o755],
]);

/**
 * The files git tracks under `paths` in the checkout at `root`, each with the
 * mode git records for it. Throws for a path that matches nothing and for a
 * link, which pull.sh refuses.
 */
export function trackedFiles(root, paths = TRACKED_PATHS) {
  return git(root, "ls-files", "--error-unmatch", "-s", "-z", "--", ...paths)
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const [, gitMode, path] = /^(\d+) \S+ \d\t(.*)$/s.exec(entry);
      const mode = MODES.get(gitMode);
      if (mode === undefined) {
        throw new Error(
          `${path} is not a regular file, and the relay host takes nothing else.`,
        );
      }
      return { path, mode };
    });
}
