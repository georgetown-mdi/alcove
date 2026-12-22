import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_BASE,
  MissingBaseError,
  changedPaths,
  matchPaths,
} from "./changedPaths.mjs";
import { scopePathspecs } from "../required-suites.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("matching paths with git's pathspecs", () => {
  it("applies globs and exclusions as the path-scope action does", () => {
    const pathspecs = scopePathspecs([
      "apps/web/**",
      "lib/**",
      "Dockerfile",
      "!apps/web/**/*.md",
    ]);

    expect(
      matchPaths(
        ROOT,
        [
          "apps/web/src/a.ts",
          "apps/web/README.md",
          "lib/x.tgz",
          "Dockerfile",
          "Dockerfile.fips",
          "path with space/x.ts",
        ],
        pathspecs,
      ).sort(),
    ).toEqual(["Dockerfile", "apps/web/src/a.ts", "lib/x.tgz"]);
  });
});

describe("the changed paths of a checkout", () => {
  function git(dir, ...args) {
    return execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  }

  function write(dir, path, text) {
    mkdirSync(dirname(resolve(dir, path)), { recursive: true });
    writeFileSync(resolve(dir, path), text);
  }

  it("takes a range as given, and by default adds uncommitted and untracked work", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "required-suites-"));
    try {
      git(dir, "init", "-q", "-b", "staging");
      git(dir, "config", "user.email", "required-suites-test@example.invalid");
      git(dir, "config", "user.name", "Required Suites Test");
      write(dir, "base.txt", "base\n");
      write(dir, "edited.txt", "base\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "base");
      git(dir, "update-ref", `refs/remotes/${DEFAULT_BASE}`, "HEAD");
      git(dir, "checkout", "-q", "-b", "work");
      write(dir, "committed.txt", "work\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "work");
      write(dir, "edited.txt", "edited\n");
      write(dir, "new/untracked.txt", "new\n");

      expect(changedPaths(dir, `${DEFAULT_BASE}...HEAD`)).toEqual([
        "committed.txt",
      ]);
      expect(changedPaths(dir)).toEqual([
        "committed.txt",
        "edited.txt",
        "new/untracked.txt",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lists a moved file's old and new paths", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "required-suites-"));
    try {
      git(dir, "init", "-q", "-b", "staging");
      git(dir, "config", "user.email", "required-suites-test@example.invalid");
      git(dir, "config", "user.name", "Required Suites Test");
      write(dir, "from/moved.txt", "content that stays the same\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "base");
      git(dir, "update-ref", `refs/remotes/${DEFAULT_BASE}`, "HEAD");
      mkdirSync(resolve(dir, "to"));
      git(dir, "mv", "from/moved.txt", "to/moved.txt");
      git(dir, "commit", "-q", "-m", "move");

      expect(changedPaths(dir, `${DEFAULT_BASE}...HEAD`)).toEqual([
        "from/moved.txt",
        "to/moved.txt",
      ]);
      expect(changedPaths(dir)).toEqual(["from/moved.txt", "to/moved.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("diffs against another base when given one, and keeps only the added and deleted paths under a filter", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "changed-paths-"));
    try {
      git(dir, "init", "-q", "-b", "main");
      git(dir, "config", "user.email", "changed-paths-test@example.invalid");
      git(dir, "config", "user.name", "Changed Paths Test");
      write(dir, "edited.txt", "base\n");
      write(dir, "deleted.txt", "base\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "base");
      git(dir, "checkout", "-q", "-b", "work");
      write(dir, "edited.txt", "edited\n");
      git(dir, "rm", "-q", "deleted.txt");
      write(dir, "added.txt", "new\n");

      expect(() => changedPaths(dir)).toThrow(MissingBaseError);
      expect(changedPaths(dir, undefined, { base: "main" })).toEqual([
        "added.txt",
        "deleted.txt",
        "edited.txt",
      ]);
      expect(
        changedPaths(dir, undefined, { base: "main", diffFilter: "AD" }),
      ).toEqual(["added.txt", "deleted.txt"]);
      expect(
        changedPaths(dir, undefined, { base: "main", diffFilter: "M" }),
      ).toEqual(["edited.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops with a message naming the fix when the default base is missing", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "required-suites-"));
    try {
      git(dir, "init", "-q", "-b", "work");
      git(dir, "config", "user.email", "required-suites-test@example.invalid");
      git(dir, "config", "user.name", "Required Suites Test");
      write(dir, "a.txt", "a\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "base");

      expect(() => changedPaths(dir)).toThrow(MissingBaseError);
      expect(() => changedPaths(dir)).toThrow(
        /git fetch origin.*explicit range/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
