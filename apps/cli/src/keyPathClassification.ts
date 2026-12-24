import fs from "node:fs";
import { systemRealPath } from "@alcove/party-files/realPath";

/** What a directory entry that is not a regular file is, in the words a refusal uses. */
export type NotRegularEntry = "directory" | "non-regular filesystem entry";

/**
 * What `classifyKeyPath` finds at a path a key or identity file is written to.
 * A link is followed to the file it names, every link resolved, and `target`
 * is that file (the path itself when it is no link).
 */
export type KeyPathClassification =
  | {
      /** The path's own lookup failed, so it is absent or cannot be examined. */
      kind: "unreadable";
      error: unknown;
    }
  | {
      /** A symbolic link that names no file. */
      kind: "dangling-link";
      error: unknown;
    }
  | {
      /** A symbolic link that loops back on itself (`ELOOP`). */
      kind: "looping-link";
      error: unknown;
    }
  | {
      /** A symbolic link that could not be followed for another reason. */
      kind: "unfollowable-link";
      error: unknown;
    }
  | {
      /** A link was followed to `target`, whose own lookup then failed. */
      kind: "link-target-unreadable";
      target: string;
      error: unknown;
    }
  | {
      /** The path, or the file a link at it names, is not a regular file. */
      kind: "not-regular-file";
      target: string;
      entry: NotRegularEntry;
    }
  | {
      /** The path, or the file a link at it names, is a regular file. */
      kind: "regular-file";
      target: string;
    };

/**
 * Classify `keyPath` by what saving a file there would meet: an unreadable
 * path, a link that names no file, loops, or cannot be followed, a target that
 * is a folder or other entry, or a regular file. Reads only; never throws.
 */
export function classifyKeyPath(keyPath: string): KeyPathClassification {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(keyPath);
  } catch (error) {
    return { kind: "unreadable", error };
  }
  let target = keyPath;
  if (stat.isSymbolicLink()) {
    try {
      target = systemRealPath(keyPath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return { kind: "dangling-link", error };
      if (code === "ELOOP") return { kind: "looping-link", error };
      return { kind: "unfollowable-link", error };
    }
    try {
      stat = fs.lstatSync(target);
    } catch (error) {
      return { kind: "link-target-unreadable", target, error };
    }
  }
  if (stat.isFile()) return { kind: "regular-file", target };
  return {
    kind: "not-regular-file",
    target,
    entry: stat.isDirectory() ? "directory" : "non-regular filesystem entry",
  };
}
